/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as crypto from 'node:crypto';
import { ChatRoomChannelService } from '@/core/ChatRoomChannelService.js';
import { ChatInviteLinkService } from '@/core/ChatInviteLinkService.js';
import { IncomingMessage } from 'node:http';
import { Inject, Injectable } from '@nestjs/common';
import fastifyAccepts from '@fastify/accepts';
import httpSignature from '@peertube/http-signature';
import { Brackets, In, IsNull, LessThan, Not } from 'typeorm';
import accepts from 'accepts';
import { vary } from 'vary';
import secureJson from 'secure-json-parse';
import { DI } from '@/di-symbols.js';
import type { FollowingsRepository, NotesRepository, EmojisRepository, NoteReactionsRepository, UserProfilesRepository, UserNotePiningsRepository, UsersRepository, FollowRequestsRepository, MiMeta, ChatMessagesRepository, ChatRoomsRepository, ChatRoomMembershipsRepository, ChatRoomInvitationsRepository, MiChatRoom } from '@/models/_.js';
import * as url from '@/misc/prelude/url.js';
import type { Config } from '@/config.js';
import { ApRendererService } from '@/core/activitypub/ApRendererService.js';
import { chatActorUri, chatMessageUri, chatRoomUriForOwner } from '@/core/activitypub/misc/chat-payloads.js';
import { ChatRosterService } from '@/core/ChatRosterService.js';
import { ChatRoomHistoryService } from '@/core/ChatRoomHistoryService.js';
import { isChatHistoryCursor } from '@/core/activitypub/misc/chat-history.js';
import { RateLimiterService } from '@/server/api/RateLimiterService.js';
import { QueueService } from '@/core/QueueService.js';
import type { MiLocalUser, MiRemoteUser, MiUser } from '@/models/User.js';
import { UserKeypairService } from '@/core/UserKeypairService.js';
import type { MiFollowing } from '@/models/Following.js';
import { countIf } from '@/misc/prelude/array.js';
import type { MiNote } from '@/models/Note.js';
import { QueryService } from '@/core/QueryService.js';
import { UtilityService } from '@/core/UtilityService.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { bindThis } from '@/decorators.js';
import type { IActivity, IObject } from '@/core/activitypub/type.js';
import { isQuote, isRenote } from '@/misc/is-renote.js';
import * as Acct from '@/misc/acct.js';
import { FanoutTimelineEndpointService } from '@/core/FanoutTimelineEndpointService.js';
import { ActivityPubAccessControlService } from '@/core/ActivityPubAccessControlService.js';
import { ApDbResolverService } from '@/core/activitypub/ApDbResolverService.js';
import type { FastifyInstance, FastifyRequest, FastifyReply, FastifyPluginOptions, FastifyBodyParser } from 'fastify';
import type { FindOptionsWhere } from 'typeorm';

const ACTIVITY_JSON = 'application/activity+json; charset=utf-8';
const LD_JSON = 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"; charset=utf-8';

// @peertube/http-signature prefers an X-Date header over Date when it checks
// clock skew, so an attacker can replay an old signed request together with a
// fresh, unsigned X-Date and keep the signature valid. Misskey only ever signs
// Date, so X-Date is never trusted here and the signed Date is validated
// explicitly instead of relying on the parser's freshness check alone.
const SIGNATURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
// 과거 기록 조회는 요청 서버와 그룹마다 이만큼. 큰 기록도 이 속도로 끝까지 받는다.
const CHAT_ROOM_HISTORY_LIMIT = { duration: 60 * 1000, max: 120 };

function isSignedDateFresh(request: FastifyRequest): boolean {
	if (request.headers['x-date'] != null) return false;

	const date = request.headers.date;
	if (typeof date !== 'string') return false;

	const signedAt = Date.parse(date);
	if (Number.isNaN(signedAt)) return false;

	return Math.abs(Date.now() - signedAt) <= SIGNATURE_CLOCK_SKEW_MS;
}

function hasSignedDate(signature: httpSignature.IParsedSignature): boolean {
	return signature.params.headers.includes('date')
		&& !signature.params.headers.includes('x-date');
}

@Injectable()
export class ActivityPubServerService {
	constructor(
		@Inject(DI.config)
		private config: Config,

		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.userProfilesRepository)
		private userProfilesRepository: UserProfilesRepository,

		@Inject(DI.notesRepository)
		private notesRepository: NotesRepository,

		@Inject(DI.noteReactionsRepository)
		private noteReactionsRepository: NoteReactionsRepository,

		@Inject(DI.emojisRepository)
		private emojisRepository: EmojisRepository,

		@Inject(DI.userNotePiningsRepository)
		private userNotePiningsRepository: UserNotePiningsRepository,

		@Inject(DI.followingsRepository)
		private followingsRepository: FollowingsRepository,

		@Inject(DI.followRequestsRepository)
		private followRequestsRepository: FollowRequestsRepository,

		@Inject(DI.chatMessagesRepository)
		private chatMessagesRepository: ChatMessagesRepository,

		@Inject(DI.chatRoomsRepository)
		private chatRoomsRepository: ChatRoomsRepository,

		@Inject(DI.chatRoomMembershipsRepository)
		private chatRoomMembershipsRepository: ChatRoomMembershipsRepository,

		@Inject(DI.chatRoomInvitationsRepository)
		private chatRoomInvitationsRepository: ChatRoomInvitationsRepository,

