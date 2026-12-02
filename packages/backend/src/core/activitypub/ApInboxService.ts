/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { ChatRoomChannelService } from '@/core/ChatRoomChannelService.js';
import { ChatInviteLinkService } from '@/core/ChatInviteLinkService.js';
import { ChatRoomBanService } from '@/core/ChatRoomBanService.js';
import { ChatChannelError } from '@/core/chat-room-channels.js';
import { Inject, Injectable } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import * as Redis from 'ioredis';
import { DI } from '@/di-symbols.js';
import type { Config } from '@/config.js';
import { UserFollowingService } from '@/core/UserFollowingService.js';
import { ReactionService } from '@/core/ReactionService.js';
import { RelayService } from '@/core/RelayService.js';
import { NotePiningService } from '@/core/NotePiningService.js';
import { UserBlockingService } from '@/core/UserBlockingService.js';
import { NoteDeleteService } from '@/core/NoteDeleteService.js';
import { NoteCreateService } from '@/core/NoteCreateService.js';
import { NotificationService } from '@/core/NotificationService.js';
import { ChatMessageAccessError, ChatService, MAX_CHAT_MESSAGE_TEXT_LENGTH, MAX_REMOTE_CHAT_MESSAGE_FILES, MAX_ROOM_MEMBERS } from '@/core/ChatService.js';
import { ChatRosterService } from '@/core/ChatRosterService.js';
import { ChatRoomHistoryService } from '@/core/ChatRoomHistoryService.js';
import { HostPolicyService } from '@/core/HostPolicyService.js';
import { isDuplicateKeyValueError } from '@/misc/is-duplicate-key-value-error.js';
import { isTemporaryFetchFailure } from '@/misc/is-temporary-fetch-failure.js';
import { truncate } from '@/misc/truncate.js';
import { ChatVoiceService } from '@/core/ChatVoiceService.js';
import { VoiceBackendService as LiveKitService } from '@/core/VoiceBackendService.js';
import { RoleService } from '@/core/RoleService.js';
import { acquireApObjectLock } from '@/misc/distributed-lock.js';
import { concat, toArray, toSingle, unique } from '@/misc/prelude/array.js';
import type Logger from '@/logger.js';
import { IdService } from '@/core/IdService.js';
import { StatusError } from '@/misc/status-error.js';
import { UtilityService } from '@/core/UtilityService.js';
import { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { ApRendererService } from '@/core/activitypub/ApRendererService.js';
import { QueueService } from '@/core/QueueService.js';
import { MiChatRoom, MiChatRoomInvitation, MiChatRoomMembership, type UsersRepository, type NotesRepository, type FollowingsRepository, type AbuseUserReportsRepository, type FollowRequestsRepository, type MiChatMessage, type MiMeta, type ChatMessagesRepository, type ChatRoomsRepository, type ChatRoomInvitationsRepository, type ChatRoomMembershipsRepository } from '@/models/_.js';
import { MiBlocking } from '@/models/Blocking.js';
import { bindThis } from '@/decorators.js';
import type { MiLocalUser, MiRemoteUser, MiUser } from '@/models/User.js';
import type { MiNote } from '@/models/Note.js';
import type { MiDriveFile } from '@/models/DriveFile.js';
import { GlobalEventService } from '@/core/GlobalEventService.js';
import { AbuseReportService } from '@/core/AbuseReportService.js';
import { IdentifiableError } from '@/misc/identifiable-error.js';
import { parseRemoteChatDate } from './misc/chat-remote-date.js';
import { chatNoteText } from './misc/chat-payloads.js';
import { getApHrefNullable, getApId, getApIds, getApType, getOneApId, isAccept, isActor, isAdd, isAnnounce, isBlock, isCollection, isCollectionOrOrderedCollection, isCreate, isDelete, isEmoji, isFlag, isFollow, isInvite, isJoin, isLike, isMove, isPost, isReject, isRemove, isTombstone, isUndo, isUpdate, validActor, validPost } from './type.js';
import { ApNoteService } from './models/ApNoteService.js';
import { ApLoggerService } from './ApLoggerService.js';
import { ApDbResolverService } from './ApDbResolverService.js';
import { ApResolverService } from './ApResolverService.js';
import { ApAudienceService } from './ApAudienceService.js';
import { ApPersonService } from './models/ApPersonService.js';
import { ApQuestionService } from './models/ApQuestionService.js';
import { ApImageService } from './models/ApImageService.js';
import { ApChatRoomStateService } from './ApChatRoomStateService.js';
import { ApMfmService } from './ApMfmService.js';
import type { Resolver } from './ApResolverService.js';
import type { IAccept, IActivity, IAdd, IAnnounce, IBlock, ICreate, IDelete, IFlag, IFollow, IInvite, ILike, IObject, IRead, IReject, IRemove, IUndo, IUpdate, IMove, IPost } from './type.js';

const PENDING_ROOM_ACTIVITY_TTL = 6 * 60 * 60;
const MAX_PENDING_ROOM_ACTIVITIES = 100;
const MAX_PENDING_ROOM_ACTIVITY_ATTEMPTS = 3;
const MAX_PENDING_ROOMS_PER_ACTOR = 100;
const DEFERRED_CHAT_DELETE_TTL = 6 * 60 * 60;
const ROOM_FULL = 'skip: room is full';
const ROOM_ARCHIVED = 'skip: room is archived';
const ROOM_BANNED = 'skip: banned from the room';
const ROOM_BLOCKED = 'skip: blocked by the room owner';
const CHAT_ROOM_URI = /\/chat\/rooms\/([a-zA-Z0-9]+)$/;
const MAX_DEFERRED_CHAT_DELETES_PER_ACTOR = 1000;
// A server can make as many actors as it likes, so the stores are bounded per host as well.
// A room that is not known yet holds a handful of activities, so 1000 per host leaves ordinary use untouched.
const MAX_PENDING_ROOM_ACTIVITIES_PER_HOST = 1000;
const MAX_DEFERRED_CHAT_DELETES_PER_HOST = 5000;
// The most a deferred activity may take when serialized.
const MAX_PENDING_ROOM_ACTIVITY_LENGTH = 16384;

/** The message URI column holds at most 512 characters. */
function isChatMessageIdLength(uri: string): boolean {
	return uri.length <= 1024 && Array.from(uri).length <= 512;
}

/** Whether the inbox queue will try this activity again if it fails now. */
export type ActivityAttempt = { isLastAttempt?: boolean };

@Injectable()
export class ApInboxService {
	private logger: Logger;
	/** 古いリモートユーザー情報の再取得を実行中のURI。同じユーザーの再取得を同時に1回にまとめる */
	private readonly staleActorRefreshes = new Set<string>();

	constructor(
		@Inject(DI.config)
		private config: Config,

		@Inject(DI.redis)
		private redisClient: Redis.Redis,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.notesRepository)
		private notesRepository: NotesRepository,

		@Inject(DI.followingsRepository)
		private followingsRepository: FollowingsRepository,

		@Inject(DI.followRequestsRepository)
		private followRequestsRepository: FollowRequestsRepository,

		@Inject(DI.chatMessagesRepository)
		private chatMessagesRepository: ChatMessagesRepository,

		@Inject(DI.chatRoomsRepository)
		private chatRoomsRepository: ChatRoomsRepository,

		@Inject(DI.chatRoomInvitationsRepository)
		private chatRoomInvitationsRepository: ChatRoomInvitationsRepository,

		@Inject(DI.chatRoomMembershipsRepository)
		private chatRoomMembershipsRepository: ChatRoomMembershipsRepository,

		@Inject(DI.db)
		private db: DataSource,

		private userEntityService: UserEntityService,
		private noteEntityService: NoteEntityService,
		private utilityService: UtilityService,
		private hostPolicyService: HostPolicyService,
		private idService: IdService,
		private abuseReportService: AbuseReportService,
		private userFollowingService: UserFollowingService,
		private apAudienceService: ApAudienceService,
		private reactionService: ReactionService,
		private relayService: RelayService,
		private notePiningService: NotePiningService,
		private userBlockingService: UserBlockingService,
		private noteCreateService: NoteCreateService,
		private noteDeleteService: NoteDeleteService,
		private notificationService: NotificationService,
		private chatService: ChatService,
		private chatRoomChannelService: ChatRoomChannelService,
		private chatInviteLinkService: ChatInviteLinkService,
		private chatRoomBanService: ChatRoomBanService,
		private chatRosterService: ChatRosterService,
		private chatRoomHistoryService: ChatRoomHistoryService,
		private chatVoiceService: ChatVoiceService,
		private liveKitService: LiveKitService,
		private roleService: RoleService,
		private apRendererService: ApRendererService,
		private apResolverService: ApResolverService,
		private apDbResolverService: ApDbResolverService,
		private apLoggerService: ApLoggerService,
		private apNoteService: ApNoteService,
		private apPersonService: ApPersonService,
		private apQuestionService: ApQuestionService,
		private apImageService: ApImageService,
		private apChatRoomStateService: ApChatRoomStateService,
		private apMfmService: ApMfmService,
		private queueService: QueueService,
		private globalEventService: GlobalEventService,
	) {
		this.logger = this.apLoggerService.logger;
	}

	@bindThis
	public async performActivity(actor: MiRemoteUser, activity: IObject, resolver?: Resolver, options?: ActivityAttempt): Promise<string | void> {
		let result = undefined as string | void;
		if (isCollectionOrOrderedCollection(activity)) {
			const results = [] as [string, string | void][];
			// eslint-disable-next-line no-param-reassign
			resolver ??= await this.apResolverService.createResolver();

			const items = toArray(isCollection(activity) ? activity.items : activity.orderedItems);
			if (items.length >= resolver.getRecursionLimit()) {
				throw new Error(`skipping activity: collection would surpass recursion limit: ${this.utilityService.extractDbHost(actor.uri)}`);
			}

			for (const item of items) {
				const act = await resolver.resolve(item);
				if (act.id == null || this.utilityService.extractDbHost(act.id) !== this.utilityService.extractDbHost(actor.uri)) {
					this.logger.debug('skipping activity: activity id is null or mismatching');
					continue;
				}
				try {
					// 下で例外を握りつぶすので、この中の失敗はジョブの再試行につながらない。待たずに受け取った分だけ保存する
					results.push([getApId(item), await this.performOneActivity(actor, act, resolver, { isLastAttempt: true })]);
				} catch (err) {
					if (err instanceof Error || typeof err === 'string') {
						this.logger.error(err);
					} else {
						throw err;
					}
				}
			}

			const hasReason = results.some(([, reason]) => (reason != null && !reason.startsWith('ok')));
			if (hasReason) {
				result = results.map(([id, reason]) => `${id}: ${reason}`).join('\n');
			}
		} else {
			result = await this.performOneActivity(actor, activity, resolver, options);
		}

		// ついでにリモートユーザーの情報が古かったら更新しておく
		const actorUri = actor.uri;
		if (actorUri && !this.staleActorRefreshes.has(actorUri)
			&& (actor.lastFetchedAt == null || Date.now() - actor.lastFetchedAt.getTime() > 1000 * 60 * 60 * 24)) {
			this.staleActorRefreshes.add(actorUri);
			setImmediate(async () => {
				try {
					// 同一ユーザーの情報を再度処理するので、使用済みのresolverを再利用してはいけない
					await this.apPersonService.updatePerson(actorUri);
				} catch (err) {
					this.logger.error(err instanceof Error || typeof err === 'string' ? err : new Error('Stale actor refresh failed', { cause: err }));
				} finally {
					this.staleActorRefreshes.delete(actorUri);
				}
			});
		}
		return result;
	}

	@bindThis
	public async performOneActivity(actor: MiRemoteUser, activity: IObject, resolver?: Resolver, options?: ActivityAttempt): Promise<string | void> {
		if (actor.isSuspended) return;

		if (isCreate(activity)) {
			return await this.create(actor, activity, resolver, options);
		} else if (isDelete(activity)) {
			return await this.delete(actor, activity);
		} else if (isUpdate(activity)) {
			return await this.update(actor, activity, resolver, options);
		} else if (isFollow(activity)) {
			return await this.follow(actor, activity);
		} else if (isAccept(activity)) {
			return await this.accept(actor, activity, resolver);
		} else if (isReject(activity)) {
			return await this.reject(actor, activity, resolver);
		} else if (isAdd(activity)) {
			return await this.add(actor, activity, resolver);
		} else if (isRemove(activity)) {
			return await this.remove(actor, activity, resolver);
		} else if (isAnnounce(activity)) {
			return await this.announce(actor, activity, resolver, options);
		} else if (isLike(activity)) {
			return await this.like(actor, activity);
		} else if (isUndo(activity)) {
			return await this.undo(actor, activity, resolver);
		} else if (isBlock(activity)) {
			return await this.block(actor, activity);
		} else if (isFlag(activity)) {
			return await this.flag(actor, activity);
		} else if (isMove(activity)) {
			return await this.move(actor, activity, resolver);
		} else if (isInvite(activity)) {
			return await this.invite(actor, activity, resolver);
		} else if (isJoin(activity)) {
			return await this.chatInviteLinkService.receiveJoin(actor, activity);
		} else {
			return `unrecognized activity type: ${activity.type}`;
		}
	}

	@bindThis
	private async follow(actor: MiRemoteUser, activity: IFollow): Promise<string> {
		const followee = await this.apDbResolverService.getUserFromApId(activity.object);

		if (followee == null) {
			return 'skip: followee not found';
		}

		if (followee.host != null) {
			return 'skip: フォローしようとしているユーザーはローカルユーザーではありません';
		}

		// don't queue because the sender may attempt again when timeout
		await this.userFollowingService.follow(actor, followee, { requestId: activity.id });
		return 'ok';
	}

	@bindThis
	private async like(actor: MiRemoteUser, activity: ILike): Promise<string> {
		const targetUri = getApId(activity.object);
		const { isChatMessage, chatMessage, note } = await this.findReactionTarget(targetUri);

		if (isChatMessage && note == null) {
			const reaction = activity._misskey_reaction ?? activity.content ?? activity.name;
			if (typeof reaction !== 'string' || reaction === '') return 'skip: empty reaction';
			await this.apNoteService.extractEmojis(activity.tag ?? [], actor.host).catch(() => null);
			return await this.applyChatReaction(actor, targetUri, chatMessage, reaction, false, activity.id, { activity });
		}

		if (!note) return `skip: target note not found ${targetUri}`;

		await this.apNoteService.extractEmojis(activity.tag ?? [], actor.host).catch(() => null);

		try {
			await this.reactionService.create(actor, note, activity._misskey_reaction ?? activity.content ?? activity.name);
			return 'ok';
		} catch (err) {
			if (err instanceof IdentifiableError && err.id === '51c42bb4-931a-456b-bff7-e5a8a70dd298') {
				return 'skip: already reacted';
			} else {
				throw err;
			}
		}
	}

	/**
	 * A reply from another server is stored as a chat message under that server's own URI.
	 * Reactions to notes are frequent, so chat messages are looked up only when no note matches.
	 */
	private async findReactionTarget(uri: string): Promise<{ isChatMessage: boolean; chatMessage: MiChatMessage | null; note: MiNote | null; }> {
		if (this.isChatMessageUri(uri)) {
			const chatMessage = await this.chatService.findMessageByUri(uri);
			return { isChatMessage: true, chatMessage, note: chatMessage == null ? await this.apNoteService.fetchNote(uri) : null };
		}

		const note = await this.apNoteService.fetchNote(uri);
		if (note != null) return { isChatMessage: false, chatMessage: null, note };

		const chatMessage = await this.chatService.findMessageByUri(uri);
		return { isChatMessage: chatMessage != null, chatMessage, note: null };
	}

	/**
	 * A reaction can overtake its message. createChatMessage inserts the message and drains the
	 * deferred reactions under this lock, so the final lookup and the deferral must hold it too.
	 */
	private async applyChatReaction(actor: MiRemoteUser, targetUri: string, known: MiChatMessage | null, reaction: string, undo: boolean, activityId: string | undefined, options: { activity?: IObject; relayedInRoom?: MiChatRoom['id'] }): Promise<string> {
		const { activity, relayedInRoom } = options;
		const apply = async (message: MiChatMessage): Promise<string> => {
			try {
				// Someone who has left can still take a reaction back, but not add one.
				if (!undo && relayedInRoom == null && message.toRoomId != null) {
					const room = await this.chatRoomsRepository.findOneBy({ id: message.toRoomId });
					if (room != null) await this.assertKnownInRoom(room, actor);
				}
				if (undo) {
					await this.chatService.unreactRemote(actor, message, reaction, activityId, { activity });
				} else {
					await this.chatService.reactRemote(actor, message, reaction, activityId, { activity });
				}
				return 'ok';
			} catch (err) {
				if (err instanceof ChatMessageAccessError || err instanceof ChatChannelError) return `skip: ${err.message}`;
				throw err;
			}
		};
		if (known != null && activityId == null) return await apply(known);

		const unlock = await acquireApObjectLock(this.redisClient, targetUri);
		try {
			const message = await this.chatService.findMessageByUri(targetUri);
			if (message != null) return await apply(message);

			// 원래 주소로 온 리액션은 보관 사본에도 닿아야 한다. 중계된 리액션은 그 그룹의 사본만 본다.
			const copy = await this.chatRoomHistoryService.findArchivedCopyBySourceUri(targetUri, relayedInRoom);
			if (copy != null) return await apply(copy);

			if (await this.namesRoomThatIsGone(activity)) return 'skip: room was deleted';

			const stored = await this.chatService.storePendingChatReaction(actor.id, targetUri, reaction, undo, activityId, { roomId: relayedInRoom, activity });
			if (!stored) return 'skip: chat reaction was not deferred';
			return undo ? 'ok: pending chat Unreact' : 'ok: pending chat reaction';
		} finally {
			await unlock();
		}
	}

	@bindThis
	private async accept(actor: MiRemoteUser, activity: IAccept, resolver?: Resolver): Promise<string> {
		const uri = activity.id ?? activity;

		this.logger.info(`Accept: ${uri}`);

		// eslint-disable-next-line no-param-reassign
		resolver ??= await this.apResolverService.createResolver();

		const object = await resolver.resolve(activity.object).catch(err => {
			this.logger.error(`Resolution failed: ${err}`);
			throw err;
		});

		if (isFollow(object)) return await this.acceptFollow(actor, object);
		if (isInvite(object)) return await this.acceptInvite(actor, object, this.parseRemoteDate(activity.published));

		return `skip: Unknown Accept type: ${getApType(object)}`;
	}

	@bindThis
	private async acceptFollow(actor: MiRemoteUser, activity: IFollow): Promise<string> {
		// ※ activityはこっちから投げたフォローリクエストなので、activity.actorは存在するローカルユーザーである必要がある

		const follower = await this.apDbResolverService.getUserFromApId(activity.actor);

		if (follower == null) {
			return 'skip: follower not found';
		}

		if (follower.host != null) {
			return 'skip: follower is not a local user';
		}

		// relay
		const match = activity.id?.match(/follow-relay\/(\w+)/);
		if (match) {
			return await this.relayService.relayAccepted(match[1], actor);
		}

		await this.userFollowingService.acceptFollowRequest(actor, follower);
		return 'ok';
	}

	@bindThis
	private async acceptInvite(actor: MiRemoteUser, activity: IInvite, published: Date | null = null): Promise<string> {
		// actor is the one who accepted the invitation (invitee)
		// activity.target should be the actor who accepted
		// activity.object should be the room

		const roomObject = activity.object;
		if (typeof roomObject === 'string') return 'skip: object must be a full object, not a URI';

		const roomUri = getApId(roomObject);
		if (!roomUri) return 'skip: invalid room object';

		if (!CHAT_ROOM_URI.test(roomUri)) return 'skip: invalid room URI format';

		// Find the room
		const room = await this.chatRoomByUri(roomUri);
		if (!room) {
			this.logger.warn(`Room not found: ${roomUri}`);
			return 'skip: room not found';
		}

		// Only an actor we actually invited may join.
		// The room URI is rendered on the invitee's server, so its host says nothing about the room.
		// Consuming the invitation and creating the membership must be atomic:
		// - the conditional delete is the concurrency guard, so a cancelled or
		//   concurrently consumed invitation cannot add a membership;
		// - a failed membership insert rolls the delete back, so the invitation
		//   is not lost and the actor can retry.
		const result = await this.db.transaction(async (manager) => {
			const locked = await manager.findOne(MiChatRoom, { where: { id: room.id }, lock: { mode: 'pessimistic_write' } });
			if (locked == null) return 'skip: room not found';
			const pending = await manager.findOneBy(MiChatRoomInvitation, { roomId: room.id, userId: actor.id });
			if (pending == null) {
				// 차단이 초대를 지운 뒤 상대가 이미 받은 초대에 답했을 수 있다.
				const member = await manager.existsBy(MiChatRoomMembership, { roomId: room.id, userId: actor.id });
				if (!member && room.uri == null && await manager.existsBy(MiBlocking, { blockerId: room.ownerId, blockeeId: actor.id })) return ROOM_BLOCKED;
				return 'skip: invitation not found';
			}
			if (activity.published != null && this.answersEarlierInvitation(activity, pending)) return 'skip: this answers an earlier invitation';
			const lastStated = published != null ? await this.chatRosterService.lastMemberAt(room.id, actor.id, manager) : null;
			const alreadyLeft = published != null && lastStated != null && published <= lastStated;
			const consumed = await manager.delete(MiChatRoomInvitation, {
				id: pending.id,
				roomId: room.id,
				userId: actor.id,
			});
			if (consumed.affected !== 1) {
				return 'skip: invitation not found';
			}

			if (alreadyLeft) return 'skip: the member has left since';

			// The owner is always a member, so there is nothing to insert.
			if (room.ownerId === actor.id) {
				return 'ok';
			}

			const existingMembership = await manager.findOneBy(MiChatRoomMembership, {
				roomId: room.id,
				userId: actor.id,
			});
			if (existingMembership != null) {
				this.logger.info(`User ${actor.id} is already a member of room ${room.id}`);
				await this.chatRosterService.recordMemberAccept(room.id, actor.id, published, manager);
				return 'ok';
			}

			// Commit the delete: the invitee's server consumed its copy before sending Accept,
			// so the invitation can never be accepted again and would only block a new one.
			// 그룹장이 내보낸 계정은 어느 초대에 답하든 들이지 않는다. 정원·보관과 같이 상대 서버에 취소를 보낸다.
			if (await this.chatRoomBanService.isBanned(room.id, actor.id, manager)) return ROOM_BANNED;
			if (await manager.existsBy(MiBlocking, { blockerId: room.ownerId, blockeeId: actor.id })) return ROOM_BLOCKED;
			if (locked.isArchived) return ROOM_ARCHIVED;

			const membershipsCount = await manager.countBy(MiChatRoomMembership, { roomId: room.id });
			if (membershipsCount >= MAX_ROOM_MEMBERS) return ROOM_FULL;

			const membership = {
				id: this.idService.gen(),
				roomId: room.id,
				userId: actor.id,
			};

			await manager.insert(MiChatRoomMembership, membership);
			await this.chatRosterService.recordMemberAccept(room.id, actor.id, published, manager);

			this.logger.info(`Remote user ${actor.id} accepted invitation and joined room ${room.id}`);
			return 'ok';
		});

		if (result === ROOM_FULL || result === ROOM_ARCHIVED || result === ROOM_BANNED || result === ROOM_BLOCKED) {
			await this.revokeRemoteJoin(room, actor);
			// 초대 링크의 Join에 답한 초대였으면 그 Join에도 사유를 알린다. 요청한 서버가 사용자에게 사유를 보여 준다
			await this.chatInviteLinkService.refuseAcceptedJoin(room, actor, result === ROOM_FULL ? 'full' : result === ROOM_BANNED ? 'banned' : result === ROOM_BLOCKED ? 'blocked' : 'archived');
			return result;
		}
		if (result !== 'ok') return result;
		await this.chatInviteLinkService.forgetAcceptedJoin(room.id, actor.id);

		this.globalEventService.publishChatRoomStream(room.id, 'membershipStarted', { userId: actor.id });

		const owner = await this.usersRepository.findOneBy({ id: room.ownerId });
		if (owner == null) return result;

		const memberships = await this.chatRoomMembershipsRepository.findBy({ roomId: room.id });
		const memberIds = Array.from(new Set([owner.id, ...memberships.map(membership => membership.userId)]));
		const members = await this.usersRepository.findBy({ id: In(memberIds) });
		const roomActivityUri = this.apRendererService.genLocalChatRoomUri(room.id);
		const uriOf = (user: MiUser) => this.userEntityService.isLocalUser(user) ? this.userEntityService.genLocalUserUri(user.id) : user.uri!;

		for (const member of members) {
			// A room's owner is known from the room itself, so only the other members need announcing.
			if (member.id === actor.id || member.id === owner.id) continue;
			const activity = this.apRendererService.addContext({
				...this.apRendererService.renderAdd(owner as never, roomActivityUri, uriOf(member)),
				published: new Date().toISOString(),
			});
			if (actor.inbox != null) this.queueService.deliver(owner, activity, actor.inbox, false);
		}

		for (const member of members) {
			if (member.id === actor.id || member.id === owner.id) continue;
			if (!this.userEntityService.isRemoteUser(member) || member.isSuspended || member.inbox == null) continue;
			const activity = this.apRendererService.addContext({
				...this.apRendererService.renderAdd(owner as never, roomActivityUri, uriOf(actor)),
				published: new Date().toISOString(),
			});
			this.queueService.deliver(owner, activity, member.inbox, false);
		}

		const currentRoom = await this.chatRoomsRepository.findOneBy({ id: room.id });
		if (currentRoom?.hasChannels && owner.host == null && actor.inbox != null) {
			const snapshot = await this.chatRoomChannelService.snapshot(room.id);
			if (snapshot != null) await this.chatRoomChannelService.deliverWithCapability(owner, this.apRendererService.addContext(await this.apRendererService.renderChatRoomUpdate(snapshot.room, owner, snapshot.fields)), actor.inbox, false, actor.host);
		}

		return result;
	}

	/**
	 * The invitee's server repeats the time on the Invite it answers, which this server stated itself. Older than the one pending
	 * means the owner cancelled that invitation and sent a new one. A server that does not repeat it is taken at its word.
	 */
	private answersEarlierInvitation(answered: IObject, pending: MiChatRoomInvitation): boolean {
		const invitedAt = this.parseRemoteDate(answered.published);
		return invitedAt != null && invitedAt < this.idService.parse(pending.id).date;
	}

	/** The invitee's server added its membership before sending Accept, so it has to be told to drop it. */
	private async revokeRemoteJoin(room: MiChatRoom, invitee: MiRemoteUser): Promise<void> {
		const owner = await this.usersRepository.findOneBy({ id: room.ownerId });
		if (owner == null || owner.host != null || invitee.inbox == null) return;

		const activity = this.apRendererService.addContext({
			...this.apRendererService.renderRemove(owner, this.apRendererService.genLocalChatRoomUri(room.id), invitee.uri),
			published: new Date().toISOString(),
		});
		this.queueService.deliver(owner, activity, invitee.inbox, false);
	}

	@bindThis
	private async add(actor: MiRemoteUser, activity: IAdd, resolver?: Resolver): Promise<string | void> {
		if (actor.uri !== getApId(activity.actor)) {
			return 'invalid actor';
		}

		if (activity.target == null) {
			return 'target is null';
		}

		const targetUri = getApId(activity.target);
		if (CHAT_ROOM_URI.test(targetUri)) {
			const room = await this.chatRoomByUri(targetUri);
			if (room == null) {
				if (await this.chatRosterService.isRoomGone(targetUri)) return 'skip: room was deleted';
				return await this.storePendingRoomActivity(actor, activity) ? 'ok: room not found, activity deferred' : 'skip: room not found';
			}
			if (room.ownerId !== actor.id) return 'skip: only the room owner can add a member';

			const memberships = await this.chatRoomMembershipsRepository.findBy({ roomId: room.id });
			const userId = getApId(activity.object);
			const known = await this.apDbResolverService.getUserFromApId(userId);
			// Do not fetch another remote actor when full, but still order an Add
			// for a member we already know, so an older Remove cannot undo it.
			if (memberships.length >= MAX_ROOM_MEMBERS && known == null) return 'skip: room is full';
			const user = known ?? await this.apPersonService.resolvePerson(userId, resolver);
			if (user == null) return 'skip: user not found';
			// Only a local invitation acceptance may grant membership to a local user. This brings back one the roster took away before the owner heard of it.
			const isLocal = this.userEntityService.isLocalUser(user);
			if (isLocal && await this.chatRosterService.acceptedAt(room.id, user.id) == null) return 'skip: local membership is managed locally';
			if (user.id === room.ownerId) return 'skip: owner is already a member';

			const published = this.parseRemoteDate(activity.published);
			const result = await this.db.transaction(async manager => {
				const locked = await manager.findOne(MiChatRoom, { where: { id: room.id }, lock: { mode: 'pessimistic_write' } });
				if (locked == null) return 'skip: room not found';
				if (isLocal && await this.chatRosterService.acceptedAt(room.id, user.id, manager) == null) return 'skip: local membership is managed locally';
				const existing = await manager.findOneBy(MiChatRoomMembership, { roomId: room.id, userId: user.id });
				if (existing == null && await manager.countBy(MiChatRoomMembership, { roomId: room.id }) >= MAX_ROOM_MEMBERS) return 'skip: room is full';
				if (!await this.chatRosterService.claimAdd(room.id, user.id, published, manager)) return 'skip: a newer change to this member was applied';
				if (published == null) await this.chatRosterService.recordIfMissing(room.id, user.id, manager);
				if (existing != null) return 'existing';
				await manager.insert(MiChatRoomMembership, { id: this.idService.gen(), roomId: room.id, userId: user.id });
				return 'added';
			});
			if (result.startsWith('skip:')) return result;
			if (result === 'added') {
				this.globalEventService.publishChatRoomStream(room.id, 'membershipStarted', { userId: user.id });
				if (isLocal) this.chatService.notifyRoomListChanged([user.id]);
			}

			return 'ok: chat room member added';
		}

		if (activity.target === actor.featured) {
			const note = await this.apNoteService.resolveNote(activity.object, { resolver });
			if (note == null) return 'note not found';
			await this.notePiningService.addPinned(actor, note.id);
			return;
		}

		return `unknown target: ${activity.target}`;
	}

	@bindThis
	private async announce(actor: MiRemoteUser, activity: IAnnounce, resolver?: Resolver, options?: ActivityAttempt): Promise<string | void> {
		const uri = getApId(activity);

		this.logger.info(`Announce: ${uri}`);

		// eslint-disable-next-line no-param-reassign
		resolver ??= await this.apResolverService.createResolver();

		if (!activity.object) return 'skip: activity has no object property';

		const chatRoomUri = this.chatRoomUriOf(activity as unknown as IPost);
		if (chatRoomUri != null && typeof activity.object !== 'string' && getApType(activity.object) !== 'Note') {
			return await this.relayedChatActivity(actor, activity.object as IObject, chatRoomUri, resolver);
		}

		const targetUri = getApId(activity.object);
		if (targetUri.startsWith('bear:')) return 'skip: bearcaps url not supported.';

		if (chatRoomUri != null) return await this.relayedChatMessage(actor, activity, targetUri, chatRoomUri, resolver, options);

		const target = await resolver.resolve(activity.object).catch(e => {
			this.logger.error(`Resolution failed: ${e}`);
			throw e;
		});

		if (isPost(target)) return await this.announceNote(actor, activity, target);

		return `skip: unknown object type ${getApType(target)}`;
	}

	/**
	 * The room owner points at a message it received from another member. Only the owner may do this,
	 * and the message itself comes from its author's server, so the owner cannot put words in a member's mouth.
	 */
	private async relayedChatMessage(actor: MiRemoteUser, activity: IAnnounce, messageUri: string, roomUri: string, resolver: Resolver, options?: ActivityAttempt): Promise<string> {
		if (!this.isOnActorHost(roomUri, actor)) return 'skip: room is not on the relaying server';
		// The inbox turns away what a refused server sends. A relay must not let that in through the owner, or sign a request to it as a member.
		if (await this.hostPolicyService.isRefusedRemoteHost(this.utilityService.extractDbHost(messageUri))) return 'skip: refused host';

		const room = await this.chatRoomByUri(roomUri);
		if (room == null) return 'skip: room not found';
		if (room.ownerId !== actor.id) return 'skip: only the room owner can relay';

		// The ID of the relay of an edit has one more part after the message. A plain relay of a message already here has nothing to add.
		const existing = await this.chatService.findMessageByUri(messageUri);
		if (existing != null && !/#relay\/[^/]*\//.test(getApId(activity))) return 'skip: chat message exists';
		if (this.utilityService.isUriLocal(messageUri)) return 'skip: the message is from this server';

		// The request below is signed as a member, so it only goes to a server with someone in the room on it.
		// The owner may have heard of that someone before this server did.
		const messageHost = this.utilityService.extractDbHost(messageUri);
		if (!await this.isRoomMemberHost(room, messageHost)) {
			await this.chatRosterService.requestSync(room, messageHost);
			throw new Error(`relayed chat message is from a server with no known member: ${messageUri}`);
		}

		const member = await this.localRoomMemberFrom(room, getApIds(activity.to), resolver);
		if (member == null) return 'skip: no local members in room';

		// Only this request speaks for the member. The resolver of the activity also fetches the next item of a
		// collection and the actors the message names, and createNote takes what it fetched as publicly readable.
		const memberResolver = await this.apResolverService.createResolver();
		memberResolver.signAs(member);

		let object: IObject;
		try {
			object = await memberResolver.resolve(messageUri);
		} catch (err) {
			// The author's server serves it to members only and may not have heard that ours joined yet.
			throw new Error(`relayed chat message is not available yet: ${messageUri}: ${err}`);
		}

		const note = object as IPost;
		if (getApType(note) !== 'Note' || note._misskey_talk !== true || note.id !== messageUri) return 'skip: relayed object is not a chat message';
		if (this.chatRoomUriOf(note) !== roomUri) return 'skip: relayed message is from another room';
		if (note.attributedTo == null) return 'skip: relayed message has no author';

		const author = await this.apPersonService.resolvePerson(getOneApId(note.attributedTo), resolver);
		if (!this.userEntityService.isRemoteUser(author) || author.isSuspended) return 'skip: invalid relayed message author';

		if (existing != null) return await this.applyRelayedEdit(room, author as MiRemoteUser, existing, note);

		return await this.createChatMessage(resolver, author as MiRemoteUser, note, activity, options);
	}

	private async applyRelayedEdit(room: MiChatRoom, author: MiRemoteUser, message: MiChatMessage, note: IPost): Promise<string> {
		const text = this.chatMessageText(note);
		const editedAt = this.parseRemoteDate(note.updated);
		if (text == null || editedAt == null) return 'skip: relayed edit has nothing to apply';
		// The owner would not pass this on unless the author were still a member, so this server is the one behind.
		await this.assertKnownInRoom(room, author);

		const emojis = await this.apNoteService.extractEmojis(note.tag ?? [], author.host).catch(() => []);
		const unlock = await acquireApObjectLock(this.redisClient, message.uri ?? getApId(note));
		try {
			await this.chatService.updateRemoteMessage(author, message, text, editedAt, emojis.map(emoji => emoji.name), note._misskey_chatChannelRefs);
			return 'ok: chat message updated';
		} catch (err) {
			if (err instanceof ChatMessageAccessError || err instanceof ChatChannelError) return `skip: ${err.message}`;
			throw err;
		} finally {
			await unlock();
		}
	}

	private async isRoomMemberHost(room: MiChatRoom, host: string): Promise<boolean> {
		const memberships = await this.chatRoomMembershipsRepository.findBy({ roomId: room.id });
		const members = await this.usersRepository.findBy({ id: In([room.ownerId, ...memberships.map(membership => membership.userId)]) });
		return members.some(member => member.host === host);
	}

	/**
	 * What a member did that has no object of its own to fetch from their server. Only the owner vouches
	 * for it, so it counts only within the owner's room, and never for someone on this server.
	 */
	private async relayedChatActivity(actor: MiRemoteUser, activity: IObject, roomUri: string, resolver: Resolver): Promise<string> {
		const type = getApType(activity);
		if (type !== 'Delete' && type !== 'Undo' && type !== 'Like' && type !== 'EmojiReact') return `skip: ${type} is not relayed`;
		if (typeof activity.id !== 'string') return 'skip: relayed activity has no id';
		if (!this.isOnActorHost(roomUri, actor)) return 'skip: room is not on the relaying server';

		const room = await this.chatRoomByUri(roomUri);
		if (room == null) return 'skip: room not found';
		if (room.ownerId !== actor.id) return 'skip: only the room owner can relay';

		let doerUri: string;
		let doerHost: string;
		try {
			doerUri = getApId((activity as IActivity).actor);
			doerHost = this.utilityService.extractDbHost(doerUri);
		} catch {
			return 'skip: relayed activity has no actor';
		}
		if (this.utilityService.isUriLocal(doerUri)) return 'skip: nobody else speaks for someone on this server';
		if (await this.hostPolicyService.isRefusedRemoteHost(doerHost)) return 'skip: refused host';

		const doer = await this.apDbResolverService.getUserFromApId(doerUri) ?? await this.apPersonService.resolvePerson(doerUri, resolver);
		if (doer == null || !this.userEntityService.isRemoteUser(doer) || doer.isSuspended) return 'skip: invalid relayed actor';

		if (type === 'Delete') return await this.relayedChatDelete(room, doer as MiRemoteUser, activity as IDelete);
		return await this.relayedChatReaction(room, doer as MiRemoteUser, doerUri, activity, type === 'Undo');
	}

	private async relayedChatDelete(room: MiChatRoom, doer: MiRemoteUser, activity: IDelete): Promise<string> {
		let messageUri: string;
		try {
			messageUri = getApId(activity.object);
		} catch {
			return 'skip: invalid Delete object';
		}

		const unlock = await acquireApObjectLock(this.redisClient, messageUri);
		try {
			const message = await this.chatService.findMessageByUri(messageUri);
			if (message == null) {
				// The relay names the original URI; only copies kept in this room may be touched by it.
				let deleted = false;
				for (const copy of (await this.chatRoomHistoryService.findArchivedCopiesBySourceUri(messageUri)).filter(copy => copy.toRoomId === room.id)) {
					try {
						await this.chatService.deleteRemoteMessage(doer, copy);
						deleted = true;
					} catch (err) {
						if (err instanceof ChatMessageAccessError || err instanceof ChatChannelError) continue;
						throw err;
					}
				}
				if (deleted) return 'ok: chat message deleted';
				if (!this.isOnActorHost(messageUri, doer)) return 'skip: message is not on the actor\'s server';
				await this.assertKnownInRoom(room, doer);
				if (!await this.chatService.isRoomMember(room, doer.id)) return 'skip: not a member of the room';
				const stored = await this.storeDeferredChatDelete(doer, messageUri, room.id);
				return stored ? 'ok: chat message tombstone stored' : 'skip: too many deferred chat deletes';
			}
			if (message.toRoomId !== room.id) return 'skip: message is from another room';
			await this.chatService.deleteRemoteMessage(doer, message);
			return 'ok: chat message deleted';
		} catch (err) {
			if (err instanceof ChatMessageAccessError || err instanceof ChatChannelError) return `skip: ${err.message}`;
			throw err;
		} finally {
			await unlock();
		}
	}

	private async relayedChatReaction(room: MiChatRoom, doer: MiRemoteUser, doerUri: string, activity: IObject, undo: boolean): Promise<string> {
		const like = undo ? (activity as IUndo).object : activity;
		if (typeof like !== 'object' || !isLike(like as IObject)) return 'skip: relayed activity has no reaction in it';
		const reactionActivity = like as ILike;

		let messageUri: string;
		try {
			if (getApId(reactionActivity.actor) !== doerUri) return 'skip: relayed Undo is of someone else\'s reaction';
			messageUri = getApId(reactionActivity.object);
		} catch {
			return 'skip: invalid relayed reaction';
		}
		const reaction = reactionActivity._misskey_reaction ?? reactionActivity.content ?? reactionActivity.name;
		if (typeof reaction !== 'string' || reaction === '') return 'skip: empty reaction';

		const message = await this.chatService.findMessageByUri(messageUri);
		if (message != null && message.toRoomId !== room.id) return 'skip: message is from another room';

		if (!undo) {
			await this.assertKnownInRoom(room, doer);
			await this.fetchReactionEmoji(reactionActivity, reaction, doer);
		}
		return await this.applyChatReaction(doer, messageUri, message, reaction, undo, reactionActivity.id, { relayedInRoom: room.id });
	}

	/** The owner could pass on any image under this name, so only the reacting account's own server is asked what it looks like. */
	private async fetchReactionEmoji(like: ILike, reaction: string, doer: MiRemoteUser): Promise<void> {
		const tag = toArray(like.tag).find(candidate => typeof candidate === 'object' && getApType(candidate) === 'Emoji' && candidate.name === reaction);
		if (typeof tag?.id !== 'string') return;
		try {
			if (this.utilityService.extractDbHost(tag.id) !== doer.host) return;
			const resolver = await this.apResolverService.createResolver();
			const emoji = await resolver.resolve(tag.id);
			if (emoji.id === tag.id && isEmoji(emoji)) await this.apNoteService.extractEmojis(emoji, doer.host);
		} catch (err) {
			// The reaction still counts. It shows as text until the emoji arrives some other way.
			this.logger.warn(`Failed to fetch the emoji of a relayed reaction: ${err}`);
		}
	}

	private async localRoomMemberFrom(room: MiChatRoom, uris: string[], resolver: Resolver): Promise<MiLocalUser | null> {
		for (const uri of uris) {
			const user = await this.apPersonService.resolvePerson(uri, resolver).catch(() => null);
			if (user != null && this.userEntityService.isLocalUser(user) && await this.chatService.isRoomMember(room, user.id)) return user;
		}
		return null;
	}

	@bindThis
	private async announceNote(actor: MiRemoteUser, activity: IAnnounce, target: IPost, resolver?: Resolver): Promise<string | void> {
		if (actor.isSuspended) {
			return;
		}

		// リレーからのAnnounceかチェック
		const fromRelay = await this.relayService.isRelayActor(actor);
		const uri = getApId(fromRelay ? target : activity);

		// アナウンス先が許可されているかチェック
		if (!this.utilityService.isFederationAllowedUri(uri)) return;

		const activityUri = getApId(activity);
		const unlock = await acquireApObjectLock(this.redisClient, activityUri);

		try {
			// 既に同じURIを持つものが登録されていないかチェック
			const exist = await this.apNoteService.fetchNote(fromRelay ? target : uri);
			if (exist) {
				return;
			}

			// Announce対象をresolve
			let renote;
			try {
				renote = await this.apNoteService.resolveNote(target, { resolver });
				if (renote == null) return 'announce target is null';
			} catch (err) {
				// 対象が4xxならスキップ
				if (err instanceof StatusError) {
					if (!err.isRetryable) {
						return `Ignored announce target ${target.id} - ${err.statusCode}`;
					}
					return `Error in announce target ${target.id} - ${err.statusCode}`;
				}
				throw err;
			}

			// リレーからのAnnounceはリノートを作成せず、ノートを直接公開する
			if (fromRelay) {
				this.logger.info(`Publishing relay-delivered note: ${uri}`);
				const noteObj = await this.noteEntityService.pack(renote, null, { skipHide: true, withReactionAndUserPairCache: true });
				this.globalEventService.publishNotesStream(noteObj);
				return;
			}

			if (renote.userHost === null && renote.localOnly) {
				return 'skip: invalid actor for this activity';
			}

			if (!await this.noteEntityService.isVisibleForMe(renote, actor.id)) {
				return 'skip: invalid actor for this activity';
			}

			if (fromRelay) {
				const noteObj = await this.noteEntityService.pack(renote);
				this.globalEventService.publishNotesStream(noteObj);
				return;
			}

			this.logger.info(`Creating the (Re)Note: ${uri}`);

			const activityAudience = await this.apAudienceService.parseAudience(actor, activity.to, activity.cc, resolver);
			const createdAt = activity.published ? new Date(activity.published) : null;

			if (createdAt && createdAt < this.idService.parse(renote.id).date) {
				return 'skip: malformed createdAt';
			}

			await this.noteCreateService.create(actor, {
				createdAt,
				renote,
				visibility: activityAudience.visibility,
				visibleUsers: activityAudience.visibleUsers,
				uri,
			});
		} finally {
			unlock();
		}
	}

	@bindThis
	private async block(actor: MiRemoteUser, activity: IBlock): Promise<string> {
		// ※ activity.objectにブロック対象があり、それは存在するローカルユーザーのはず

		const blockee = await this.apDbResolverService.getUserFromApId(activity.object);

		if (blockee == null) {
			return 'skip: blockee not found';
		}

		if (blockee.host != null) {
			return 'skip: ブロックしようとしているユーザーはローカルユーザーではありません';
		}

		await this.userBlockingService.block(await this.usersRepository.findOneByOrFail({ id: actor.id }), await this.usersRepository.findOneByOrFail({ id: blockee.id }));
		return 'ok';
	}

	@bindThis
	private async create(actor: MiRemoteUser, activity: ICreate, resolver?: Resolver, options?: ActivityAttempt): Promise<string | void> {
		const uri = getApId(activity);

		this.logger.info(`Create: ${uri}`);

		if (!activity.object) return 'skip: activity has no object property';
		const targetUri = getApId(activity.object);
		if (targetUri.startsWith('bear:')) return 'skip: bearcaps url not supported.';

		// copy audiences between activity <=> object.
		if (typeof activity.object === 'object') {
			const to = unique(concat([toArray(activity.to), toArray(activity.object.to)]));
			const cc = unique(concat([toArray(activity.cc), toArray(activity.object.cc)]));

			activity.to = to;
			activity.cc = cc;
			activity.object.to = to;
			activity.object.cc = cc;
		}

		// If there is no attributedTo, use Activity actor.
		if (typeof activity.object === 'object' && !activity.object.attributedTo) {
			activity.object.attributedTo = activity.actor;
		}

		// eslint-disable-next-line no-param-reassign
		resolver ??= await this.apResolverService.createResolver();

		const object = await resolver.resolve(activity.object).catch(e => {
			this.logger.error(`Resolution failed: ${e}`);
			throw e;
		});

		if (isPost(object)) {
			// Check if this is a chat message (legacy Misskey format)
			if (typeof object === 'object' && '_misskey_talk' in object && object._misskey_talk === true) {
				await this.createChatMessage(resolver, actor, object, activity, options);
			} else {
				// Check if this is a reply to a chat message
				// If so, treat it as a chat message even without `_misskey_talk` flag
				let isReplyToChatMessage = false;
				if (typeof object === 'object' && object.inReplyTo) {
					try {
						const inReplyToUri = getApId(object.inReplyTo);
						// Check if inReplyTo is our chat message by checking the URI pattern and host
						const url = new URL(inReplyToUri);
						if (this.utilityService.isSelfHost(url.hostname) && inReplyToUri.includes('/chat/messages/')) {
							isReplyToChatMessage = true;
						} else {
							// Check if inReplyTo exists in our chat_messages table
							// This handles cases where the reply is to a previous reply that was saved as a chat message
							const inReplyToId = inReplyToUri.split('/').pop();
							if (inReplyToId) {
								const chatMessage = await this.chatMessagesRepository.findOneBy({ uri: inReplyToUri });
								if (chatMessage) {
									isReplyToChatMessage = true;
								}
							}
						}
					} catch (e) {
						// Ignore error, treat as normal note
					}
				}

				if (isReplyToChatMessage) {
					await this.createChatMessage(resolver, actor, object, activity, options);
				} else {
					await this.createNote(resolver, actor, object, false, activity);
				}
			}
		} else {
			return `Unknown type: ${getApType(object)}`;
		}
	}

	@bindThis
	private async createNote(resolver: Resolver, actor: MiRemoteUser, note: IObject, silent = false, activity?: ICreate): Promise<string> {
		const uri = getApId(note);

		if (typeof note === 'object') {
			if (actor.uri !== note.attributedTo) {
				return 'skip: actor.uri !== note.attributedTo';
			}

			if (typeof note.id === 'string') {
				if (this.utilityService.extractDbHost(actor.uri) !== this.utilityService.extractDbHost(note.id)) {
					return 'skip: host in actor.uri !== note.id';
				}
			} else {
				return 'skip: note.id is not a string';
			}
		}

		const unlock = await acquireApObjectLock(this.redisClient, uri);

		try {
			const exist = await this.apNoteService.fetchNote(note);
			if (exist) return 'skip: note exists';

			await this.apNoteService.createNote(note, actor, resolver, silent);
			return 'ok';
		} catch (err) {
			if (err instanceof StatusError && !err.isRetryable) {
				return `skip ${err.statusCode}`;
			} else {
				throw err;
			}
		} finally {
			unlock();
		}
	}

	private chatMessageText(object: IPost): string | null {
		return chatNoteText(object, (html, tag) => this.apMfmService.htmlToMfm(html, { tag }));
	}

	private chatRoomUriOf(object: IPost): string | null {
		for (const value of [object._misskey_chatRoom, object.context, object['@context']]) {
			const uri = this.chatRoomUriFromValue(value);
			if (uri != null) return uri;
		}
		return null;
	}

	private chatRoomUriFromValue(value: unknown): string | null {
		if (typeof value === 'string') {
			return CHAT_ROOM_URI.test(value) ? value : null;
		}
		if (Array.isArray(value)) {
			for (const item of value) {
				const uri = this.chatRoomUriFromValue(item);
				if (uri != null) return uri;
			}
			return null;
		}
		if (value != null && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
			const id = (value as { id: string }).id;
			return CHAT_ROOM_URI.test(id) ? id : null;
		}
		return null;
	}

	/**
	 * The row of a room named by its URI. A room number means something only on the server that gave it, so two servers can give the same one.
	 * A row with no URI is found by the number: a mirror from before URIs were kept, as long as the URI is on its owner's server,
	 * or a room owned here, which older servers write with their own host, so that the host says nothing about it.
	 */
	private async chatRoomByUri(uri: string): Promise<MiChatRoom | null> {
		const number = uri.match(CHAT_ROOM_URI)?.[1];
		if (number == null) return null;

		const mirror = await this.chatRoomsRepository.findOneBy({ uri });
		if (mirror != null) return mirror;

		const room = await this.chatRoomsRepository.findOneBy({ id: number });
		if (room == null || room.uri != null) return null;
		const owner = await this.usersRepository.findOneBy({ id: room.ownerId });
		if (owner == null) return null;
		return owner.host == null || this.isOnActorHost(uri, owner as MiRemoteUser) ? room : null;
	}

	/**
	 * Servers from before room URIs write a room in a message with their own host and the owner's number for it, whoever owns it.
	 * Only someone in the room can mean it, and with several such rooms there is no telling which one they mean.
	 */
	private async chatRoomNamedByOlderMember(uri: string, actor: MiRemoteUser): Promise<MiChatRoom | null> {
		const number = uri.match(CHAT_ROOM_URI)?.[1];
		if (number == null || !this.isOnActorHost(uri, actor)) return null;

		const rooms = await this.chatRoomsRepository.createQueryBuilder('room')
			.innerJoin(MiChatRoomMembership, 'membership', 'membership.roomId = room.id AND membership.userId = :userId', { userId: actor.id })
			.where('room.id = :number OR room.uri LIKE :uri', { number, uri: `%/chat/rooms/${number}` })
			.getMany();
		return rooms.length === 1 ? rooms[0] : null;
	}

	/** The room of a new message, or why it is skipped. Throws what the inbox queue's bounded retries can still resolve. */
	private async chatRoomForMessage(contextUri: string, recipients: MiUser[], actor: MiRemoteUser): Promise<MiChatRoom | string> {
		if (!CHAT_ROOM_URI.test(contextUri)) {
			this.logger.warn(`Invalid context URI format: ${contextUri}`);
			return 'skip: invalid context URI format';
		}

		// Check if the room exists locally
		const room = await this.chatRoomByUri(contextUri) ?? await this.chatRoomNamedByOlderMember(contextUri, actor);
		if (!room) {
			if (await this.chatRosterService.isRoomGone(contextUri)) return 'skip: room was deleted';
			// The Invite can still be in flight; use the inbox queue's bounded retries.
			throw new Error('chat room is not ready');
		}

		// Check if at least one recipient is a local user who is a member of the room
		let hasLocalMember = false;
		for (const recipient of recipients) {
			if (this.userEntityService.isLocalUser(recipient)) {
				// Check if this local user is a member of the room
				const isMember = await this.chatService.isRoomMember(room, recipient.id);
				if (isMember) {
					hasLocalMember = true;
					break;
				}
			}
		}

		if (!hasLocalMember) {
			for (const recipient of recipients) {
				if (this.userEntityService.isLocalUser(recipient) && await this.chatRoomInvitationsRepository.findOneBy({ roomId: room.id, userId: recipient.id })) {
					throw new Error('chat room membership is not ready');
				}
			}
			this.logger.warn('No local members found in the room');
			return 'skip: no local members in room';
		}

		// A new member's message can overtake the Accept or Add that makes them a member.
		// The inbox queue's bounded retries also end what a removed member keeps sending.
		await this.assertKnownInRoom(room, actor);
		if (!await this.chatService.isRoomMember(room, actor.id)) {
			// In a room owned here, this server decides. Only someone invited can still become a member.
			if (await this.chatRoomInvitationsRepository.findOneBy({ roomId: room.id, userId: actor.id }) == null) return 'skip: not a member of the room';
			throw new Error('chat room membership is not ready');
		}

		return room;
	}

	/**
	 * In another server's room, its owner may know a member this server has not heard of yet. The caller's
	 * activity is worth retrying once this server has read the roster. A room owned here knows its members, so this lets the caller decide.
	 */
	private async assertKnownInRoom(room: MiChatRoom, actor: MiUser): Promise<void> {
		if (await this.chatService.isRoomMember(room, actor.id)) return;
		const owner = await this.usersRepository.findOneBy({ id: room.ownerId });
		if (owner?.host == null) return;
		await this.chatRosterService.requestSync(room, actor.id);
		throw new Error('chat room membership is not ready');
	}

	/** Only for telling that a room is gone. Anyone can name any room here, so this says nothing about what the sender may do in it. */
	private async namesRoomThatIsGone(activity: IObject | undefined): Promise<boolean> {
		const roomUri = activity != null ? this.chatRoomUriOf(activity as IPost) : null;
		return roomUri != null && await this.chatRosterService.isRoomGone(roomUri);
	}

	/**
	 * The files of a new message, in the order of the Note. What this actor already stored is not downloaded
	 * again, so that a retry only fetches what failed. `failed` tells a failed download from something that is not a file,
	 * and `temporarilyFailed` tells one that may work later, such as a 429 or a broken connection, from one that never will.
	 */
	@bindThis
	public async resolveChatAttachments(actor: MiRemoteUser, object: IPost): Promise<{ files: MiDriveFile[]; failed: boolean; temporarilyFailed: boolean }> {
		const files = new Map<MiDriveFile['id'], MiDriveFile>();
		let failed = false;
		let temporarilyFailed = false;
		for (const attach of toArray(object.attachment).slice(0, MAX_REMOTE_CHAT_MESSAGE_FILES)) {
			try {
				if (typeof attach === 'object') attach.sensitive ??= object.sensitive;
				const file = await this.apImageService.findStoredImage(actor, attach) ?? await this.apImageService.resolveImage(actor, attach);
				if (file != null) files.set(file.id, file);
			} catch (err) {
				this.logger.warn(`Failed to resolve attachment: ${err}`);
				failed = true;
				if (isTemporaryFetchFailure(err)) temporarilyFailed = true;
			}
		}
		return { files: [...files.values()], failed, temporarilyFailed };
	}

	@bindThis
	private async createChatMessage(resolver: Resolver, actor: MiRemoteUser, object: IPost, activity: ICreate | IUpdate | IAnnounce, options?: ActivityAttempt): Promise<string> {
		if (typeof object !== 'object') return 'skip: object is not an object';
		if (typeof object.id !== 'string') return 'skip: object has no id';
		// The message URI column holds at most 512 characters; reject before resolving recipients or files.
		if (!isChatMessageIdLength(object.id)) return 'skip: chat message id is too long';
		if (object.attributedTo == null || getOneApId(object.attributedTo) !== actor.uri) return 'skip: actor.uri !== object.attributedTo';
		if (!this.isOnActorHost(object.id, actor)) return 'skip: host in actor.uri !== object.id';

		if (await this.redisClient.get(`chat_delete_upon_arrival:${object.id}:${encodeURIComponent(actor.uri)}`) === actor.uri) return 'skip: deleted';
		// A room message can reach us once per member inbox, so avoid repeating the network work below.
		// This is only a shortcut: the check under the lock remains the one that decides.
		const stored = await this.chatMessagesRepository.findOneBy({ uri: object.id });
		if (stored != null && getApType(activity) !== 'Update') return 'skip: chat message exists';
		this.logger.info(`Processing chat message: ${object.id}`);

		// Get recipients from the 'to' field
		// The sender may not have known our members yet. A relay from the owner addresses them itself.
		const toUris = getApType(activity) === 'Announce'
			? Array.from(new Set([...getApIds(object.to), ...getApIds(activity.to)]))
			: getApIds(object.to);
		if (!toUris || toUris.length === 0) return 'skip: no recipients';

		// Resolve recipient users
		const recipients: MiUser[] = [];
		for (const uri of toUris) {
			try {
				const user = await this.apPersonService.resolvePerson(uri, resolver);
				if (user) {
					recipients.push(user);
				}
			} catch (e) {
				this.logger.warn(`Failed to resolve recipient: ${uri}`);
			}
		}

		if (recipients.length === 0) return 'skip: no valid recipients';

		// Extract message content
		const text = this.chatMessageText(object);
		if (text != null && Array.from(text.trim()).length > MAX_CHAT_MESSAGE_TEXT_LENGTH) return 'skip: chat message is too long';
		const uri = object.id;
		const editedAt = this.parseRemoteDate(object.updated);
		// 글쓴 시각. 받는 서버가 이 시각으로 정렬해 호스트와 대화 순서를 맞춘다.
		const published = this.parseRemoteDate(object.published);

		const contextUri = this.chatRoomUriOf(object);
		const isGroup = contextUri != null;

		// The room context, not the recipient count, decides whether this is a group message.
		if (!isGroup && recipients.length !== 1) return 'skip: no room context';
		if (!isGroup) {
			const recipient = recipients[0];
			// A conversation between two users of other servers has nobody here to read it.
			if (!this.userEntityService.isLocalUser(recipient)) return 'skip: recipient is not a local user';
			const recipientCanChat = (await this.roleService.getUserPolicies(recipient.id)).chatAvailability !== 'unavailable';
			if (!recipientCanChat) {
				// Note creation can also fetch attachments and must not hold the chat insertion lock.
				const tombstoneKey = `chat_delete_upon_arrival:${object.id}:${encodeURIComponent(actor.uri)}`;
				if (await this.redisClient.get(tombstoneKey) === actor.uri) return 'skip: deleted';
				this.logger.info(`Recipient ${recipient.username} cannot use chat, converting to DM`);
				try {
					await this.apNoteService.createNote(object, actor, resolver, true);
				} catch (err) {
					if (err instanceof StatusError && !err.isRetryable) return `skip ${err.statusCode}`;
					throw err;
				}

				// Serialize with a Delete that may have seen no Note before its insertion.
				// Release this lock before deleteNote takes the same lock for its author check.
				const unlock = await acquireApObjectLock(this.redisClient, object.id);
				let deleted: boolean;
				try {
					deleted = await this.redisClient.get(tombstoneKey) === actor.uri;
				} finally {
					await unlock();
				}
				if (deleted) return await this.deleteNote(actor, object.id);
				return 'ok';
			}
		}

		// What follows costs downloads, so a message that would be refused stops here. The lock below decides again.
		if (stored == null) {
			try {
				if (isGroup) {
					const room = await this.chatRoomForMessage(contextUri, recipients, actor);
					if (typeof room === 'string') return room;
					if (await this.hasDeferredRoomChatDelete(actor, object.id, room.id)) return 'skip: deleted';
					await this.chatService.assertRemoteWriteAllowed(room);
					await this.resolveChatMessageChannel(room, object, options);
				} else {
					await this.chatService.assertCanSendToUser(actor, recipients[0]);
				}
			} catch (err) {
				if (err instanceof ChatMessageAccessError || err instanceof ChatChannelError) return `skip: ${err.message}`;
				throw err;
			}
		}

		// An edit does not change the files of a stored message.
		const { files, failed, temporarilyFailed } = stored == null ? await this.resolveChatAttachments(actor, object) : { files: [], failed: false, temporarilyFailed: false };

		// Extract emojis
		const emojis = await this.apNoteService.extractEmojis(object.tag ?? [], actor.host).catch(e => {
			this.logger.info(`extractEmojis: ${e}`);
			return [];
		});

		const apEmojis = emojis.map(emoji => emoji.name);

		// Recipient resolution and attachment downloads can outlast the lock lease.
		// Take a fresh lock only after network preparation, then recheck persistence state.
		const unlock = await acquireApObjectLock(this.redisClient, object.id);
		try {
			if (await this.redisClient.get(`chat_delete_upon_arrival:${object.id}:${encodeURIComponent(actor.uri)}`) === actor.uri) return 'skip: deleted';
			const existing = await this.chatMessagesRepository.findOneBy({ uri: object.id });
			if (existing != null) {
				if (getApType(activity) === 'Update') {
					if (text == null) return 'skip: chat message has no content';
					// 기록 가져오기가 수정 처리 도중 글을 먼저 저장했다면 명단 반영을 기다린 뒤 수정한다.
					const messageRoom = existing.toRoomId != null ? await this.chatRoomsRepository.findOneBy({ id: existing.toRoomId }) : null;
					if (messageRoom != null) await this.assertKnownInRoom(messageRoom, actor);
					await this.chatService.updateRemoteMessage(actor, existing, text, editedAt ?? new Date(), apEmojis, object._misskey_chatChannelRefs);
					return 'ok: chat message updated';
				}
				return 'skip: chat message exists';
			}

			// Saving now would lose the file for good, as a stored message does not fetch its files again. What did
			// arrive stays in the drive, so a retry only fetches the rest. When the retries run out, keep what arrived.
			if (temporarilyFailed && !options?.isLastAttempt) throw new Error('chat message attachment is temporarily unavailable');

			// Only a new message can be empty this way: an edit may clear the text of a stored message that keeps its file.
			if ((text == null || text.trim() === '') && files.length === 0) {
				// A failed download would otherwise leave an empty bubble for good. Let the inbox queue's bounded retries try again.
				if (failed) throw new Error('chat message attachment is not available');
				return 'skip: chat message has no content';
			}

			if (!isGroup) {
				// 1:1 chat
				const recipient = recipients[0];
				await this.chatService.createMessageToUser(actor, recipient, {
					text,
					files,
					uri,
					emojis: apEmojis,
					editedAt,
					dice: object._misskey_dice,
					replyToUri: object._misskey_chatReplyTo,
				});
			} else {
				// Group chat
				const room = await this.chatRoomForMessage(contextUri!, recipients, actor);
				if (typeof room === 'string') return room;
				if (await this.hasDeferredRoomChatDelete(actor, uri, room.id)) return 'skip: deleted';
				// 보관 사본으로 이미 남은 글은 실시간으로 다시 만들지 않는다. 수정도 사본을 바꾸지 않는다.
				const archived = await this.chatRoomHistoryService.findExistingCopy(room.id, uri);
				if (archived != null && archived.uri !== uri) return 'skip: archived copy exists';

				const toRoomChannelId = await this.resolveChatMessageChannel(room, object, options);

				// Create the message to the room
				await this.chatService.createMessageToRoom(actor, room, {
					text,
					toRoomChannelId,
					remoteChannelRefs: object._misskey_chatChannelRefs,
					files,
					uri,
					emojis: apEmojis,
					editedAt,
					dice: object._misskey_dice,
					published,
					replyToUri: object._misskey_chatReplyTo,
				});
			}

			const stored = await this.chatService.findMessageByUri(uri);
			if (stored != null) {
				await this.chatService.applyPendingChatReactions(stored).catch(err => {
					this.logger.warn(`Failed to apply deferred chat reactions: ${err}`);
				});
			}
			return 'ok';
		} catch (err) {
			// The recipient refused for good.
			if (err instanceof ChatMessageAccessError || err instanceof ChatChannelError) return `skip: ${err.message}`;
			// The attachment or recipient work above can outlast the lock, so another worker may have got there first.
			if (isDuplicateKeyValueError(err)) return 'skip: chat message exists';
			this.logger.error(`Failed to create chat message: ${err}`);
			throw err;
		} finally {
			await unlock();
		}
	}

	private async resolveChatMessageChannel(room: MiChatRoom, object: IPost, options?: ActivityAttempt): Promise<string | null> {
		if (!room.hasChannels && object._misskey_chatChannel == null) return null;
		try {
			const channelId = await this.chatRoomChannelService.remoteChannel(room, object._misskey_chatChannel);
			if (channelId !== undefined) return channelId;
		} catch (err) {
			if (err instanceof ChatChannelError) throw new ChatMessageAccessError(err.message);
			throw err;
		}
		const owner = await this.usersRepository.findOneBy({ id: room.ownerId });
		if (owner?.host == null || options?.isLastAttempt) throw new ChatMessageAccessError('unknown chat channel');
		await this.chatRosterService.requestSync(room, 'channels');
		throw new Error('chat room channel is not ready');
	}

	@bindThis
	private async delete(actor: MiRemoteUser, activity: IDelete): Promise<string> {
		if (actor.uri !== getApId(activity.actor)) {
			return 'invalid actor';
		}
		if (activity.object == null) return 'skip: invalid Delete object';

		// 削除対象objectのtype
		let formerType: string | undefined;

		if (typeof activity.object === 'string') {
			// typeが不明だけど、どうせ消えてるのでremote resolveしない
			formerType = undefined;
		} else {
			const object = activity.object;
			if (isTombstone(object)) {
				formerType = toSingle(object.formerType);
			} else {
				formerType = toSingle(object.type);
			}
		}

		let uri: string;
		try {
			uri = getApId(activity.object);
		} catch {
			return 'skip: invalid Delete object';
		}

		// Servers announce deleted accounts to everyone they know, so spare that flood the query.
		const isChatUri = uri !== actor.uri && (this.isChatMessageUri(uri) || await this.chatService.findMessageByUri(uri) != null);
		const unlock = isChatUri ? await acquireApObjectLock(this.redisClient, uri) : null;
		try {
			const chatMessage = isChatUri ? await this.chatService.findMessageByUri(uri) : null;
			if (chatMessage != null) {
				try {
					await this.chatService.deleteRemoteMessage(actor, chatMessage, { activity });
					return 'ok: chat message deleted';
				} catch (err) {
					if (err instanceof ChatMessageAccessError || err instanceof ChatChannelError) return `skip: ${err.message}`;
					throw err;
				}
			}

			// Archived copies never take the original URI, so the author's Delete has to reach them by sourceUri.
			if (isChatUri) {
				let deleted = false;
				for (const copy of await this.chatRoomHistoryService.findArchivedCopiesBySourceUri(uri)) {
					try {
						await this.chatService.deleteRemoteMessage(actor, copy, { activity });
						deleted = true;
					} catch (err) {
						if (err instanceof ChatMessageAccessError || err instanceof ChatChannelError) continue;
						throw err;
					}
				}
				// 사본 삭제와 일반 노트 삭제 계속 여부는 같은 주소의 노트를 한 번만 조회해 판단한다.
				const note = await this.apNoteService.fetchNote(uri);
				// 같은 주소의 일반 노트(채팅 불가 수신자의 DM 변환)가 있으면 사본 삭제에서 끝내지 않고
				// 아래의 일반 노트 삭제와 작성자 검사까지 이어져야 한다.
				if (deleted && note == null) return 'ok: chat message deleted';

				// A chat-disabled recipient stores the object as a private Note instead.
				// Let that object use the normal Note deletion and author checks below.
				if (note == null) {
					if (!this.isOnActorHost(uri, actor)) return 'skip: message is not on the actor\'s server';
					if (await this.namesRoomThatIsGone(activity)) return 'skip: room was deleted';
					const stored = await this.storeDeferredChatDelete(actor, uri);
					return stored ? 'ok: chat message tombstone stored' : 'skip: too many deferred chat deletes';
				}
			}
		} finally {
			if (unlock != null) await unlock();
		}

		// type不明でもactorとobjectが同じならばそれはPersonに違いない
		if (!formerType && actor.uri === uri) {
			formerType = 'Person';
		}

		// それでもなかったらおそらくNote
		if (!formerType) {
			formerType = 'Note';
		}

		if (formerType === 'Group' && uri.includes('/chat/rooms/')) {
			if (!CHAT_ROOM_URI.test(uri)) return 'skip: invalid room URI';
			const room = await this.chatRoomByUri(uri);
			if (room == null) {
				if (await this.chatRosterService.isRoomGone(uri)) return 'skip: room was deleted';
				return await this.storePendingRoomActivity(actor, activity) ? 'skip: room not found, activity deferred' : 'skip: room not found';
			}
			if (room.ownerId !== actor.id) return 'skip: only the room owner can delete it';
			// Keep the deletion after consuming pending activities: a delayed/retried Invite
			// must not recreate this mirror room or notify the invitee again.
			await this.chatRosterService.markRoomDeletedByOwner(uri);
			await this.chatService.deleteRoom(room, undefined, { federate: false });
			return 'ok: chat room deleted';
		}

		if (validPost.includes(formerType)) {
			return await this.deleteNote(actor, uri);
		} else if (validActor.includes(formerType)) {
			return await this.deleteActor(actor, uri);
		} else {
			return `Unknown type ${formerType}`;
		}
	}

	@bindThis
	private async deleteActor(actor: MiRemoteUser, uri: string): Promise<string> {
		this.logger.info(`Deleting the Actor: ${uri}`);

		if (actor.uri !== uri) {
			return `skip: delete actor ${actor.uri} !== ${uri}`;
		}

		if (!(await this.usersRepository.update({ id: actor.id, isDeleted: false }, { isDeleted: true })).affected) {
			return 'skip: already deleted or actor not found';
		}

		const job = await this.queueService.createDeleteAccountJob(actor);

		this.globalEventService.publishInternalEvent('remoteUserUpdated', { id: actor.id });

		return `ok: queued ${job.name} ${job.id}`;
	}

	@bindThis
	private async deleteNote(actor: MiRemoteUser, uri: string): Promise<string> {
		this.logger.info(`Deleting the Note: ${uri}`);

		const unlock = await acquireApObjectLock(this.redisClient, uri);

		try {
			const note = await this.apDbResolverService.getNoteFromApId(uri);

			if (note == null) {
				return 'message not found';
			}

			if (note.userId !== actor.id) {
				return '投稿を削除しようとしているユーザーは投稿の作成者ではありません';
			}

			await this.noteDeleteService.delete(actor, note);
			return 'ok: note deleted';
		} finally {
			unlock();
		}
	}

	@bindThis
	private async flag(actor: MiRemoteUser, activity: IFlag): Promise<string> {
		// objectは `(User|Note) | (User|Note)[]` だけど、全パターンDBスキーマと対応させられないので
		// 対象ユーザーは一番最初のユーザー として あとはコメントとして格納する
		const uris = getApIds(activity.object);

		const userIds = uris
			.filter(uri => uri.startsWith(this.config.url + '/users/'))
			.map(uri => uri.split('/').at(-1))
			.filter(x => x != null);
		const users = await this.usersRepository.findBy({
			id: In(userIds),
		});
		if (users.length < 1) return 'skip';

		await this.abuseReportService.report([{
			targetUserId: users[0].id,
			targetUserHost: users[0].host,
			reporterId: actor.id,
			reporterHost: actor.host,
			comment: `${activity.content}\n${JSON.stringify(uris, null, 2)}`,
		}]);

		return 'ok';
	}

	@bindThis
	private async reject(actor: MiRemoteUser, activity: IReject, resolver?: Resolver): Promise<string> {
		const uri = activity.id ?? activity;

		this.logger.info(`Reject: ${uri}`);

		// 초대 링크 Join의 거절에는 이 서버가 보낸 Join이 실려 온다. 조회할 수 있는 객체가 아니므로 resolve하지 않는다
		if (typeof activity.object === 'object' && !Array.isArray(activity.object) && isJoin(activity.object)) {
			return await this.chatInviteLinkService.receiveJoinReject(actor, activity);
		}

		// eslint-disable-next-line no-param-reassign
		resolver ??= await this.apResolverService.createResolver();

		const object = await resolver.resolve(activity.object).catch(e => {
			this.logger.error(`Resolution failed: ${e}`);
			throw e;
		});

		if (isFollow(object)) return await this.rejectFollow(actor, object);
		if (isInvite(object)) return await this.rejectInvite(actor, activity);

		return `skip: Unknown Reject type: ${getApType(object)}`;
	}

	@bindThis
	private async rejectFollow(actor: MiRemoteUser, activity: IFollow): Promise<string> {
		// ※ activityはこっちから投げたフォローリクエストなので、activity.actorは存在するローカルユーザーである必要がある

		const follower = await this.apDbResolverService.getUserFromApId(activity.actor);

		if (follower == null) {
			return 'skip: follower not found';
		}

		if (!this.userEntityService.isLocalUser(follower)) {
			return 'skip: follower is not a local user';
		}

		// relay
		const match = activity.id?.match(/follow-relay\/(\w+)/);
		if (match) {
			return await this.relayService.relayRejected(match[1], actor);
		}

		await this.userFollowingService.remoteReject(actor, follower);
		return 'ok';
	}

	@bindThis
	private async rejectInvite(actor: MiRemoteUser, activity: IReject): Promise<string> {
		// actor is the one who rejected the invitation (invitee)
		// activity is the Reject activity
		// activity.object should be the Invite object being rejected
		// activity.object.object should be the room URI

		this.logger.info(`[rejectInvite] Processing rejection from actor: ${actor.id}, username: ${actor.username}@${actor.host}`);

		const inviteObject = activity.object;
		if (typeof inviteObject === 'string') {
			this.logger.warn(`[rejectInvite] inviteObject is a string: ${inviteObject}`);
			return 'skip: object must be a full Invite object, not a URI';
		}

		this.logger.info(`[rejectInvite] inviteObject type: ${(inviteObject as any).type}`);

		// The Invite object contains the room URI in its object property
		const roomObject = (inviteObject as any).object;
		if (!roomObject) {
			this.logger.warn('[rejectInvite] invite object missing room');
			return 'skip: invite object missing room';
		}

		const roomUri = getApId(roomObject);
		if (!roomUri) {
			this.logger.warn('[rejectInvite] invalid room object');
			return 'skip: invalid room object';
		}

		this.logger.info(`[rejectInvite] Room URI: ${roomUri}`);

		if (!CHAT_ROOM_URI.test(roomUri)) return 'skip: invalid room URI format';

		const room = await this.chatRoomByUri(roomUri);
		if (room == null) {
			this.logger.warn(`[rejectInvite] Room not found: ${roomUri}`);
			return 'skip: invitation not found';
		}
		const roomId = room.id;

		// Older than what the same server said last. The invitation is by this server's clock, so it cannot be compared with that.
		const published = this.parseRemoteDate(activity.published);
		if (published != null) {
			const last = await this.chatRosterService.lastMemberAt(roomId, actor.id);
			if (last != null && published < last) return 'skip: a newer change to this member was applied';
		}

		this.logger.info(`[rejectInvite] Searching for invitation - roomId: ${roomId}, userId: ${actor.id}`);

		// Find the invitation and delete it
		const invitation = await this.chatRoomInvitationsRepository.findOneBy({
			roomId,
			userId: actor.id,
		});

		if (!invitation) {
			this.logger.warn(`[rejectInvite] Invitation not found for roomId: ${roomId}, userId: ${actor.id}`);
			// Try to find all invitations for this room to debug
			const allInvitations = await this.chatRoomInvitationsRepository.findBy({ roomId });
			this.logger.warn(`[rejectInvite] All invitations for room ${roomId}: ${JSON.stringify(allInvitations.map(i => ({ id: i.id, userId: i.userId })))}`);
			return 'skip: invitation not found';
		}

		if (this.answersEarlierInvitation(inviteObject as IObject, invitation)) return 'skip: this answers an earlier invitation';

		this.logger.info(`[rejectInvite] Found invitation: ${invitation.id}, deleting...`);

		// Delete the invitation
		const deleteResult = await this.chatRoomInvitationsRepository.delete({ id: invitation.id });

		this.logger.info(`[rejectInvite] Delete result: ${JSON.stringify(deleteResult)}`);
		this.logger.info(`[rejectInvite] Successfully deleted invitation ${invitation.id} from user ${actor.id} for room ${roomId}`);

		// The owner's room says who is still invited, and no room event tells them the answer was no.
		this.chatService.notifyRoomListChanged([room.ownerId]);

		return 'ok';
	}

	@bindThis
	private async remove(actor: MiRemoteUser, activity: IRemove, resolver?: Resolver): Promise<string | void> {
		if (actor.uri !== getApId(activity.actor)) {
			return 'invalid actor';
		}

		if (activity.target == null) {
			return 'target is null';
		}

		if (activity.target === actor.featured) {
			const note = await this.apNoteService.resolveNote(activity.object, { resolver });
			if (note == null) return 'note not found';
			await this.notePiningService.removePinned(actor, note.id);
			return;
		}

		// Handle chat room membership removal
		const targetUri = getApId(activity.target);
		this.logger.info(`[ApInboxService.remove] Processing Remove activity, target: ${targetUri}`);

		if (CHAT_ROOM_URI.test(targetUri)) {
			this.logger.info(`[ApInboxService.remove] Matched room: ${targetUri}, actor: ${actor.uri}`);

			const room = await this.chatRoomByUri(targetUri);
			if (!room) {
				this.logger.warn(`[ApInboxService.remove] Room not found: ${targetUri}`);
				return 'room not found';
			}

			let member: MiUser = actor;
			if (activity.object != null) {
				let memberUri: string;
				try {
					memberUri = getApId(activity.object);
				} catch {
					return 'skip: invalid Remove object';
				}
				if (memberUri !== actor.uri) {
					if (room.ownerId !== actor.id) return 'skip: only the room owner can remove another member';
					const resolved = await this.apDbResolverService.getUserFromApId(memberUri) ?? await this.apPersonService.resolvePerson(memberUri, resolver);
					if (resolved == null) return 'skip: user not found';
					member = resolved;
				}
			}

			if (member.id === room.ownerId) return 'skip: owner cannot be removed';

			const owner = await this.usersRepository.findOneBy({ id: room.ownerId });
			const published = this.parseRemoteDate(activity.published);
			const result = await this.db.transaction(async manager => {
				const locked = await manager.findOne(MiChatRoom, { where: { id: room.id }, lock: { mode: 'pessimistic_write' } });
				if (locked == null) return 'room not found';
				if (owner?.host == null) {
					// Someone neither in the room nor invited has nothing to place in order.
					const known = await manager.findOneBy(MiChatRoomMembership, { roomId: room.id, userId: member.id }) != null ||
						await manager.findOneBy(MiChatRoomInvitation, { roomId: room.id, userId: member.id }) != null;
					if (!known) return 'absent';
					if (!await this.chatRosterService.claimOwnRemove(room.id, member.id, published, manager)) return 'stale';
				} else if (room.ownerId === actor.id) {
					if (!await this.chatRosterService.claimRemove(room.id, member.id, published, manager)) return 'stale';
					if (this.userEntityService.isLocalUser(member)) await this.chatRosterService.forgetAccepted(room.id, member.id, manager);
				}
				// A member leaving another server's room goes by arrival, because their clock cannot be compared with the owner's.
				const deleted = await manager.delete(MiChatRoomMembership, { roomId: room.id, userId: member.id });
				return (deleted.affected ?? 0) > 0 ? 'removed' : 'absent';
			});
			if (result === 'room not found') return result;
			if (result === 'stale') return 'skip: a newer change to this member was applied';
			const removed = result === 'removed';
			if (removed) await this.chatService.finishRoomMemberRemoval(room, member);

			this.logger.info(`[ApInboxService.remove] Removed: ${removed}, room: ${room.id}, user: ${member.id}`);

			// このサーバーが持つルームなら、抜けたメンバーを通話からも外す。
			// 外せなくてもジョブは失敗させない。メンバーでない参加者は通話の定期的な読み直し (ChatVoiceService.sweep) が外す
			if (removed) {
				if (owner != null && owner.host == null) {
					await this.liveKitService.removeParticipant(room.id, this.liveKitService.identityOf(member)).catch(err => {
						this.logger.warn(`[ApInboxService.remove] Failed to remove ${member.uri} from the voice call in ${room.id}`, { error: err });
					});

					if (member.host != null && member.uri != null) {
						await this.relayChatRoomLeave(room, owner, member as MiRemoteUser);
					}
				}
			}

			return 'ok: removed from chat room';
		}

		return `unknown target: ${activity.target}`;
	}

	/** Members on other servers learn the roster from the owner, as they did when this member joined. */
	private async relayChatRoomLeave(room: MiChatRoom, owner: MiUser, leaver: MiRemoteUser): Promise<void> {
		const memberships = await this.chatRoomMembershipsRepository.findBy({ roomId: room.id });
		const members = await this.usersRepository.findBy({ id: In(memberships.map(membership => membership.userId)) });
		const inboxes = new Set<string>();
		for (const member of members) {
			if (member.id !== leaver.id && this.userEntityService.isRemoteUser(member) && member.inbox != null) inboxes.add(member.inbox);
		}
		if (inboxes.size === 0) return;

		const activity = this.apRendererService.addContext({
			...this.apRendererService.renderRemove(owner, this.apRendererService.genLocalChatRoomUri(room.id), leaver.uri),
			published: new Date().toISOString(),
		});
		for (const inbox of inboxes) {
			this.queueService.deliver(owner, activity, inbox, false);
		}
	}

	@bindThis
	private async undo(actor: MiRemoteUser, activity: IUndo, resolver?: Resolver): Promise<string> {
		if (actor.uri !== getApId(activity.actor)) {
			return 'invalid actor';
		}

		const uri = activity.id ?? activity;

		this.logger.info(`Undo: ${uri}`);

		// eslint-disable-next-line no-param-reassign
		resolver ??= await this.apResolverService.createResolver();

		const object = await resolver.resolve(activity.object).catch(e => {
			this.logger.error(`Resolution failed: ${e}`);
			throw e;
		});

		// don't queue because the sender may attempt again when timeout
		if (isFollow(object)) return await this.undoFollow(actor, object);
		if (isBlock(object)) return await this.undoBlock(actor, object);
		if (isLike(object)) {
			const targetUri = getApId(object.object);
			const { isChatMessage, chatMessage, note } = await this.findReactionTarget(targetUri);
			if (isChatMessage && (chatMessage != null || note == null)) {
				const reaction = object._misskey_reaction ?? object.content ?? object.name;
				if (typeof reaction !== 'string' || reaction === '') return 'skip: empty reaction';
				return await this.applyChatReaction(actor, targetUri, chatMessage, reaction, true, object.id, { activity });
			}
			return await this.undoLike(actor, object);
		}
		if (isAnnounce(object)) return await this.undoAnnounce(actor, object);
		if (isAccept(object)) return await this.undoAccept(actor, object);
		if (isInvite(object)) return await this.undoInvite(actor, object, this.parseRemoteDate(activity.published), activity);

		return `skip: unknown object type ${getApType(object)}`;
	}

	@bindThis
	private async undoAccept(actor: MiRemoteUser, activity: IAccept): Promise<string> {
		const follower = await this.apDbResolverService.getUserFromApId(activity.object);
		if (follower == null) {
			return 'skip: follower not found';
		}

		const isFollowing = await this.followingsRepository.exists({
			where: {
				followerId: follower.id,
				followeeId: actor.id,
			},
		});

		if (isFollowing) {
			await this.userFollowingService.unfollow(follower, actor);
			return 'ok: unfollowed';
		}

		return 'skip: フォローされていない';
	}

	@bindThis
	private async undoInvite(actor: MiRemoteUser, activity: IInvite, published: Date | null = null, undo?: IUndo): Promise<string> {
		// Parse the room object from the Invite activity
		const roomObject = activity.object;
		if (typeof roomObject === 'string') return 'skip: object must be a full object, not a URI';

		const roomUri = getApId(roomObject);
		if (!roomUri) return 'skip: invalid room object';

		if (!CHAT_ROOM_URI.test(roomUri)) return 'skip: invalid room URI format';

		// Get the target user (invitee)
		const targetUri = getApHrefNullable(activity.target);
		if (!targetUri) return 'skip: invalid activity target';

		const invitee = await this.apDbResolverService.getUserFromApId(targetUri);
		if (!invitee) return 'skip: target user not found';
		if (!this.userEntityService.isLocalUser(invitee)) return 'skip: target user is not local';

		// Only the room owner can cancel an invitation
		const room = await this.chatRoomByUri(roomUri);
		if (room == null && undo != null) {
			// This overtook its Invite. Kept with the room's other early activities, so that the Invite cannot offer what was cancelled.
			if (await this.chatRosterService.isRoomGone(roomUri)) return 'skip: room was deleted';
			return await this.storePendingRoomActivity(actor, undo) ? 'ok: room not found, activity deferred' : 'skip: room not found';
		}
		if (!room || room.ownerId !== actor.id) return 'skip: only the room owner can cancel an invitation';
		const roomId = room.id;

		const result = await this.db.transaction(async manager => {
			const locked = await manager.findOne(MiChatRoom, { where: { id: roomId }, lock: { mode: 'pessimistic_write' } });
			if (locked == null) return 'missing';
			const last = await this.chatRosterService.lastRosterAt(roomId, invitee.id, manager);
			if (published != null && last != null && published < last) return 'stale';
			const invitation = await manager.findOneBy(MiChatRoomInvitation, { roomId, userId: invitee.id });
			if (invitation != null) {
				await manager.delete(MiChatRoomInvitation, { id: invitation.id });
				if (published != null) await this.chatRosterService.advance(roomId, invitee.id, published, manager);
				return 'cancelled';
			}
			// An untimed cancellation cannot be ordered against an invitation already accepted here.
			if (published == null || (last != null && published <= last)) return 'absent';
			await this.chatRosterService.advance(roomId, invitee.id, published, manager);
			await this.chatRosterService.forgetAccepted(roomId, invitee.id, manager);
			const deleted = await manager.delete(MiChatRoomMembership, { roomId, userId: invitee.id });
			return (deleted.affected ?? 0) > 0 ? 'removed' : 'absent';
		});
		if (result === 'stale') return 'skip: a newer change to this member was applied';
		if (result === 'cancelled') {
			this.chatService.notifyRoomListChanged([invitee.id]);
			this.logger.info(`Cancelled invitation: room=${roomId}, user=${invitee.id}`);
			return 'ok: invitation cancelled';
		}
		if (result === 'removed') {
			await this.chatService.finishRoomMemberRemoval(room, invitee);
			this.logger.info(`Took back a membership whose invitation was cancelled: room=${roomId}, user=${invitee.id}`);
			return 'ok: membership taken back';
		}
		return 'skip: invitation not found';
	}

	@bindThis
	private async undoAnnounce(actor: MiRemoteUser, activity: IAnnounce): Promise<string> {
		const uri = getApId(activity);

		const note = await this.notesRepository.findOneBy({
			uri,
			userId: actor.id,
		});

		if (!note) return 'skip: no such Announce';

		await this.noteDeleteService.delete(actor, note);
		return 'ok: deleted';
	}

	@bindThis
	private async undoBlock(actor: MiRemoteUser, activity: IBlock): Promise<string> {
		const blockee = await this.apDbResolverService.getUserFromApId(activity.object);

		if (blockee == null) {
			return 'skip: blockee not found';
		}

		if (blockee.host != null) {
			return 'skip: ブロック解除しようとしているユーザーはローカルユーザーではありません';
		}

		await this.userBlockingService.unblock(await this.usersRepository.findOneByOrFail({ id: actor.id }), blockee);
		return 'ok';
	}

	@bindThis
	private async undoFollow(actor: MiRemoteUser, activity: IFollow): Promise<string> {
		const followee = await this.apDbResolverService.getUserFromApId(activity.object);
		if (followee == null) {
			return 'skip: followee not found';
		}

		if (followee.host != null) {
			return 'skip: フォロー解除しようとしているユーザーはローカルユーザーではありません';
		}

		const requestExist = await this.followRequestsRepository.exists({
			where: {
				followerId: actor.id,
				followeeId: followee.id,
			},
		});

		const isFollowing = await this.followingsRepository.exists({
			where: {
				followerId: actor.id,
				followeeId: followee.id,
			},
		});

		if (requestExist) {
			await this.userFollowingService.cancelFollowRequest(followee, actor);
			return 'ok: follow request canceled';
		}

		if (isFollowing) {
			await this.userFollowingService.unfollow(actor, followee);
			return 'ok: unfollowed';
		}

		return 'skip: リクエストもフォローもされていない';
	}

	@bindThis
	private async undoLike(actor: MiRemoteUser, activity: ILike): Promise<string> {
		const targetUri = getApId(activity.object);

		const note = await this.apNoteService.fetchNote(targetUri);
		if (!note) return `skip: target note not found ${targetUri}`;

		await this.reactionService.delete(actor, note).catch(e => {
			if (e.id === '60527ec9-b4cb-4a88-a6bd-32d3ad26817d') return;
			throw e;
		});

		return 'ok';
	}

	@bindThis
	private async update(actor: MiRemoteUser, activity: IUpdate, resolver?: Resolver, options?: ActivityAttempt): Promise<string> {
		if (actor.uri !== getApId(activity.actor)) {
			return 'skip: invalid actor';
		}

		// 通話の参加者の現況はルームの持ち主から中身ごと届く。URL だけのものは受け付けないので、ここでは何も取りに行かない
		if (typeof activity.object !== 'string' && getApType(activity.object) === 'ChatRoomVoiceState') {
			return await this.chatVoiceService.receiveRemoteSnapshot(actor, activity.object);
		}

		this.logger.debug(`Update: ${getApId(activity.object)}`);

		// eslint-disable-next-line no-param-reassign
		resolver ??= await this.apResolverService.createResolver();

		const object = await resolver.resolve(activity.object).catch(e => {
			this.logger.error(`Resolution failed: ${e}`);
			throw e;
		});

		// A reply from another server is stored as a chat message, but that server does not know it is one.
		if (getApType(object) === 'Note' && ((object as IPost)._misskey_talk === true || (typeof object.id === 'string' && await this.chatService.findMessageByUri(object.id) != null))) {
			const note = object as IPost;
			if (note.attributedTo == null || actor.uri !== getOneApId(note.attributedTo)) return 'skip: actor.uri !== note.attributedTo';
			if (typeof note.id !== 'string') return 'skip: chat message has no id';
			if (this.utilityService.extractDbHost(actor.uri) !== this.utilityService.extractDbHost(note.id)) return 'skip: host in actor.uri !== note.id';

			try {
				const message = await this.chatService.findMessageByUri(note.id);
				if (message == null) {
					if (await this.apNoteService.fetchNote(note.id) != null) {
						return await this.updateNote(resolver, actor, { ...note, attributedTo: getOneApId(note.attributedTo) }, false, activity);
					}
					return await this.createChatMessage(resolver, actor, note, activity, options);
				}

				const text = this.chatMessageText(note);
				if (text == null) return 'skip: chat message has no content';

				const editedAt = this.parseRemoteDate(note.updated) ?? new Date();
				const emojis = await this.apNoteService.extractEmojis(note.tag ?? [], actor.host);

				const messageRoom = message.toRoomId != null ? await this.chatRoomsRepository.findOneBy({ id: message.toRoomId }) : null;
				if (messageRoom != null) await this.assertKnownInRoom(messageRoom, actor);

				await this.chatService.updateRemoteMessage(actor, message, text, editedAt, emojis.map(emoji => emoji.name), note._misskey_chatChannelRefs);
				return 'ok: chat message updated';
			} catch (err) {
				if (err instanceof ChatMessageAccessError || err instanceof ChatChannelError) return `skip: ${err.message}`;
				throw err;
			}
		}

		if (getApType(object) === 'Group' && CHAT_ROOM_URI.test(getApId(object))) {
			const roomUri = getApId(object);
			const room = await this.chatRoomByUri(roomUri);
			if (room == null) {
				if (await this.chatRosterService.isRoomGone(roomUri)) return 'skip: room was deleted';
				return await this.storePendingRoomActivity(actor, activity) ? 'skip: room not found, activity deferred' : 'skip: room not found';
			}
			if (room.ownerId !== actor.id) return 'skip: only the room owner can update it';

			await this.applyRemoteRoomState(room, object);
			return 'ok: chat room updated';
		}

		if (isActor(object)) {
			await this.apPersonService.updatePerson(actor.uri, resolver, object);
			return 'ok: Person updated';
		} else if (getApType(object) === 'Question') {
			const question = object as IPost;
			// The note editor replaces omitted fields. Partial tally-only Questions must retain
			// the existing poll path, which also validates missing attribution against its owner.
			const hasContent = typeof question.content === 'string' || question.content === null ||
				typeof question._misskey_content === 'string' ||
				(question.source?.mediaType === 'text/x.misskeymarkdown' && typeof question.source.content === 'string');
			if (question.attributedTo != null && question.attachment !== undefined && hasContent &&
				(question.to !== undefined || question.cc !== undefined)) {
				const normalizedQuestion = { ...question, attributedTo: getOneApId(question.attributedTo) };
				const result = await this.updateNote(resolver, actor, normalizedQuestion, false, activity);
				if (result !== 'ok') return result;
			}
			await this.apQuestionService.updateQuestion(object, actor, resolver).catch(err => console.error(err));
			return 'ok: Question updated';
		} else if (getApType(object) === 'Note') {
			await this.updateNote(resolver, actor, object, false, activity);
			return 'ok: Note updated';
		} else {
			return `skip: Unknown type: ${getApType(object)}`;
		}
	}

	@bindThis
	private async updateNote(resolver: Resolver, actor: MiRemoteUser, note: IObject, silent = false, activity?: IUpdate): Promise<string> {
		const uri = getApId(note);

		if (typeof note === 'object') {
			if (actor.uri !== note.attributedTo) {
				return 'skip: actor.uri !== note.attributedTo';
			}

			if (typeof note.id === 'string') {
				if (this.utilityService.extractDbHost(actor.uri) !== this.utilityService.extractDbHost(note.id)) {
					return 'skip: host in actor.uri !== note.id';
				}
			}
		}

		const unlock = await acquireApObjectLock(this.redisClient, uri);

		try {
			const target = await this.notesRepository.findOneBy({ uri: uri });
			if (!target) return `skip: target note not located: ${uri}`;
			await this.apNoteService.updateNote(note, target, resolver, silent);
			return 'ok';
		} catch (err) {
			if (err instanceof StatusError && err.isClientError) {
				return `skip ${err.statusCode}`;
			} else {
				throw err;
			}
		} finally {
			unlock();
		}
	}

	@bindThis
	private async move(actor: MiRemoteUser, activity: IMove, resolver?: Resolver): Promise<string> {
		// fetch the new and old accounts
		const targetUri = getApHrefNullable(activity.target);
		if (!targetUri) return 'skip: invalid activity target';

		return await this.apPersonService.updatePerson(actor.uri, resolver) ?? 'skip: nothing to do';
	}

	@bindThis
	private isOnActorHost(uri: string, actor: MiRemoteUser): boolean {
		try {
			return this.utilityService.punyHost(uri) === this.utilityService.punyHost(actor.uri);
		} catch {
			return false;
		}
	}

	/**
	 * Delivery retries can reorder a room's updates. An owner that does not state the time is applied in arrival order.
	 */
	private chatRoomUpdatedAt(room: IObject): Date | undefined {
		return this.parseRemoteDate(room.updated) ?? undefined;
	}

	/**
	 * JavaScript accepts years PostgreSQL refuses, and that refusal would only use up the inbox queue's retries.
	 * Dates outside the years 0 to 9999 count as not stated.
	 */
	private parseRemoteDate(value: unknown): Date | null {
		return parseRemoteChatDate(value);
	}

	private applyRemoteRoomState(room: MiChatRoom, object: IObject): Promise<MiChatRoom> {
		return this.apChatRoomStateService.apply(room, object);
	}

	private isChatMessageUri(uri: string): boolean {
		return uri.includes('/chat/messages/');
	}

	private chatRoomUriFromActivity(activity: IAdd | IUpdate | IDelete | IUndo): string | null {
		try {
			const type = getApType(activity);
			const value = type === 'Add' ? activity.target : type === 'Undo' ? (activity.object as IActivity).object : activity.object;
			return this.chatRoomUriFromValue(value);
		} catch {
			return null;
		}
	}

	private async hasDeferredRoomChatDelete(actor: MiRemoteUser, uri: string, roomId: string): Promise<boolean> {
		return await this.redisClient.get(`chat_delete_upon_arrival:${uri}:${encodeURIComponent(actor.uri)}:room:${roomId}`) === actor.uri;
	}

	private async storeDeferredChatDelete(actor: MiRemoteUser, uri: string, roomId?: string): Promise<boolean> {
		// A target longer than a message id allows could never name a stored message.
		if (!isChatMessageIdLength(uri)) return false;
		// Relays share one bounded budget across rooms, separate from the author's own deletes.
		const kind = roomId == null ? 'direct' : 'relay';
		const indexKey = `chat_delete_upon_arrival_index:${actor.id}:${kind}`;
		const hostIndexKey = `chat_delete_upon_arrival_host_index:${actor.host}:${kind}`;
		const member = roomId == null ? uri : `${uri}:room:${roomId}`;
		const count = await this.redisClient.scard(indexKey);
		if (count >= MAX_DEFERRED_CHAT_DELETES_PER_ACTOR) return false;
		if (await this.redisClient.scard(hostIndexKey) >= MAX_DEFERRED_CHAT_DELETES_PER_HOST) return false;
		await this.redisClient.sadd(indexKey, member);
		await this.redisClient.sadd(hostIndexKey, member);
		// NX keeps this a fixed window: extended on every call, the set of an actor that stays active never empties until it reaches the cap.
		await this.redisClient.expire(indexKey, DEFERRED_CHAT_DELETE_TTL, 'NX');
		await this.redisClient.expire(hostIndexKey, DEFERRED_CHAT_DELETE_TTL, 'NX');
		await this.redisClient.setex(`chat_delete_upon_arrival:${uri}:${encodeURIComponent(actor.uri)}${roomId == null ? '' : `:room:${roomId}`}`, DEFERRED_CHAT_DELETE_TTL, actor.uri);
		return true;
	}

	private async storePendingRoomActivity(actor: MiRemoteUser, activity: IAdd | IUpdate | IDelete | IUndo): Promise<boolean> {
		const roomUri = this.chatRoomUriFromActivity(activity);
		if (roomUri == null) return false;

		// Only the owner sends these, and the room lives on the owner's server.
		// Without this another server could fill the room's slots before the owner's activities arrive.
		if (!this.isOnActorHost(roomUri, actor)) return false;
		if (!isChatMessageIdLength(roomUri)) return false;

		const entry = JSON.stringify({ actorId: actor.id, activity, attempts: 0 });
		if (entry.length > MAX_PENDING_ROOM_ACTIVITY_LENGTH) return false;

		const indexKey = `chat_pending_room_activities_index:${actor.id}`;
		if (await this.redisClient.scard(indexKey) >= MAX_PENDING_ROOMS_PER_ACTOR) return false;

		const key = this.pendingRoomActivitiesKey(roomUri);
		const count = await this.redisClient.llen(key);
		if (count >= MAX_PENDING_ROOM_ACTIVITIES) return false;

		// Counted last so that a refusal above does not hold a slot. The count falls when the room's activities are applied.
		const hostKey = this.pendingRoomActivitiesHostKey(roomUri);
		if (hostKey != null) {
			const hostCount = await this.redisClient.incr(hostKey);
			await this.redisClient.expire(hostKey, PENDING_ROOM_ACTIVITY_TTL, 'NX');
			if (hostCount > MAX_PENDING_ROOM_ACTIVITIES_PER_HOST) {
				await this.redisClient.decr(hostKey);
				return false;
			}
		}
		await this.redisClient.sadd(indexKey, roomUri);
		// NX keeps this a fixed window: extended on every call, the set of an actor that stays active never empties until it reaches the cap.
		await this.redisClient.expire(indexKey, PENDING_ROOM_ACTIVITY_TTL, 'NX');
		await this.redisClient.multi()
			.rpush(key, entry)
			.expire(key, PENDING_ROOM_ACTIVITY_TTL)
			.exec();
		return true;
	}

	/** The room lives on the host of the actor that stores its activities, so the room URI names the host. */
	private pendingRoomActivitiesHostKey(roomUri: string): string | null {
		try {
			return `chat_pending_room_activities_host:${this.utilityService.punyHost(roomUri)}`;
		} catch {
			return null;
		}
	}

	private async releasePendingRoomActivities(roomUri: string, count: number): Promise<void> {
		const hostKey = this.pendingRoomActivitiesHostKey(roomUri);
		if (hostKey == null || count <= 0) return;
		if (await this.redisClient.decrby(hostKey, count) <= 0) await this.redisClient.del(hostKey);
	}

	private pendingRoomActivitiesKey(roomUri: string): string {
		return `chat_pending_room_activity_events:${roomUri}`;
	}

	private async applyPendingRoomActivities(roomUri: string): Promise<boolean> {
		const key = this.pendingRoomActivitiesKey(roomUri);
		// Drain atomically so an append between reading and deleting cannot be lost.
		const results = await this.redisClient.multi().lrange(key, 0, -1).del(key).exec();
		if (results == null) return false;
		if (results[0][0] != null) throw results[0][0];
		const entries = results[0][1] as string[];
		if (entries.length === 0) return false;
		await this.releasePendingRoomActivities(roomUri, entries.length);

		const pending: { actorId: string; activity: IAdd | IUpdate | IDelete | IUndo; attempts: number; }[] = [];
		for (const entry of entries) {
			try {
				const parsed = JSON.parse(entry) as { actorId?: unknown; activity?: unknown; attempts?: unknown };
				if (typeof parsed.actorId !== 'string' || parsed.activity == null || typeof parsed.activity !== 'object') continue;
				pending.push({ actorId: parsed.actorId, activity: parsed.activity as IAdd | IUpdate | IDelete | IUndo, attempts: typeof parsed.attempts === 'number' ? parsed.attempts : 0 });
			} catch {
				// Ignore malformed deferred activities.
			}
		}

		// A Delete wins over any older Add/Update that arrived while the room was unknown.
		pending.sort((a, b) => Number(getApType(a.activity) === 'Delete') - Number(getApType(b.activity) === 'Delete'));

		let deleted = false;
		const failed: typeof pending = [];
		for (const entry of pending) {
			const actor = await this.usersRepository.findOneBy({ id: entry.actorId });
			if (actor == null || actor.host == null || actor.uri == null) continue;
			const remoteActor = actor as MiRemoteUser;
			try {
				switch (getApType(entry.activity)) {
					case 'Add':
						await this.add(remoteActor, entry.activity as IAdd);
						break;
					case 'Update':
						await this.update(remoteActor, entry.activity as IUpdate);
						break;
					case 'Undo':
						await this.undo(remoteActor, entry.activity as IUndo);
						break;
					case 'Delete':
						deleted = await this.delete(remoteActor, entry.activity as IDelete) === 'ok: chat room deleted';
						break;
				}
			} catch (err) {
				this.logger.warn(`Failed to apply deferred chat room activity: ${err}`);
				if (entry.attempts + 1 < MAX_PENDING_ROOM_ACTIVITY_ATTEMPTS) failed.push({ ...entry, attempts: entry.attempts + 1 });
			}
			if (deleted) break;
		}

		// Retrying the Invite replays these. The attempt limit stops one bad activity from losing the invitation.
		if (!deleted && failed.length > 0) {
			const hostKey = this.pendingRoomActivitiesHostKey(roomUri);
			if (hostKey != null) {
				await this.redisClient.incrby(hostKey, failed.length);
				// The key may have been deleted when the count reached zero above, so it needs its expiry again.
				await this.redisClient.expire(hostKey, PENDING_ROOM_ACTIVITY_TTL, 'NX');
			}
			await this.redisClient.multi()
				.rpush(key, ...failed.map(entry => JSON.stringify(entry)))
				.expire(key, PENDING_ROOM_ACTIVITY_TTL)
				.exec();
			throw new Error('failed to apply deferred chat room activities');
		}

		return deleted;
	}

	@bindThis
	private async invite(actor: MiRemoteUser, activity: IInvite, resolver?: Resolver): Promise<string> {
		// Parse the room object
		const roomObject = activity.object;
		if (typeof roomObject === 'string') return 'skip: object must be a full object, not a URI';

		const roomUri = getApId(roomObject);
		if (!roomUri) return 'skip: invalid room object';

		// format: https://example.com/chat/rooms/{number}
		if (!CHAT_ROOM_URI.test(roomUri)) return 'skip: invalid room URI format';

		// Only the room owner sends Invite, and the room lives on the owner's server
		if (!this.isOnActorHost(roomUri, actor)) return 'skip: room is not on the inviter\'s server';
		if (await this.chatRosterService.isRoomDeletedByOwner(roomUri)) return 'skip: room was deleted';

		// Get the target user (invitee)
		const targetUri = getApHrefNullable(activity.target);
		if (!targetUri) return 'skip: invalid activity target';

		const invitee = await this.apDbResolverService.getUserFromApId(targetUri);
		if (!invitee) return 'skip: target user not found';
		if (!this.userEntityService.isLocalUser(invitee)) return 'skip: target user is not local';
		// A local inviter is refused the same way in ChatService.createRoomInvitation.
		// 초대 링크로 참여를 요청한 사람이 그룹장을 차단한 것은 막는 이유가 아니다(차단의 방향 구분)
		if (await this.userBlockingService.checkBlocked(invitee.id, actor.id) && !await this.chatInviteLinkService.isAwaitingInvite(invitee.id, roomUri)) return 'skip: the invitee has blocked the inviter';

		// Check if the room already exists locally
		let room = await this.chatRoomByUri(roomUri);
		let created = false;

		// If the room doesn't exist, create a local copy for the remote room
		if (!room) {
			const roomName = truncate(typeof roomObject.name === 'string' ? roomObject.name : 'Remote Chat Room', 256);
			const roomDescription = truncate(typeof roomObject.summary === 'string' ? roomObject.summary : '', 1024);

			// The room must be attributed to the inviter, if attributed at all
			if (roomObject.attributedTo) {
				// Handle both single value and array
				const attributedTo = Array.isArray(roomObject.attributedTo)
					? roomObject.attributedTo[0]
					: roomObject.attributedTo;
				if (getApHrefNullable(attributedTo) !== actor.uri) return 'skip: room is not attributed to the inviter';
			}

			try {
				room = await this.chatRoomsRepository.insertOne({
					id: this.idService.gen(),
					name: roomName,
					description: roomDescription,
					ownerId: actor.id,
					isArchived: roomObject._misskey_chatArchived === true,
					allowRecording: roomObject.allowRecording === true,
					uri: roomUri,
					lastRemoteUpdatedAt: this.chatRoomUpdatedAt(roomObject) ?? null,
				});
				created = true;
			} catch (err) {
				if (!isDuplicateKeyValueError(err)) throw err;
				// Inbox workers run side by side, so another invitation to this new room can get here first. From here on it is a room that exists.
				room = await this.chatRoomByUri(roomUri);
				if (!room) throw err;
			}
		}

		if (room.ownerId !== actor.id) return 'skip: inviter is not the room owner';

		if (!created && room.uri == null) {
			await this.chatRoomsRepository.update(room.id, { uri: roomUri });
			room.uri = roomUri;
		}
		if (!created || Object.hasOwn(roomObject, 'icon') || Object.hasOwn(roomObject, '_misskey_chatIconDecorations')) {
			const mirror = room;
			room = await this.applyRemoteRoomState(mirror, roomObject).catch(err => {
				this.logger.warn(`Failed to refresh chat room ${mirror.id} from an Invite: ${err}`);
				return mirror;
			});
		}

		await this.chatRosterService.forgetRoomClosedHere(roomUri);

		const deletedByPendingActivity = await this.applyPendingRoomActivities(roomUri);
		if (deletedByPendingActivity) return 'ok: pending room deletion applied';

		// Older than a change already applied: its cancellation overtook it, and it would only offer a room the owner will not let this user into.
		const published = this.parseRemoteDate(activity.published);
		const invitation = {
			id: this.idService.gen(),
			roomId: room.id,
			userId: invitee.id,
			invitePublishedAt: published,
		};
		const roomId = room.id;
		const result = await this.db.transaction(async manager => {
			const locked = await manager.findOne(MiChatRoom, { where: { id: roomId }, lock: { mode: 'pessimistic_write' } });
			if (locked == null) return 'skip: room not found';
			if (published != null) {
				const last = await this.chatRosterService.lastRosterAt(roomId, invitee.id, manager);
				if (last != null && published < last) return 'skip: a newer change to this member was applied';
				await this.chatRosterService.advance(roomId, invitee.id, published, manager);
			}
			const existing = await manager.findOneBy(MiChatRoomInvitation, { roomId, userId: invitee.id });
			if (existing != null) {
				if (published != null && (existing.invitePublishedAt == null || existing.invitePublishedAt < published)) {
					await manager.update(MiChatRoomInvitation, { id: existing.id }, { invitePublishedAt: published });
				}
				return 'skip: invitation already exists';
			}
			await manager.insert(MiChatRoomInvitation, invitation);
			return 'ok';
		});
		if (result !== 'ok' && result !== 'skip: invitation already exists') return result;

		// 이 사용자가 보낸 초대 링크 Join의 답이면 요청대로 수락하고 초대 알림을 남기지 않는다
		const awaited = await this.chatInviteLinkService.acceptAwaitedInvite(invitee, room, roomUri);
		if (awaited === 'joined') return 'ok: joined through an invite link';
		if (result !== 'ok') return result;

		// Send local notification
		this.notificationService.createNotification(invitee.id, 'chatRoomInvitationReceived', {
			invitationId: invitation.id,
		}, actor.id);
		this.chatService.notifyRoomListChanged([invitee.id]);

		this.logger.info(`Created chat room invitation for local user ${invitee.id} to remote room ${room.id}`);
		return 'ok';
	}
}
