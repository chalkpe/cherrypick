/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { EntityNotFoundError, In } from 'typeorm';
import { ModuleRef } from '@nestjs/core';
import { DI } from '@/di-symbols.js';
import type { Packed } from '@/misc/json-schema.js';
import { awaitAll } from '@/misc/prelude/await-all.js';
import type { MiUser } from '@/models/User.js';
import type { MiNote } from '@/models/Note.js';
import type { UsersRepository, NotesRepository, FollowingsRepository, PollsRepository, PollVotesRepository, NoteReactionsRepository, ChannelsRepository, InstancesRepository, MiMeta, EventsRepository } from '@/models/_.js';
import { bindThis } from '@/decorators.js';
import { DebounceLoader } from '@/misc/loader.js';
import { IdService } from '@/core/IdService.js';
import { shouldHideNoteByTime } from '@/misc/should-hide-note-by-time.js';
import { isQuote, isQuotePacked, isRenote, isRenotePacked } from '@/misc/is-renote.js';
import { ReactionsBufferingService } from '@/core/ReactionsBufferingService.js';
import { CacheService } from '@/core/CacheService.js';
import type { RoleService } from '@/core/RoleService.js';
import type { OnModuleInit } from '@nestjs/common';
import type { CustomEmojiService } from '../CustomEmojiService.js';
import type { ReactionService } from '../ReactionService.js';
import type { UserEntityService } from './UserEntityService.js';
import type { DriveFileEntityService } from './DriveFileEntityService.js';

type NoteVisibilityUser = Pick<Packed<'UserLite'>, 'host' | 'requireSigninToViewContents' | 'makeNotesHiddenBefore' | 'makeNotesFollowersOnlyBefore'>;
type CurrentFollowings = Map<MiUser['id'], Promise<boolean>>;

// is-renote.tsとよしなにリンク
function isPureRenote(note: MiNote): note is MiNote & { renoteId: MiNote['id']; renote: MiNote } {
	return (
		note.renote != null &&
		note.reply == null &&
		note.text == null &&
		note.cw == null &&
		(note.fileIds == null || note.fileIds.length === 0) &&
		!note.hasPoll
	);
}

function getAppearNoteIds(notes: MiNote[]): Set<string> {
	const appearNoteIds = new Set<string>();
	for (const note of notes) {
		if (isPureRenote(note)) {
			appearNoteIds.add(note.renoteId);
		} else {
			appearNoteIds.add(note.id);
		}
	}
	return appearNoteIds;
}

async function nullIfEntityNotFound<T>(promise: Promise<T>): Promise<T | null> {
	try {
		return await promise;
	} catch (err) {
		if (err instanceof EntityNotFoundError) {
			return null;
		}
		throw err;
	}
}

@Injectable()
export class NoteEntityService implements OnModuleInit {
	private userEntityService: UserEntityService;
	private driveFileEntityService: DriveFileEntityService;
	private customEmojiService: CustomEmojiService;
	private reactionService: ReactionService;
	private reactionsBufferingService: ReactionsBufferingService;
	private idService: IdService;
	private cacheService: CacheService;
	private noteLoader = new DebounceLoader(this.findNoteOrFail);
	private roleService: RoleService;

	constructor(
		private moduleRef: ModuleRef,

		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.notesRepository)
		private notesRepository: NotesRepository,

		@Inject(DI.followingsRepository)
		private followingsRepository: FollowingsRepository,

		@Inject(DI.pollsRepository)
		private pollsRepository: PollsRepository,

		@Inject(DI.eventsRepository)
		private eventsRepository: EventsRepository,

		@Inject(DI.pollVotesRepository)
		private pollVotesRepository: PollVotesRepository,

		@Inject(DI.noteReactionsRepository)
		private noteReactionsRepository: NoteReactionsRepository,

		@Inject(DI.channelsRepository)
		private channelsRepository: ChannelsRepository,

		@Inject(DI.instancesRepository)
		private instancesRepository: InstancesRepository,