		private utilityService: UtilityService,
		private userEntityService: UserEntityService,
		private apRendererService: ApRendererService,
		private queueService: QueueService,
		private userKeypairService: UserKeypairService,
		private queryService: QueryService,
		private fanoutTimelineEndpointService: FanoutTimelineEndpointService,
		private activityPubAccessControlService: ActivityPubAccessControlService,
		private apDbResolverService: ApDbResolverService,
		private chatRosterService: ChatRosterService,
		private chatRoomChannelService: ChatRoomChannelService,
		private chatInviteLinkService: ChatInviteLinkService,
		private chatRoomHistoryService: ChatRoomHistoryService,
		private rateLimiterService: RateLimiterService,
	) {
		//this.createServer = this.createServer.bind(this);
	}

	/**
	 * The time is taken first. A change while the list is being read then has a later time than the list,
	 * so a server comparing the two keeps that change rather than taking the list for newer than it is.
	 */
	private async chatRoomRoster(room: MiChatRoom): Promise<Pick<IObject, '_misskey_chatRoomMembers' | '_misskey_chatRoomRosterAt'>> {
		const rosterAt = new Date().toISOString();
		const memberships = await this.chatRoomMembershipsRepository.findBy({ roomId: room.id });
		const members = await this.usersRepository.findBy({ id: In([room.ownerId, ...memberships.map(membership => membership.userId)]) });
		return {
			_misskey_chatRoomMembers: members.map(member => chatActorUri(member, this.config.url)),
			_misskey_chatRoomRosterAt: rosterAt,
		};
	}

	@bindThis
	private setResponseType(request: FastifyRequest, reply: FastifyReply): void {
		const accept = request.accepts().type([ACTIVITY_JSON, LD_JSON]);
		if (accept === LD_JSON) {
			reply.type(LD_JSON);
		} else {
			reply.type(ACTIVITY_JSON);
		}
	}

	/**
	 * Pack Create<Note> or Announce Activity
	 * @param note Note
	 */
	@bindThis
	private async packActivity(note: MiNote): Promise<any> {
		if (isRenote(note) && !isQuote(note)) {
			const renote = await this.notesRepository.findOneByOrFail({ id: note.renoteId });
			return this.apRendererService.renderAnnounce(renote.uri ? renote.uri : `${this.config.url}/notes/${renote.id}`, note);
		}

		return this.apRendererService.renderCreate(await this.apRendererService.renderNote(note, false), note);
	}

	@bindThis
	private async inbox(request: FastifyRequest, reply: FastifyReply) {
		if (this.meta.federation === 'none') {
			reply.code(403);
			return;
		}

		let signature;

		try {
			signature = httpSignature.parseRequest(request.raw, { 'headers': ['(request-target)', 'host', 'date'], authorizationHeaderName: 'signature' });
		} catch (_) {
			reply.code(401);
			return;
		}

		if (!hasSignedDate(signature) || !isSignedDateFresh(request)) {
			// The signature must cover a fresh Date header; X-Date is never signed by Misskey.
			reply.code(401);
			return;
		}

		if (signature.params.headers.indexOf('host') === -1
			|| request.headers.host !== this.config.host) {
			// Host not specified or not match.
			reply.code(401);
			return;
		}

		// 署名鍵のホスト（keyId）でブロック/隔離を判定する。
		// User-Agent やリクエストヘッダーは攻撃者が制御できるため使わない。
		const signerHost = this.activityPubAccessControlService.extractHostFromKeyId(signature.keyId);
		if (signerHost == null) {
			reply.code(401);
			return;
		}

		// ブロック・隔離のみ拒否する（サイレンスは inbox の配送を止めない）。
		const accessControl = await this.activityPubAccessControlService.checkHostAccess(signerHost, true);
		if (accessControl) {
			reply.code(403);
			reply.header('Content-Type', 'text/plain; charset=utf-8');
			reply.send(`Access denied: ${accessControl.reason}`);
			return;
		}

		if (signature.params.headers.indexOf('digest') === -1) {
			// Digest not found.
			reply.code(401);
			return;
		} else {
			const digest = request.headers.digest;

			if (typeof digest !== 'string') {
				// Huh?
				reply.code(401);
				return;
			}

			const re = /^([a-zA-Z0-9\-]+)=(.+)$/;
			const match = digest.match(re);

			if (match == null) {
				// Invalid digest
				reply.code(401);
				return;
			}

			const algo = match[1].toUpperCase();
			const digestValue = match[2];

			if (algo !== 'SHA-256') {
				// Unsupported digest algorithm
				reply.code(401);
				return;
			}

			if (request.rawBody == null) {
				// Bad request
				reply.code(400);
				return;
			}

			const hash = crypto.createHash('sha256').update(request.rawBody).digest('base64');

			if (hash !== digestValue) {
				// Invalid digest
				reply.code(401);
				return;
			}
		}

		const body = request.body;

		// Reject structurally invalid activities (e.g. missing actor) here instead
		// of letting them fail deep inside the inbox processor. An actor-less
		// activity can never be authenticated, so there is no point enqueueing it.
		if (typeof body !== 'object' || body == null || !('actor' in body) || body.actor == null) {
			reply.code(400);
			return;
		}

		this.queueService.inbox(body as IActivity, signature);

		reply.code(202);
	}

	/**
	 * Returns the actor that signed this request with an HTTP Signature, or null.
	 * Used for participant-only GET endpoints that cannot rely on a local session.
	 * Only keys that are already known to this instance are accepted, so an
	 * anonymous request cannot make this instance fetch arbitrary key URLs.
	 */
	@bindThis
	private async getSignedRequestActor(request: FastifyRequest): Promise<MiUser | null> {
		let signature;
		try {
			signature = httpSignature.parseRequest(request.raw, { 'headers': ['(request-target)', 'host', 'date'], authorizationHeaderName: 'signature' });
		} catch (_) {
			return null;
		}

		if (!hasSignedDate(signature) || !isSignedDateFresh(request)) {
			return null;
		}

		if (signature.params.headers.indexOf('host') === -1
			|| request.headers.host !== this.config.host) {
			return null;
		}

		const authUser = await this.apDbResolverService.getAuthUserFromKeyId(signature.keyId);
		if (authUser == null) {
			return null;
		}

		try {
			if (!httpSignature.verifySignature(signature, authUser.key.keyPem)) {
				return null;
			}
		} catch (_) {
			return null;
		}

		// Membership survives a suspension, so a suspended account has to be turned away here.
		return authUser.user.isSuspended ? null : authUser.user;
	}

	@bindThis
	private async applyAccessControl(request: FastifyRequest, reply: FastifyReply, allowLimitedHosts = false, resolvedHost?: string | null): Promise<boolean> {
		// `resolvedHost === undefined` means "resolve the host from the request".
		// `null` means "the request could not be attributed to a host".
		const accessControl = resolvedHost === undefined
			? await this.activityPubAccessControlService.checkAccess(request, allowLimitedHosts)
			: await this.activityPubAccessControlService.checkHostAccess(resolvedHost, allowLimitedHosts);
		if (accessControl) {
			reply.code(403);
			reply.header('Content-Type', 'text/plain; charset=utf-8');
			reply.send(`Access denied: ${accessControl.reason}`);
			return true;
		}
		return false;
	}

	@bindThis
	private async followers(
		request: FastifyRequest<{ Params: { user: string; }; Querystring: { cursor?: string; page?: string; }; }>,
		reply: FastifyReply,
	) {
		if (this.meta.federation === 'none') {
			reply.code(403);
			return;
		}

		if (await this.applyAccessControl(request, reply)) {
			return;
		}

		const userId = request.params.user;

		const cursor = request.query.cursor;
		if (cursor != null && typeof cursor !== 'string') {
			reply.code(400);
			return;
		}

		const page = request.query.page === 'true';

		const user = await this.usersRepository.findOneBy({
			id: userId,
			host: IsNull(),
		});

		if (user == null) {
			reply.code(404);
			return;
		}

		//#region Check ff visibility
		const profile = await this.userProfilesRepository.findOneByOrFail({ userId: user.id });

		if (profile.followersVisibility === 'private') {
			reply.code(403);
			reply.header('Cache-Control', 'public, max-age=30');
			return;
		} else if (profile.followersVisibility === 'followers') {
			reply.code(403);
			reply.header('Cache-Control', 'public, max-age=30');
			return;
		}
		//#endregion

		const limit = 10;
		const partOf = `${this.config.url}/users/${userId}/followers`;

		if (page) {
			const query = {
				followeeId: user.id,
			} as FindOptionsWhere<MiFollowing>;

			// カーソルが指定されている場合
			if (cursor) {
				query.id = LessThan(cursor);
			}

			// Get followers
			const followings = await this.followingsRepository.find({
				where: query,
				take: limit + 1,
				order: { id: -1 },
			});

			// 「次のページ」があるかどうか
			const inStock = followings.length === limit + 1;
			if (inStock) followings.pop();

			const renderedFollowers = await Promise.all(followings.map(following => this.apRendererService.renderFollowUser(following.followerId)));
			const rendered = this.apRendererService.renderOrderedCollectionPage(
				`${partOf}?${url.query({
					page: 'true',
					cursor,
				})}`,
				user.followersCount, renderedFollowers, partOf,
				undefined,
				inStock ? `${partOf}?${url.query({
					page: 'true',
					cursor: followings.at(-1)!.id,
				})}` : undefined,
			);

			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(rendered));
		} else {
			// index page
			const rendered = this.apRendererService.renderOrderedCollection(
				partOf,
				user.followersCount,
				`${partOf}?page=true`,
			);
			reply.header('Cache-Control', 'public, max-age=180');
			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(rendered));
		}
	}

	@bindThis
	private async following(
		request: FastifyRequest<{ Params: { user: string; }; Querystring: { cursor?: string; page?: string; }; }>,
		reply: FastifyReply,
	) {
		if (this.meta.federation === 'none') {
			reply.code(403);
			return;
		}

		if (await this.applyAccessControl(request, reply)) {
			return;
		}

		const userId = request.params.user;

		const cursor = request.query.cursor;
		if (cursor != null && typeof cursor !== 'string') {
			reply.code(400);
			return;
		}

		const page = request.query.page === 'true';

		const user = await this.usersRepository.findOneBy({
			id: userId,
			host: IsNull(),
		});

		if (user == null) {
			reply.code(404);
			return;
		}

		//#region Check ff visibility
		const profile = await this.userProfilesRepository.findOneByOrFail({ userId: user.id });

		if (profile.followingVisibility === 'private') {
			reply.code(403);
			reply.header('Cache-Control', 'public, max-age=30');
			return;
		} else if (profile.followingVisibility === 'followers') {
			reply.code(403);
			reply.header('Cache-Control', 'public, max-age=30');
			return;
		}
		//#endregion

		const limit = 10;
		const partOf = `${this.config.url}/users/${userId}/following`;

		if (page) {
			const query = {
				followerId: user.id,
			} as FindOptionsWhere<MiFollowing>;

			// カーソルが指定されている場合
			if (cursor) {
				query.id = LessThan(cursor);
			}

			// Get followings
			const followings = await this.followingsRepository.find({
				where: query,
				take: limit + 1,
				order: { id: -1 },
			});

			// 「次のページ」があるかどうか
			const inStock = followings.length === limit + 1;
			if (inStock) followings.pop();

			const renderedFollowees = await Promise.all(followings.map(following => this.apRendererService.renderFollowUser(following.followeeId)));
			const rendered = this.apRendererService.renderOrderedCollectionPage(
				`${partOf}?${url.query({
					page: 'true',
					cursor,
				})}`,
				user.followingCount, renderedFollowees, partOf,
				undefined,
				inStock ? `${partOf}?${url.query({
					page: 'true',
					cursor: followings.at(-1)!.id,
				})}` : undefined,
			);

			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(rendered));
		} else {
			// index page
			const rendered = this.apRendererService.renderOrderedCollection(
				partOf,
				user.followingCount,
				`${partOf}?page=true`,
			);
			reply.header('Cache-Control', 'public, max-age=180');
			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(rendered));
		}
	}

	@bindThis
	private async featured(request: FastifyRequest<{ Params: { user: string; }; }>, reply: FastifyReply) {
		if (this.meta.federation === 'none') {
			reply.code(403);
			return;
		}

		if (await this.applyAccessControl(request, reply)) {
			return;
		}

		const userId = request.params.user;

		const user = await this.usersRepository.findOneBy({
			id: userId,
			host: IsNull(),
		});

		if (user == null) {
			reply.code(404);
			return;
		}

		const pinings = await this.userNotePiningsRepository.find({
			where: { userId: user.id },
			order: { id: 'DESC' },
		});

		const pinnedNotes = (await Promise.all(pinings.map(pining =>
			this.notesRepository.findOneByOrFail({ id: pining.noteId }))))
			.filter(note => !note.localOnly && ['public', 'home'].includes(note.visibility))
			// 配信対象が制限されたノートは公開コレクションに含めない。
			// コレクションは Cache-Control: public でキャッシュされるため、リクエスト元ごとに
			// 出し分けず、常に除外する（署名済みの直接取得でのみアクセス可能）。
			.filter(note => note.deliveryTargets == null);

		const renderedNotes = await Promise.all(pinnedNotes.map(note => this.apRendererService.renderNote(note)));

		const rendered = this.apRendererService.renderOrderedCollection(
			`${this.config.url}/users/${userId}/collections/featured`,
			renderedNotes.length,
			undefined,
			undefined,
			renderedNotes,
		);

		reply.header('Cache-Control', 'public, max-age=180');
		this.setResponseType(request, reply);
		return (this.apRendererService.addContext(rendered));
	}

	@bindThis
	private async outbox(
		request: FastifyRequest<{
			Params: { user: string; };
			Querystring: { since_id?: string; until_id?: string; page?: string; };
		}>,
		reply: FastifyReply,
	) {
		if (this.meta.federation === 'none') {
			reply.code(403);
			return;
		}

		if (await this.applyAccessControl(request, reply)) {
			return;
		}

		const userId = request.params.user;

		const sinceId = request.query.since_id;
		if (sinceId != null && typeof sinceId !== 'string') {
			reply.code(400);
			return;
		}

		const untilId = request.query.until_id;
		if (untilId != null && typeof untilId !== 'string') {
			reply.code(400);
			return;
		}

		const page = request.query.page === 'true';

		if (countIf(x => x != null, [sinceId, untilId]) > 1) {
			reply.code(400);
			return;
		}

		const user = await this.usersRepository.findOneBy({
			id: userId,
			host: IsNull(),
		});

		if (user == null) {
			reply.code(404);
			return;
		}

		const limit = 20;
		const partOf = `${this.config.url}/users/${userId}/outbox`;

		if (page) {
			const notes = this.meta.enableFanoutTimeline ? await this.fanoutTimelineEndpointService.getMiNotes({
				sinceId: sinceId ?? null,
				untilId: untilId ?? null,
				limit: limit,
				allowPartial: false, // Possibly true? IDK it's OK for ordered collection.
				me: null,
				redisTimelines: [
					`userTimeline:${user.id}`,
					`userTimelineWithReplies:${user.id}`,
				],
				useDbFallback: true,
				ignoreAuthorFromMute: true,
				excludePureRenotes: false,
				withCats: true,
				noteFilter: (note) => {
					if (note.visibility !== 'home' && note.visibility !== 'public') return false;
					if (note.localOnly) return false;
					if (note.deliveryTargets != null) return false;
					return true;
				},
				dbFallback: async (untilId, sinceId, limit) => {
					return await this.getUserNotesFromDb({
						untilId,
						sinceId,
						limit,
						userId: user.id,
					});
				},
			}) : await this.getUserNotesFromDb({
				untilId: untilId ?? null,
				sinceId: sinceId ?? null,
				limit,
				userId: user.id,
			});

			if (sinceId) notes.reverse();

			const activities = await Promise.all(notes.map(note => this.packActivity(note)));
			const rendered = this.apRendererService.renderOrderedCollectionPage(
				`${partOf}?${url.query({
					page: 'true',
					since_id: sinceId,
					until_id: untilId,
				})}`,
				user.notesCount, activities, partOf,
				notes.length ? `${partOf}?${url.query({
					page: 'true',
					since_id: notes[0].id,
				})}` : undefined,
				notes.length ? `${partOf}?${url.query({
					page: 'true',
					until_id: notes.at(-1)!.id,
				})}` : undefined,
			);

			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(rendered));
		} else {
			// index page
			const rendered = this.apRendererService.renderOrderedCollection(
				partOf,
				user.notesCount,
				`${partOf}?page=true`,
				`${partOf}?page=true&since_id=000000000000000000000000`,
			);
			reply.header('Cache-Control', 'public, max-age=180');
			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(rendered));
		}
	}

	@bindThis
	private async getUserNotesFromDb(ps: {
		untilId: string | null,
		sinceId: string | null,
		limit: number,
		userId: MiUser['id'],
	}) {
		return await this.queryService.makePaginationQuery(this.notesRepository.createQueryBuilder('note'), ps.sinceId, ps.untilId)
			.andWhere('note.userId = :userId', { userId: ps.userId })
			.andWhere(new Brackets(qb => {
				qb
					.where('note.visibility = \'public\'')
					.orWhere('note.visibility = \'home\'');
			}))
			.andWhere('note.localOnly = FALSE')
			// 配信対象が制限されたノートは公開 outbox に含めない。
			.andWhere('note.deliveryTargets IS NULL')
			.limit(ps.limit)
			.getMany();
	}

	@bindThis
	private async userInfo(request: FastifyRequest, reply: FastifyReply, user: MiUser | null) {
		if (this.meta.federation === 'none') {
			reply.code(403);
			return;
		}

		if (await this.applyAccessControl(request, reply, true)) {
			return;
		}

		if (user == null) {
			reply.code(404);
			return;
		}

		// リモートだったらリダイレクト
		if (user.host != null) {
			if (user.uri == null || this.utilityService.isSelfHost(user.host)) {
				reply.code(500);
				return;
			}
			reply.redirect(user.uri, 301);
			return;
		}

		reply.header('Cache-Control', 'public, max-age=180');
		this.setResponseType(request, reply);
		return (this.apRendererService.addContext(await this.apRendererService.renderPerson(user as MiLocalUser)));
	}

	@bindThis
	public createServer(fastify: FastifyInstance, options: FastifyPluginOptions, done: (err?: Error) => void) {
		fastify.addConstraintStrategy({
			name: 'apOrHtml',
			storage() {
				const store = {} as any;
				return {
					get(key: string) {
						return store[key] ?? null;
					},
					set(key: string, value: any) {
						store[key] = value;
					},
				};
			},
			deriveConstraint(request: IncomingMessage) {
				const accepted = accepts(request).type(['html', ACTIVITY_JSON, LD_JSON]);
				if (accepted === false) return null;
				return accepted !== 'html' ? 'ap' : 'html';
			},
		});

		const almostDefaultJsonParser: FastifyBodyParser<Buffer> = function (request, rawBody, done) {
			if (rawBody.length === 0) {
				const err = new Error('Body cannot be empty!') as any;
				err.statusCode = 400;
				return done(err);
			}

			try {
				const json = secureJson.parse(rawBody.toString('utf8'), null, {
					protoAction: 'ignore',
					constructorAction: 'ignore',
				});
				done(null, json);
			} catch (err: any) {
				err.statusCode = 400;
				return done(err);
			}
		};

		fastify.register(fastifyAccepts);

		// raw-body shares `request.raw` with the body parser, so a string parser here would switch that stream
		// to string mode and break raw-body. Keep only the `parseAs: 'buffer'` parsers below. The rest get 415 error.
		fastify.removeAllContentTypeParsers();
		fastify.addContentTypeParser('application/activity+json', { parseAs: 'buffer' }, almostDefaultJsonParser);
		fastify.addContentTypeParser('application/ld+json', { parseAs: 'buffer' }, almostDefaultJsonParser);

		fastify.addHook('onRequest', (request, reply, done) => {
			reply.header('Access-Control-Allow-Headers', 'Accept');
			reply.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
			reply.header('Access-Control-Allow-Origin', '*');
			reply.header('Access-Control-Expose-Headers', 'Vary');
			done();
		});

		//#region Routing
		// inbox (limit: 64kb)
		fastify.post('/inbox', { config: { rawBody: true }, bodyLimit: 1024 * 64 }, async (request, reply) => await this.inbox(request, reply));
		fastify.post('/users/:user/inbox', { config: { rawBody: true }, bodyLimit: 1024 * 64 }, async (request, reply) => await this.inbox(request, reply));

		// note
		fastify.get<{ Params: { note: string; } }>('/notes/:note', { constraints: { apOrHtml: 'ap' } }, async (request, reply) => {
			vary(reply.raw, 'Accept');

			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			// User-Agent ではなく、検証済み HTTP Signature からリクエスト元ホストを解決する。
			const remoteHost = await this.activityPubAccessControlService.resolveRemoteHostFromRequest(request);

			if (await this.applyAccessControl(request, reply, true, remoteHost)) {
				return;
			}

			const note = await this.notesRepository.findOneBy({
				id: request.params.note,
				visibility: In(['public', 'home']),
				localOnly: false,
			});

			if (note == null) {
				reply.code(404);
				return;
			}

			if (!this.activityPubAccessControlService.checkNoteAccess(note, remoteHost)) {
				reply.code(404);
				return;
			}

			// リモートだったらリダイレクト
			if (note.userHost != null) {
				if (note.uri == null || this.utilityService.isSelfHost(note.userHost)) {
					reply.code(500);
					return;
				}
				reply.redirect(note.uri);
				return;
			}

			// 配信対象が制限されたノートを共有キャッシュに載せない。
			reply.header('Cache-Control', note.deliveryTargets != null ? 'private, no-store' : 'public, max-age=180');
			this.setResponseType(request, reply);
			return this.apRendererService.addContext(await this.apRendererService.renderNote(note, false));
		});

		// note activity
		fastify.get<{ Params: { note: string; } }>('/notes/:note/activity', async (request, reply) => {
			vary(reply.raw, 'Accept');

			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			// User-Agent ではなく、検証済み HTTP Signature からリクエスト元ホストを解決する。
			const remoteHost = await this.activityPubAccessControlService.resolveRemoteHostFromRequest(request);

			if (await this.applyAccessControl(request, reply, true, remoteHost)) {
				return;
			}

			const note = await this.notesRepository.findOneBy({
				id: request.params.note,
				userHost: IsNull(),
				visibility: In(['public', 'home']),
				localOnly: false,
			});

			if (note == null) {
				reply.code(404);
				return;
			}

			if (!this.activityPubAccessControlService.checkNoteAccess(note, remoteHost)) {
				reply.code(404);
				return;
			}

			// 配信対象が制限されたノートを共有キャッシュに載せない。
			reply.header('Cache-Control', note.deliveryTargets != null ? 'private, no-store' : 'public, max-age=180');
			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(await this.packActivity(note)));
		});

		// chat message
		fastify.get<{ Params: { id: string; } }>('/chat/messages/:id', { constraints: { apOrHtml: 'ap' } }, async (request, reply) => {
			vary(reply.raw, 'Accept');
			reply.header('Cache-Control', 'private, no-store');

			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			if (await this.applyAccessControl(request, reply, true)) {
				return;
			}

			// Direct messages must only be returned to a participant.
			// The requester is identified by the actor that signed this GET request.
			const actor = await this.getSignedRequestActor(request);
			if (actor == null) {
				reply.code(404);
				return;
			}

			const message = await this.chatMessagesRepository.findOneBy({
				id: request.params.id,
			});

			if (message == null) {
				reply.code(404);
				return;
			}

			// Get fromUser. A message is out of sight here while its author is suspended, and comes back when that ends.
			const fromUser = message.fromUserId != null ? await this.usersRepository.findOneBy({ id: message.fromUserId }) : null;
			if (fromUser == null || fromUser.host !== null || fromUser.isSuspended) {
				reply.code(404);
				return;
			}

			// Get toUser(s)
			let toUsers: MiUser[] = [];
			let roomId: string | undefined;
			let roomUri: string | undefined;
			if (message.toUserId) {
				// 1:1 chat
				if (actor.id !== message.fromUserId && actor.id !== message.toUserId) {
					reply.code(404);
					return;
				}
				const toUser = await this.usersRepository.findOneBy({ id: message.toUserId });
				if (toUser) toUsers = [toUser];
			} else if (message.toRoomId) {
				const room = await this.chatRoomsRepository.findOne({
					where: { id: message.toRoomId },
					relations: { owner: true },
				});
				if (room == null) {
					reply.code(404);
					return;
				}

				if (room.hasChannels && !await this.chatRoomChannelService.deliverableTo(actor.host, message, room)) {
					reply.code(404);
					return;
				}

				const isOwner = room.ownerId === actor.id;
				const membership = isOwner ? null : await this.chatRoomMembershipsRepository.findOneBy({ roomId: room.id, userId: actor.id });
				if (!isOwner && membership == null) {
					// The owner's server may have heard of this member before this one did. Their retry will get the message once it has too.
					if (room.owner?.host != null) await this.chatRosterService.requestSync(room, actor.id);
					reply.code(404);
					return;
				}

				const owner = room.owner ?? await this.usersRepository.findOneBy({ id: room.ownerId });
				if (owner == null) {
					reply.code(404);
					return;
				}

				const memberships = await this.chatRoomMembershipsRepository.findBy({ roomId: room.id });
				const memberIds = Array.from(new Set([room.ownerId, ...memberships.map(membership => membership.userId)]));
				const members = await this.usersRepository.findBy({ id: In(memberIds) });
				toUsers = members.filter(member => member.id !== fromUser.id);
				roomId = room.id;
				roomUri = chatRoomUriForOwner(room, owner, this.config.url);
			}

			if (toUsers.length === 0) {
				reply.code(404);
				return;
			}

			if (message.deletedAt != null) {
				this.setResponseType(request, reply);
				return this.apRendererService.addContext({ ...this.apRendererService.renderTombstone(chatMessageUri(message, this.config.url)), formerType: 'Note' });
			}

			this.setResponseType(request, reply);
			return this.apRendererService.addContext(await this.apRendererService.renderChatMessage(message, fromUser, toUsers, roomId, roomUri));
		});

		// chat room
		fastify.get<{ Params: { id: string; } }>('/chat/rooms/:id', { constraints: { apOrHtml: 'ap' } }, async (request, reply) => {
			vary(reply.raw, 'Accept');
			reply.header('Cache-Control', 'private, no-store');

			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			if (await this.applyAccessControl(request, reply, true)) {
				return;
			}

			const actor = await this.getSignedRequestActor(request);
			if (actor == null) {
				reply.code(404);
				return;
			}

			const room = await this.chatRoomsRepository.findOne({
				where: { id: request.params.id },
				relations: { owner: true },
			});
			if (room == null) {
				reply.code(404);
				return;
			}

			const isOwner = room.ownerId === actor.id;
			const membership = isOwner ? null : await this.chatRoomMembershipsRepository.findOneBy({ roomId: room.id, userId: actor.id });
			if (!isOwner && membership == null) {
				const invitation = await this.chatRoomInvitationsRepository.findOneBy({ roomId: room.id, userId: actor.id });
				if (invitation == null) {
					reply.code(404);
					return;
				}
			}

			const owner = room.owner ?? await this.usersRepository.findOneBy({ id: room.ownerId });
			if (owner == null) {
				reply.code(404);
				return;
			}

			const snapshot = room.hasChannels && (isOwner || membership != null) ? await this.chatRoomChannelService.snapshot(room.id) : null;
			const group = await this.apRendererService.renderChatRoom(snapshot?.room ?? room, owner);
			// Someone who is only invited learns who is in the room by joining it.
			const roster = owner.host == null && (isOwner || membership != null) ? await this.chatRoomRoster(room) : null;
			const channels = snapshot?.fields;

			this.setResponseType(request, reply);
			return this.apRendererService.addContext({ ...group, ...roster, ...channels });
		});

		// 초대 링크의 서버 간 미리보기. 그룹의 공개 정보만 싣고 멤버·채널·그룹장은 싣지 않는다.
		// 조회만으로는 참여하지 않는다. Join을 보내기 직전의 서버가 새로 읽으므로 캐시하지 않는다
		fastify.get<{ Params: { code: string; } }>('/chat/invite/:code', { constraints: { apOrHtml: 'ap' } }, async (request, reply) => {
			vary(reply.raw, 'Accept');
			reply.header('Cache-Control', 'private, no-store');

			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			if (await this.applyAccessControl(request, reply, true)) {
				return;
			}

			const preview = await this.chatInviteLinkService.renderLocalPreviewDocument(request.params.code);
			if (preview == null) {
				reply.code(404);
				return;
			}

			this.setResponseType(request, reply);
			return this.apRendererService.addContext(preview);
		});

		// 그룹의 과거 기록. 소유 서버만 내주며, 서명한 계정이 지금 멤버인지 페이지마다 확인한다.
		fastify.get<{ Params: { id: string; }; Querystring: { until?: unknown; } }>('/chat/rooms/:id/history', { constraints: { apOrHtml: 'ap' } }, async (request, reply) => {
			vary(reply.raw, 'Accept');
			reply.header('Cache-Control', 'private, no-store');

			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			if (await this.applyAccessControl(request, reply, true)) {
				return;
			}

			const until = request.query.until;
			if (until != null && !isChatHistoryCursor(until)) {
				reply.code(400);
				return;
			}

			const actor = await this.getSignedRequestActor(request);
			if (actor?.host == null) {
				reply.code(404);
				return;
			}

			const room = await this.chatRoomsRepository.findOne({
				where: { id: request.params.id },
				relations: { owner: true },
			});
			// 다른 서버의 그룹은 그 서버가 기록의 권위이다. 사본을 대신 내주지 않는다.
			if (room == null || room.uri != null || room.owner == null || room.owner.host != null) {
				reply.code(404);
				return;
			}

			// 초대만 받은 사람, 나간 사람, 내보낸 사람에게는 주지 않는다
			const isMember = room.ownerId === actor.id || await this.chatRoomMembershipsRepository.existsBy({ roomId: room.id, userId: actor.id });
			if (!isMember) {
				reply.code(404);
				return;
			}

			const limited = await this.rateLimiterService.limit({ key: `chatRoomHistory:${room.id}`, duration: CHAT_ROOM_HISTORY_LIMIT.duration, max: CHAT_ROOM_HISTORY_LIMIT.max }, actor.host);
			if (limited != null) {
				reply.header('Retry-After', Math.max(Math.ceil((limited.info.resetMs - Date.now()) / 1000), 0).toString(10));
				reply.code(429);
				return;
			}

			this.setResponseType(request, reply);
			return this.apRendererService.addContext(await this.chatRoomHistoryService.renderPage(room, actor, until ?? null));
		});

		// outbox
		fastify.get<{
			Params: { user: string; };
			Querystring: { since_id?: string; until_id?: string; page?: string; };
		}>('/users/:user/outbox', async (request, reply) => await this.outbox(request, reply));

		// followers
		fastify.get<{
			Params: { user: string; };
			Querystring: { cursor?: string; page?: string; };
		}>('/users/:user/followers', async (request, reply) => await this.followers(request, reply));

		// following
		fastify.get<{
			Params: { user: string; };
			Querystring: { cursor?: string; page?: string; };
		}>('/users/:user/following', async (request, reply) => await this.following(request, reply));

		// featured
		fastify.get<{ Params: { user: string; }; }>('/users/:user/collections/featured', async (request, reply) => await this.featured(request, reply));

		// publickey
		fastify.get<{ Params: { user: string; } }>('/users/:user/publickey', async (request, reply) => {
			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			if (await this.applyAccessControl(request, reply, true)) {
				return;
			}

			const userId = request.params.user;

			const user = await this.usersRepository.findOneBy({
				id: userId,
				host: IsNull(),
			});

			if (user == null) {
				reply.code(404);
				return;
			}

			const keypair = await this.userKeypairService.getUserKeypair(user.id);

			if (this.userEntityService.isLocalUser(user)) {
				reply.header('Cache-Control', 'public, max-age=180');
				this.setResponseType(request, reply);
				return (this.apRendererService.addContext(this.apRendererService.renderKey(user, keypair)));
			} else {
				reply.code(400);
				return;
			}
		});

		fastify.get<{ Params: { user: string; } }>('/users/:user', { constraints: { apOrHtml: 'ap' } }, async (request, reply) => {
			vary(reply.raw, 'Accept');

			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			const userId = request.params.user;

			const user = await this.usersRepository.findOneBy({
				id: userId,
				isSuspended: false,
			});

			return await this.userInfo(request, reply, user);
		});

		fastify.get<{ Params: { acct: string; } }>('/@:acct', { constraints: { apOrHtml: 'ap' } }, async (request, reply) => {
			vary(reply.raw, 'Accept');

			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			const acct = Acct.parse(request.params.acct);
			// normalize acct host
			if (this.utilityService.isSelfHost(acct.host)) acct.host = null;

			const user = await this.usersRepository.findOneBy({
				usernameLower: acct.username.toLowerCase(),
				host: acct.host ?? IsNull(),
				isSuspended: false,
			});

			return await this.userInfo(request, reply, user);
		});
		//#endregion

		// emoji
		fastify.get<{ Params: { emoji: string; } }>('/emojis/:emoji', async (request, reply) => {
			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			if (await this.applyAccessControl(request, reply, true)) {
				return;
			}

			const emoji = await this.emojisRepository.findOneBy({
				host: IsNull(),
				name: request.params.emoji,
			});

			if (emoji == null || emoji.localOnly) {
				reply.code(404);
				return;
			}

			reply.header('Cache-Control', 'public, max-age=180');
			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(await this.apRendererService.renderEmoji(emoji)));
		});

		// like
		fastify.get<{ Params: { like: string; } }>('/likes/:like', async (request, reply) => {
			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			const remoteHost = await this.activityPubAccessControlService.resolveRemoteHostFromRequest(request);
			if (await this.applyAccessControl(request, reply, true, remoteHost)) {
				return;
			}

			const reaction = await this.noteReactionsRepository.findOneBy({ id: request.params.like });

			if (reaction == null) {
				reply.code(404);
				return;
			}

			const note = await this.notesRepository.findOneBy({ id: reaction.noteId });

			if (note == null) {
				reply.code(404);
				return;
			}

			if (!this.activityPubAccessControlService.checkNoteAccess(note, remoteHost)) {
				reply.code(404);
				return;
			}

			reply.header('Cache-Control', note.deliveryTargets != null ? 'private, no-store' : 'public, max-age=180');
			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(await this.apRendererService.renderLike(reaction, note)));
		});

		// follow
		fastify.get<{ Params: { follower: string; followee: string; } }>('/follows/:follower/:followee', async (request, reply) => {
			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			if (await this.applyAccessControl(request, reply, true)) {
				return;
			}

			// This may be used before the follow is completed, so we do not
			// check if the following exists.

			const [follower, followee] = await Promise.all([
				this.usersRepository.findOneBy({
					id: request.params.follower,
					host: IsNull(),
				}),
				this.usersRepository.findOneBy({
					id: request.params.followee,
					host: Not(IsNull()),
				}),
			]) as [MiLocalUser | MiRemoteUser | null, MiLocalUser | MiRemoteUser | null];

			if (follower == null || followee == null) {
				reply.code(404);
				return;
			}

			reply.header('Cache-Control', 'public, max-age=180');
			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(this.apRendererService.renderFollow(follower, followee)));
		});

		// follow
		fastify.get<{ Params: { followRequestId: string; } }>('/follows/:followRequestId', async (request, reply) => {
			if (this.meta.federation === 'none') {
				reply.code(403);
				return;
			}

			if (await this.applyAccessControl(request, reply, true)) {
				return;
			}

			// This may be used before the follow is completed, so we do not
			// check if the following exists and only check if the follow request exists.

			const followRequest = await this.followRequestsRepository.findOneBy({
				id: request.params.followRequestId,
			});

			if (followRequest == null) {
				reply.code(404);
				return;
			}

			const [follower, followee] = await Promise.all([
				this.usersRepository.findOneBy({
					id: followRequest.followerId,
					host: IsNull(),
				}),
				this.usersRepository.findOneBy({
					id: followRequest.followeeId,
					host: Not(IsNull()),
				}),
			]) as [MiLocalUser | MiRemoteUser | null, MiLocalUser | MiRemoteUser | null];

			if (follower == null || followee == null) {
				reply.code(404);
				return;
			}

			reply.header('Cache-Control', 'public, max-age=180');
			this.setResponseType(request, reply);
			return (this.apRendererService.addContext(this.apRendererService.renderFollow(follower, followee, this.apRendererService.getLocalFollowRequestActivityId(followRequest))));
		});

		done();
	}
}
