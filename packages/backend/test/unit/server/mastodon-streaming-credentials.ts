/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'node:events';
import { describe, expect, test, vi } from 'vitest';
import { internalEventClosesConnection, MastodonStreamBridge, MastodonStreamingService } from '@/server/api/mastodon/MastodonStreamingService.js';
import { MastodonOAuthService } from '@/server/api/mastodon/MastodonOAuthService.js';

type InternalEvent = Parameters<typeof internalEventClosesConnection>[0];

const native = { userId: 'alice', tokenId: null };
const app = { userId: 'alice', tokenId: 'token-1' };
const otherApp = { userId: 'alice', tokenId: 'token-2' };

describe('Mastodon streaming credentials', () => {
	describe('internal events that close a connection', () => {
		test.each<[string, InternalEvent, boolean, boolean, boolean]>([
			// event, native token connection, app token-1 connection, app token-2 connection
			['suspended', { type: 'userChangeSuspendedState', body: { id: 'alice', isSuspended: true } }, true, true, true],
			['unsuspended', { type: 'userChangeSuspendedState', body: { id: 'alice', isSuspended: false } }, false, false, false],
			['someone else suspended', { type: 'userChangeSuspendedState', body: { id: 'bob', isSuspended: true } }, false, false, false],
			['deleted', { type: 'userChangeDeletedState', body: { id: 'alice', isDeleted: true } }, true, true, true],
			['restored', { type: 'userChangeDeletedState', body: { id: 'alice', isDeleted: false } }, false, false, false],
			['token regenerated', { type: 'userTokenRegenerated', body: { id: 'alice', oldToken: 'a', newToken: 'b' } }, true, false, false],
			['token of someone else regenerated', { type: 'userTokenRegenerated', body: { id: 'bob', oldToken: 'a', newToken: 'b' } }, false, false, false],
			['app token revoked', { type: 'accessTokenRevoked', body: { id: 'token-1', userId: 'alice' } }, false, true, false],
			['app token of someone else revoked', { type: 'accessTokenRevoked', body: { id: 'token-1', userId: 'bob' } }, false, false, false],
			['unrelated event', { type: 'userChangeModeratorState', body: { id: 'alice', isModerator: true } }, false, false, false],
		] as never)('%s', (_name, message, nativeCloses, appCloses, otherAppCloses) => {
			expect(internalEventClosesConnection(message, native)).toBe(nativeCloses);
			expect(internalEventClosesConnection(message, app)).toBe(appCloses);
			expect(internalEventClosesConnection(message, otherApp)).toBe(otherAppCloses);
		});
	});

	describe('connection', () => {
		test('the bridge socket closes the WebSocket with the code Connection asks for', () => {
			const ws = { close: vi.fn(), terminate: vi.fn(), readyState: 1, bufferedAmount: 0 };
			const bridge = new MastodonStreamBridge(ws as never, null, {} as never, {} as never, {} as never);
			(bridge.misskeySocket as unknown as { close: (code: number) => void }).close(1008);
			expect(ws.close).toHaveBeenCalledWith(1008);
		});

		function createService(user: { id: string; isSuspended?: boolean; isDeleted?: boolean } | null, appToken: { id: string; permission: string[] } | null) {
			const redisForSub = Object.assign(new EventEmitter(), { subscribe: vi.fn() });
			const registered: unknown[] = [];
			const moduleRef = {
				registerRequestByContextId: (request: unknown) => { registered.push(request); },
				create: vi.fn().mockRejectedValue(new Error('stop here')),
			};
			const service = new MastodonStreamingService(
				redisForSub as never,
				moduleRef as never,
				{ authenticate: async () => [user, appToken, null] } as never,
				{} as never,
				{} as never,
				{ getLogger: () => ({ error: () => {} }) } as never,
			);
			const socket = { write: vi.fn(), destroy: vi.fn() };
			return { service, registered, socket };
		}

		const request = { url: '/api/v1/streaming?stream=user', headers: { 'sec-websocket-protocol': 'the-token' } };

		test('refuses a deleted account', async () => {
			const { service, socket, registered } = createService({ id: 'alice', isDeleted: true }, null);
			await service.handleUpgrade(request as never, socket as never, Buffer.alloc(0));
			expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 403 Forbidden\r\n\r\n');
			expect(registered).toEqual([]);
			service.onApplicationShutdown();
		});

		test('refuses a suspended account', async () => {
			const { service, socket, registered } = createService({ id: 'alice', isSuspended: true }, null);
			await service.handleUpgrade(request as never, socket as never, Buffer.alloc(0));
			expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 403 Forbidden\r\n\r\n');
			expect(registered).toEqual([]);
			service.onApplicationShutdown();
		});

		test('hands the credential to Connection, which checks it again later', async () => {
			const user = { id: 'alice' };
			const token = { id: 'token-1', permission: ['read:account'] };
			const { service, registered, socket } = createService(user, token);
			await expect(service.handleUpgrade(request as never, socket as never, Buffer.alloc(0))).rejects.toThrow('stop here');
			expect(registered).toEqual([{ user, token, credential: 'the-token' }]);
			service.onApplicationShutdown();
		});
	});
});

describe('Mastodon token revocation', () => {
	function createOAuth(stored: { id: string; userId: string } | null, affected: number) {
		const published: unknown[][] = [];
		const deleted: unknown[] = [];
		const oauth = new MastodonOAuthService(
			{} as never,
			{} as never,
			{ findOneBy: async () => ({ id: 'app', secret: 'secret', permission: ['read:account'], callbackUrl: 'https://client.example/callback' }) } as never,
			{} as never,
			{
				findOneBy: async () => stored,
				delete: async (criteria: unknown) => { deleted.push(criteria); return { affected }; },
			} as never,
			{} as never,
			{ getLogger: () => ({ info: () => {}, error: () => {} }) } as never,
			{} as never,
			{ publishInternalEvent: (...args: unknown[]) => { published.push(args); } } as never,
		);
		const reply = {
			status: 200,
			body: undefined as unknown,
			code(status: number) { this.status = status; return this; },
			send(body: unknown) { this.body = body; },
		};
		return { oauth, published, deleted, reply };
	}

	const params = { client_id: 'app', client_secret: 'secret', token: 'tok' };

	test('announces the token that it deleted', async () => {
		const { oauth, published, deleted, reply } = createOAuth({ id: 'token-1', userId: 'alice' }, 1);
		await oauth.revoke(params, reply as never);
		expect(reply.status).toBe(200);
		expect(deleted).toEqual([{ id: 'token-1' }]);
		expect(published).toEqual([['accessTokenRevoked', { id: 'token-1', userId: 'alice' }]]);
	});

	test('announces nothing for a token that does not exist, and still answers 200', async () => {
		const { oauth, published, reply } = createOAuth(null, 0);
		await oauth.revoke(params, reply as never);
		expect(reply.status).toBe(200);
		expect(published).toEqual([]);
	});

	test('announces nothing when another request deleted the token first', async () => {
		const { oauth, published, reply } = createOAuth({ id: 'token-1', userId: 'alice' }, 0);
		await oauth.revoke(params, reply as never);
		expect(reply.status).toBe(200);
		expect(published).toEqual([]);
	});
});