		//private userEntityService: UserEntityService,
		//private driveFileEntityService: DriveFileEntityService,
		//private customEmojiService: CustomEmojiService,
		//private reactionService: ReactionService,
		//private reactionsBufferingService: ReactionsBufferingService,
		//private idService: IdService,
		//private cacheService: CacheService,
	) {
	}

	onModuleInit() {
		this.userEntityService = this.moduleRef.get('UserEntityService');
		this.driveFileEntityService = this.moduleRef.get('DriveFileEntityService');
		this.customEmojiService = this.moduleRef.get('CustomEmojiService');
		this.reactionService = this.moduleRef.get('ReactionService');
		this.reactionsBufferingService = this.moduleRef.get('ReactionsBufferingService');
		this.idService = this.moduleRef.get('IdService');
		this.cacheService = this.moduleRef.get('CacheService');
		this.roleService = this.moduleRef.get('RoleService');
	}

	@bindThis
	private getEffectiveVisibility(visibility: MiNote['visibility'], followersOnlyBefore: number | null | undefined, createdAt: string | Date): MiNote['visibility'] {
		if ((visibility === 'public' || visibility === 'home') && shouldHideNoteByTime(followersOnlyBefore, createdAt)) {
			return 'followers';
		}
		return visibility;
	}

	@bindThis
	public async shouldHideNote(packedNote: Packed<'Note'>, meId: MiUser['id'] | null): Promise<boolean> {
		return this.shouldHideNoteContent(packedNote, packedNote.user, packedNote.createdAt, packedNote.reply?.userId, meId);
	}

	private async shouldHideNoteContent(
		note: Pick<Packed<'Note'>, 'userId' | 'visibility' | 'visibleUserIds' | 'mentions'>,
		author: NoteVisibilityUser,
		createdAt: string | Date,
		replyUserId: MiUser['id'] | null | undefined,
		meId: MiUser['id'] | null,
		currentFollowings?: CurrentFollowings,
	): Promise<boolean> {
		if (meId === note.userId) return false;
		if (meId == null && this.meta.ugcVisibilityForVisitor === 'none') return true;
		if (this.shouldHideRemoteNoteForVisitor(author.host, meId)) return true;

		if (author.requireSigninToViewContents && meId == null) return true;
		if (shouldHideNoteByTime(author.makeNotesHiddenBefore, createdAt)) return true;

		const visibility = this.getEffectiveVisibility(note.visibility, author.makeNotesFollowersOnlyBefore, createdAt);
		if (visibility === 'specified') {
			return meId == null || !note.visibleUserIds?.includes(meId);
		}

		if (visibility === 'followers') {
			if (meId == null) return true;
			if (meId === replyUserId || note.mentions?.includes(meId)) return false;
			if (currentFollowings != null) {
				let following = currentFollowings.get(note.userId);
				if (following == null) {
					following = this.followingsRepository.existsBy({ followerId: meId, followeeId: note.userId });
					currentFollowings.set(note.userId, following);
				}
				return !(await following);
			}
			const followings = await this.cacheService.userFollowingsCache.fetch(meId);
			return !Object.hasOwn(followings, note.userId);
		}

		return false;
	}

	private shouldHideRemoteNoteForVisitor(host: MiUser['host'], meId: MiUser['id'] | null): boolean {
		return meId == null && this.meta.ugcVisibilityForVisitor === 'local' && host != null;
	}

	@bindThis
	public hideNote(packedNote: Packed<'Note'>, meId?: MiUser['id'] | null): void {
		packedNote.visibleUserIds = undefined;
		packedNote.fileIds = [];
		packedNote.files = [];
		packedNote.text = null;
		packedNote.poll = undefined;
		packedNote.event = undefined;
		packedNote.cw = null;
		packedNote.isHidden = true;
		if (meId === null && this.shouldHideRemoteNoteForVisitor(packedNote.user.host, meId)) {
			packedNote.tags = undefined;
			packedNote.mentions = undefined;
			packedNote.emojis = undefined;
			packedNote.reactions = {};
			packedNote.reactionCount = 0;
			packedNote.reactionEmojis = {};
			packedNote.reactionAndUserPairCache = undefined;
			packedNote.myReaction = undefined;
			packedNote.reply = undefined;
			packedNote.renote = undefined;
		}
		// TODO: hiddenReason みたいなのを提供しても良さそう
	}

	@bindThis
	private async populatePoll(note: Pick<MiNote, 'id'>, meId: MiUser['id'] | null) {
		const poll = await this.pollsRepository.findOneByOrFail({ noteId: note.id });
		const choices = poll.choices.map(c => ({
			text: c,
			votes: poll.votes[poll.choices.indexOf(c)],
			isVoted: false,
		}));

		if (meId) {
			if (poll.multiple) {
				const votes = await this.pollVotesRepository.findBy({
					userId: meId,
					noteId: note.id,
				});

				const myChoices = votes.map(v => v.choice);
				for (const myChoice of myChoices) {
					choices[myChoice].isVoted = true;
				}
			} else {
				const vote = await this.pollVotesRepository.findOneBy({
					userId: meId,
					noteId: note.id,
				});

				if (vote) {
					choices[vote.choice].isVoted = true;
				}
			}
		}

		return {
			multiple: poll.multiple,
			expiresAt: poll.expiresAt?.toISOString() ?? null,
			choices,
		};
	}

	@bindThis
	private async populateEvent(note: MiNote) {
		const event = await this.eventsRepository.findOneByOrFail({ noteId: note.id });
		return {
			title: event.title,
			start: event.start.toISOString(),
			end: event.end?.toISOString() ?? null,
			metadata: event.metadata,
		};
	}

	@bindThis
	public async withMyPollVotes(note: Packed<'Note'>, meId: MiUser['id'] | null): Promise<Packed<'Note'>> {
		const [poll, renote, reply] = await Promise.all([
			note.poll ? this.populatePoll(note, meId) : note.poll,
			note.renote ? this.withMyPollVotes(note.renote, meId) : note.renote,
			note.reply ? this.withMyPollVotes(note.reply, meId) : note.reply,
		]);

		if (poll === note.poll && renote === note.renote && reply === note.reply) return note;

		return { ...note, poll, renote, reply };
	}

	@bindThis
	public async populateMyReaction(note: { id: MiNote['id']; reactions: MiNote['reactions']; reactionAndUserPairCache?: MiNote['reactionAndUserPairCache']; }, meId: MiUser['id'], _hint_?: {
		myReactions: Map<MiNote['id'], string | null>;
	}) {
		if (_hint_?.myReactions) {
			const reaction = _hint_.myReactions.get(note.id);
			if (reaction) {
				return this.reactionService.convertLegacyReaction(reaction);
			} else {
				return undefined;
			}
		}

		const reactionsCount = Object.values(note.reactions).reduce((a, b) => a + b, 0);
		if (reactionsCount === 0) return undefined;
		if (note.reactionAndUserPairCache && reactionsCount <= note.reactionAndUserPairCache.length) {
			const pair = note.reactionAndUserPairCache.find(p => p.startsWith(meId));
			if (pair) {
				return this.reactionService.convertLegacyReaction(pair.split('/')[1]);
			} else {
				return undefined;
			}
		}

		// パフォーマンスのためノートが作成されてから2秒以上経っていない場合はリアクションを取得しない
		if (this.idService.parse(note.id).date.getTime() + 2000 > Date.now()) {
			return undefined;
		}

		const reaction = await this.noteReactionsRepository.findOneBy({
			userId: meId,
			noteId: note.id,
		});

		if (reaction) {
			return this.reactionService.convertLegacyReaction(reaction.reaction);
		}

		return undefined;
	}

	@bindThis
	public async withMyRenoteReaction(note: Packed<'Note'>, meId: MiUser['id'] | null): Promise<Packed<'Note'>> {
		if (meId == null) return note;
		if (!isRenotePacked(note) || isQuotePacked(note)) return note;
		if (note.renote == null || Object.keys(note.renote.reactions).length === 0) return note;

		const myReaction = await this.populateMyReaction(note.renote, meId);

		return {
			...note,
			renote: {
				...note.renote,
				myReaction,
			},
		};
	}

	@bindThis
	public async isVisibleForMe(note: MiNote, meId: MiUser['id'] | null): Promise<boolean> {
		// This code must always be synchronized with the checks in QueryService.generateVisibilityQuery.
		// visibility が specified かつ自分が指定されていなかったら非表示
		if (note.visibility === 'specified') {
			if (meId == null) {
				return false;
			} else if (meId === note.userId) {
				return true;
			} else {
				// 指定されているかどうか
				return note.visibleUserIds.some(id => meId === id);
			}
		}

		// visibility が followers かつ自分が投稿者のフォロワーでなかったら非表示
		if (note.visibility === 'followers') {
			if (meId == null) {
				return false;
			} else if (meId === note.userId) {
				return true;
			} else if (note.replyUserId && (meId === note.replyUserId)) {
				// 自分の投稿に対するリプライ
				return true;
			} else if (note.mentions && note.mentions.some(id => meId === id)) {
				// 自分へのメンション
				return true;
			} else {
				// フォロワーかどうか
				const [following, user] = await Promise.all([
					this.followingsRepository.count({
						where: {
							followeeId: note.userId,
							followerId: meId,
						},
						take: 1,
					}),
					this.usersRepository.findOneByOrFail({ id: meId }),
				]);

				/* If we know the following, everyhting is fine.

				But if we do not know the following, it might be that both the
				author of the note and the author of the like are remote users,
				in which case we can never know the following. Instead we have
				to assume that the users are following each other.
				*/
				return following > 0 || (note.userHost != null && user.host != null);
			}
		}

		return true;
	}

	@bindThis
	public async packAttachedFiles(fileIds: MiNote['fileIds'], packedFiles: Map<MiNote['fileIds'][number], Packed<'DriveFile'> | null>): Promise<Packed<'DriveFile'>[]> {
		const missingIds = [];
		for (const id of fileIds) {
			if (!packedFiles.has(id)) missingIds.push(id);
		}
		if (missingIds.length) {
			const additionalMap = await this.driveFileEntityService.packManyByIdsMap(missingIds);
			for (const [k, v] of additionalMap) {
				packedFiles.set(k, v);
			}
		}
		return fileIds.map(id => packedFiles.get(id)).filter(x => x != null);
	}

	@bindThis
	public async pack(
		src: MiNote['id'] | MiNote,
		me?: { id: MiUser['id'] } | null | undefined,
		options?: {
			detail?: boolean;
			skipHide?: boolean;
			withReactionAndUserPairCache?: boolean;
			_forceHide?: boolean;
			/** 내부용: 답글 대상으로 포장되는 노트. 이 노트의 reply/renote는 detail: false로 포장한다. */
			_asReplyTarget?: boolean;
			_remainingRenoteDepth?: number;
			_hint_?: {
				bufferedReactions: Map<MiNote['id'], { deltas: Record<string, number>; pairs: ([MiUser['id'], string])[] }> | null;
				myReactions: Map<MiNote['id'], string | null>;
				packedFiles: Map<MiNote['fileIds'][number], Packed<'DriveFile'> | null>;
				packedUsers: Map<MiUser['id'], Packed<'UserLite'>>;
				currentFollowings?: CurrentFollowings;
			};
		},
	): Promise<Packed<'Note'>> {
		const opts = Object.assign({
			detail: true,
			skipHide: false,
			withReactionAndUserPairCache: false,
		}, options);

		const meId = me ? me.id : null;
		const note = typeof src === 'object' ? src : await this.noteLoader.load(src);
		const createdAt = this.idService.parse(note.id).date.toISOString();
		const currentFollowings = opts._hint_?.currentFollowings;
		let user = opts._hint_?.packedUsers.get(note.userId);
		if (!opts.skipHide && (currentFollowings != null || opts._forceHide)) {
			user ??= await this.userEntityService.pack(note.user ?? note.userId, me);
			if (opts._forceHide || await this.shouldHideNoteContent(note, user, createdAt, note.replyUserId, meId, currentFollowings)) {
				return {
					id: note.id,
					createdAt,
					userId: note.userId,
					user,
					text: null,
					cw: null,
					isHidden: true,
					visibility: this.getEffectiveVisibility(note.visibility, user.makeNotesFollowersOnlyBefore, createdAt),
					fileIds: [],
					files: [],
					reactionAcceptance: null,
					reactions: {},
					reactionEmojis: {},
					reactionCount: 0,
					renoteCount: 0,
					repliesCount: 0,
					hasDeliveryTargets: false,
				};
			}
		}
		// 화면에 표시하는 노트에서 인용과 그 인용의 미리보기까지 포함한다.
		// 순수 리노트는 리노트 원문이 화면에 표시하는 노트다.
		const remainingRenoteDepth = opts._remainingRenoteDepth
			?? (isRenote(note) && !isQuote(note) && !note.hasEvent ? 3 : 2);
		const host = note.userHost;
		const hideRemoteContent = !opts.skipHide && this.shouldHideRemoteNoteForVisitor(host, meId);
		const iAmModerator = me ? await this.roleService.isModerator(me as MiUser) : false;

		const bufferedReactions = hideRemoteContent
			? null
			: opts._hint_?.bufferedReactions?.get(note.id)
				?? (opts._hint_?.bufferedReactions == null && this.meta.enableReactionsBuffering
					? await this.reactionsBufferingService.get(note.id)
					: null);
		const reactions = hideRemoteContent
			? {}
			: this.reactionService.convertLegacyReactions(this.reactionsBufferingService.mergeReactions(note.reactions, bufferedReactions?.deltas ?? {}));

		const reactionAndUserPairCache = hideRemoteContent ? [] : note.reactionAndUserPairCache.concat(bufferedReactions?.pairs.map(x => x.join('/')) ?? []);

		let text = note.text;

		if (note.name && (note.url ?? note.uri) && !note.hasEvent) {
			text = `【${note.name}】\n${(note.text ?? '').trim()}\n\n${note.url ?? note.uri}`;
		}

		const channel = note.channelId
			? note.channel
				? note.channel
				: await this.channelsRepository.findOneBy({ id: note.channelId })
			: null;

		const reactionEmojiNames = Object.keys(reactions)
			.filter(x => x.startsWith(':') && x.includes('@') && !x.includes('@.')) // リモートカスタム絵文字のみ
			.map(x => this.reactionService.decodeReaction(x).reaction.replaceAll(':', ''));
		if (!hideRemoteContent) await this.customEmojiService.prefetchEmojis(this.aggregateNoteEmojis([note]));
		const packedFiles = options?._hint_?.packedFiles;

		const packed: Packed<'Note'> = await awaitAll({
			id: note.id,
			createdAt,
			updatedAt: note.updatedAt ? note.updatedAt.toISOString() : undefined,
			updatedAtHistory: note.updatedAtHistory ? note.updatedAtHistory.map(x => x.toISOString()) : undefined,
			deleteAt: note.deleteAt ? note.deleteAt.toISOString() : undefined,
			userId: note.userId,
			user: user ?? this.userEntityService.pack(note.user ?? note.userId, me),
			text: text,
			cw: note.cw,
			visibility: note.visibility,
			localOnly: note.localOnly,
			reactionAcceptance: note.reactionAcceptance,
			visibleUserIds: note.visibility === 'specified' ? note.visibleUserIds : undefined,
			disableRightClick: note.disableRightClick || undefined,
			renoteCount: note.renoteCount,
			repliesCount: note.repliesCount,
			reactionCount: Object.values(reactions).reduce((a, b) => a + b, 0),
			reactions: reactions,
			reactionEmojis: hideRemoteContent ? {} : this.customEmojiService.populateEmojis(reactionEmojiNames, host),
			reactionAndUserPairCache: opts.withReactionAndUserPairCache ? reactionAndUserPairCache : undefined,
			emojis: host != null && !hideRemoteContent ? this.customEmojiService.populateEmojis(note.emojis, host) : undefined,
			tags: note.tags.length > 0 ? note.tags : undefined,
			fileIds: note.fileIds,
			files: hideRemoteContent ? [] : packedFiles != null ? this.packAttachedFiles(note.fileIds, packedFiles) : this.driveFileEntityService.packManyByIds(note.fileIds),
			replyId: note.replyId,
			renoteId: note.renoteId,
			channelId: note.channelId ?? undefined,
			channel: channel ? {
				id: channel.id,
				name: channel.name,
				color: channel.color,
				isSensitive: channel.isSensitive,
				allowRenoteToExternal: channel.allowRenoteToExternal,
				userId: channel.userId,
			} : undefined,
			mentions: note.mentions.length > 0 ? note.mentions : undefined,
			hasPoll: note.hasPoll || undefined,
			uri: note.uri ?? undefined,
			url: note.url ?? undefined,
			hasDeliveryTargets: note.deliveryTargets != null,
			...((meId === note.userId || iAmModerator) ? {
				deliveryTargets: note.deliveryTargets ? await (async () => {
					const deliveryTargets = note.deliveryTargets!;
					const instances = await this.instancesRepository.findBy({
						host: In(deliveryTargets.hosts),
					});
					const instanceMap = new Map(instances.map(i => [i.host, i.name]));

					return {
						mode: deliveryTargets.mode,
						hosts: deliveryTargets.hosts,
						names: deliveryTargets.hosts.map(host => instanceMap.get(host) ?? null),
					};
				})() : undefined,
			} : {}),

			...(opts.detail && !hideRemoteContent ? {
				clippedCount: note.clippedCount,

				// そもそもJOINしていない場合はundefined、JOINしたけど存在していなかった場合はnullで区別される
				reply: (note.replyId && note.reply === null) ? null : note.replyId ? nullIfEntityNotFound(this.pack(note.reply ?? note.replyId, me, {
					// NOTE: 기본값은 false 이지만, 2025.10.0 대응 과정에서 코드가 변경됨에 따라 MkSubNoteContent에서 myReaction을 불러오지 못하는 문제가 있으므로 true로 변경됨.
					// myReaction을 불러오지 못하면 자신이 리액션 했다는 정보를 불러오지 못하므로 이미 리액션을 했더라도 다시 눌러 리액션을 취소하는 기능을 사용할 수 없고, 리액션을 중복으로 등록하려고 시도하게됨.
					// 답글 대상 노트의 reply/renote는 detail: false로 포장해서 포장 수가 사슬 길이에 비례하게 한다.
					detail: !opts._asReplyTarget,
					_asReplyTarget: !opts._asReplyTarget,
					_remainingRenoteDepth: remainingRenoteDepth,
					skipHide: opts.skipHide,
					withReactionAndUserPairCache: opts.withReactionAndUserPairCache,
					_hint_: options?._hint_,
				})) : undefined,

				// そもそもJOINしていない場合はundefined、JOINしたけど存在していなかった場合はnullで区別される
				renote: note.renoteId && remainingRenoteDepth > 0 ? note.renote === null ? null : nullIfEntityNotFound(this.pack(note.renote ?? note.renoteId, me, {
					detail: !opts._asReplyTarget,
					_remainingRenoteDepth: remainingRenoteDepth - 1,
					skipHide: opts.skipHide,
					withReactionAndUserPairCache: opts.withReactionAndUserPairCache,
					_hint_: options?._hint_,
				})) : undefined,

				poll: note.hasPoll ? this.populatePoll(note, meId) : undefined,
				event: note.hasEvent ? this.populateEvent(note) : undefined,

				...(meId && Object.keys(reactions).length > 0 ? {
					myReaction: this.populateMyReaction({
						id: note.id,
						reactions: reactions,
						reactionAndUserPairCache: reactionAndUserPairCache,
					}, meId, options?._hint_),
				} : {}),
			} : {}),
		});

		packed.visibility = this.getEffectiveVisibility(packed.visibility, packed.user.makeNotesFollowersOnlyBefore, packed.createdAt);

		if (!opts.skipHide && currentFollowings == null && (await this.shouldHideNote(packed, meId))) {
			this.hideNote(packed, meId);
		}

		return packed;
	}

	@bindThis
	public async packMany(
		notes: MiNote[],
		me?: { id: MiUser['id'] } | null | undefined,
		options?: {
			detail?: boolean;
			skipHide?: boolean;
			useCurrentFollowings?: boolean;
			hiddenNoteIds?: ReadonlySet<MiNote['id']>;
		},
	) {
		if (notes.length === 0) return [];

		const bufferedReactions = this.meta.enableReactionsBuffering ? await this.reactionsBufferingService.getMany([...getAppearNoteIds(notes)]) : null;

		const meId = me ? me.id : null;
		const myReactionsMap = new Map<MiNote['id'], string | null>();
		if (meId) {
			const idsNeedFetchMyReaction = new Set<MiNote['id']>();

			// パフォーマンスのためノートが作成されてから2秒以上経っていない場合はリアクションを取得しない
			const oldId = this.idService.gen(Date.now() - 2000);

			for (const note of notes) {
				if (isPureRenote(note)) {
					const reactionsCount = Object.values(this.reactionsBufferingService.mergeReactions(note.renote.reactions, bufferedReactions?.get(note.renote.id)?.deltas ?? {})).reduce((a, b) => a + b, 0);
					if (reactionsCount === 0) {
						myReactionsMap.set(note.renote.id, null);
					} else if (reactionsCount <= note.renote.reactionAndUserPairCache.length + (bufferedReactions?.get(note.renote.id)?.pairs.length ?? 0)) {
						const pairInBuffer = bufferedReactions?.get(note.renote.id)?.pairs.find(p => p[0] === meId);
						if (pairInBuffer) {
							myReactionsMap.set(note.renote.id, pairInBuffer[1]);
						} else {
							const pair = note.renote.reactionAndUserPairCache.find(p => p.startsWith(meId));
							myReactionsMap.set(note.renote.id, pair ? pair.split('/')[1] : null);
						}
					} else {
						idsNeedFetchMyReaction.add(note.renote.id);
					}
				} else {
					if (note.id < oldId) {
						const reactionsCount = Object.values(this.reactionsBufferingService.mergeReactions(note.reactions, bufferedReactions?.get(note.id)?.deltas ?? {})).reduce((a, b) => a + b, 0);
						if (reactionsCount === 0) {
							myReactionsMap.set(note.id, null);
						} else if (reactionsCount <= note.reactionAndUserPairCache.length + (bufferedReactions?.get(note.id)?.pairs.length ?? 0)) {
							const pairInBuffer = bufferedReactions?.get(note.id)?.pairs.find(p => p[0] === meId);
							if (pairInBuffer) {
								myReactionsMap.set(note.id, pairInBuffer[1]);
							} else {
								const pair = note.reactionAndUserPairCache.find(p => p.startsWith(meId));
								myReactionsMap.set(note.id, pair ? pair.split('/')[1] : null);
							}
						} else {
							idsNeedFetchMyReaction.add(note.id);
						}
					} else {
						myReactionsMap.set(note.id, null);
					}
				}
			}

			const myReactions = idsNeedFetchMyReaction.size > 0 ? await this.noteReactionsRepository.findBy({
				userId: meId,
				noteId: In(Array.from(idsNeedFetchMyReaction)),
			}) : [];

			for (const id of idsNeedFetchMyReaction) {
				myReactionsMap.set(id, myReactions.find(reaction => reaction.noteId === id)?.reaction ?? null);
			}
		}

		await this.customEmojiService.prefetchEmojis(this.aggregateNoteEmojis(notes));
		// TODO: 本当は renote とか reply がないのに renoteId とか replyId があったらここで解決しておく
		const fileIds = notes.map(n => [n.fileIds, n.renote?.fileIds, n.reply?.fileIds]).flat(2).filter(x => x != null);
		const packedFiles = fileIds.length > 0 ? await this.driveFileEntityService.packManyByIdsMap(fileIds) : new Map();
		const users = new Map<MiUser['id'], MiUser['id'] | MiUser>();
		for (const user of [
			...notes.map(({ user, userId }) => user ?? userId),
			...notes.map(({ replyUserId }) => replyUserId).filter(x => x != null),
			...notes.map(({ renoteUserId }) => renoteUserId).filter(x => x != null),
		]) {
			const userId = typeof user === 'string' ? user : user.id;
			if (typeof user !== 'string' || !users.has(userId)) {
				users.set(userId, user);
			}
		}
		const packedUsers = await this.userEntityService.packMany([...users.values()], me)
			.then(users => new Map(users.map(u => [u.id, u])));
		const { useCurrentFollowings, hiddenNoteIds, ...packOptions } = options ?? {};
		const currentFollowings: CurrentFollowings | undefined = useCurrentFollowings ? new Map() : undefined;

		return await Promise.all(notes.map(n => this.pack(n, me, {
			...packOptions,
			_forceHide: hiddenNoteIds?.has(n.id),
			_hint_: {
				bufferedReactions,
				myReactions: myReactionsMap,
				packedFiles,
				packedUsers,
				currentFollowings,
			},
		})));
	}

	@bindThis
	public aggregateNoteEmojis(notes: MiNote[]) {
		const emojis: { name: string | null; host: string | null; }[] = [];
		const pushEmojis = (names: string[], host: string | null) => {
			for (const name of names) {
				emojis.push(this.customEmojiService.parseEmojiStr(name, host));
			}
		};

		const processedUserIds = new Set<MiUser['id']>();
		const pushUserEmojis = (user: MiUser, host: string | null) => {
			if (processedUserIds.has(user.id)) return;
			processedUserIds.add(user.id);
			pushEmojis(user.emojis, host);
		};

		for (const note of notes) {
			pushEmojis(note.emojis, note.userHost);
			if (note.renote) {
				pushEmojis(note.renote.emojis, note.renote.userHost);
				if (note.renote.user) {
					pushUserEmojis(note.renote.user, note.renote.userHost);
				}
			}
			for (const reaction of Object.keys(note.reactions)) {
				const decoded = this.reactionService.decodeReaction(reaction);
				if (decoded.name != null) emojis.push({ name: decoded.name, host: decoded.host ?? null });
			}
			if (note.user) {
				pushUserEmojis(note.user, note.userHost);
			}
		}
		return emojis.filter(x => x.name != null && x.host != null) as { name: string; host: string; }[];
	}

	@bindThis
	private findNoteOrFail(id: string): Promise<MiNote> {
		return this.notesRepository.findOneOrFail({
			where: { id },
			relations: {
				user: true,
				renote: true,
				reply: true,
			},
		});
	}

	@bindThis
	public async fetchDiffs(noteIds: MiNote['id'][], meId: MiUser['id'] | null = null) {
		if (noteIds.length === 0) return [];
		if (meId == null && this.meta.ugcVisibilityForVisitor === 'none') return [];

		const fetched = await this.notesRepository.find({
			where: {
				id: In(noteIds),
			},
			select: {
				id: true,
				userId: true,
				userHost: true,
				visibility: true,
				visibleUserIds: true,
				mentions: true,
				replyUserId: true,
				reactions: true,
				reactionAndUserPairCache: true,
			},
		});

		const notes: MiNote[] = [];
		for (const note of fetched) {
			if (await this.isVisibleForMe(note, meId)) {
				notes.push(note);
			}
		}

		const bufferedReactionsMap = this.meta.enableReactionsBuffering ? await this.reactionsBufferingService.getMany(noteIds) : null;

		const packings = notes.map(async note => {
			if (this.shouldHideRemoteNoteForVisitor(note.userHost, meId)) {
				return { id: note.id, reactions: {}, reactionEmojis: {} };
			}
			const bufferedReactions = bufferedReactionsMap?.get(note.id);
			//const reactionAndUserPairCache = note.reactionAndUserPairCache.concat(bufferedReactions.pairs.map(x => x.join('/')));

			const reactions = this.reactionService.convertLegacyReactions(this.reactionsBufferingService.mergeReactions(note.reactions, bufferedReactions?.deltas ?? {}));

			const reactionEmojiNames = Object.keys(reactions)
				.filter(x => x.startsWith(':') && x.includes('@') && !x.includes('@.')) // リモートカスタム絵文字のみ
				.map(x => this.reactionService.decodeReaction(x).reaction.replaceAll(':', ''));

			return {
				id: note.id,
				reactions,
				reactionEmojis: await this.customEmojiService.populateEmojis(reactionEmojiNames, note.userHost),
			};
		});

		return await Promise.all(packings);
	}
}
