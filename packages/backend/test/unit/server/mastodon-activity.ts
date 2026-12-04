/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { MastodonClientService } from '@/server/api/mastodon/MastodonClientService.js';
import type { FastifyRequest } from 'fastify';

type User = { id: string, isSuspended: boolean, isHibernated?: boolean };

function createClient(users: Record<string, User | null>, options: { fail?: () => boolean } = {}) {
	const recorded: unknown[] = [];
	const auth = {
		authenticate: async (token: string | null) => {
			const me = token == null ? null : users[token] ?? null;
			return [me, me ? { permission: ['read:account'] } : null, null];
		},
	};
	const userService = {
		updateLastActiveDate: async (user: unknown) => {
			recorded.push(user);
			if (options.fail?.()) throw new Error('database unavailable');
		},
	};
	const client = new MastodonClientService({} as never, auth as never, userService as never);
	return { client, recorded };
}

function request(token: string | null): FastifyRequest {
	return { headers: token ? { authorization: `Bearer ${token}` } : {} } as FastifyRequest;
}

const FIVE_MINUTES = 1000 * 60 * 5;

describe('Mastodon API activity', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test('records the activity of an authenticated user of getAuth', async () => {
		const me = { id: 'a', isSuspended: false };
		const { client, recorded } = createClient({ a: me });
		await client.getAuth(request('a'));
		expect(recorded).toEqual([me]);
	});

	test('records the activity of an authenticated user of requireAuth', async () => {
		const me = { id: 'a', isSuspended: false };
		const { client, recorded } = createClient({ a: me });
		await client.requireAuth(request('a'), 'read:account');
		expect(recorded).toEqual([me]);
	});

	test('records a user at most once in five minutes and separately from other users', async () => {
		const a = { id: 'a', isSuspended: false };
		const b = { id: 'b', isSuspended: false };
		const { client, recorded } = createClient({ a, b });

		await client.getAuth(request('a'));
		await client.requireAuth(request('a'));
		await client.getAuth(request('b'));
		await vi.advanceTimersByTimeAsync(FIVE_MINUTES - 1);
		await client.getAuth(request('a'));
		expect(recorded).toEqual([a, b]);

		await vi.advanceTimersByTimeAsync(1);
		await client.getAuth(request('a'));
		expect(recorded).toEqual([a, b, a]);
	});

	test('does not record requests without a user or of a suspended user', async () => {
		const { client, recorded } = createClient({ s: { id: 's', isSuspended: true } });
		await client.getAuth(request(null));
		await client.getAuth(request('unknown'));
		await expect(client.requireAuth(request(null))).rejects.toThrow();
		await client.getAuth(request('s'));
		await expect(client.requireAuth(request('s'), 'read:account')).rejects.toMatchObject({ code: 'YOUR_ACCOUNT_SUSPENDED' });
		expect(recorded).toEqual([]);
	});

	test('passes a hibernated user on so that the user wakes up', async () => {
		const me = { id: 'a', isSuspended: false, isHibernated: true };
		const { client, recorded } = createClient({ a: me });
		await client.getAuth(request('a'));
		expect(recorded).toEqual([me]);
	});

	test('records again on the next request after a failed write', async () => {
		let failing = true;
		const me = { id: 'a', isSuspended: false };
		const { client, recorded } = createClient({ a: me }, { fail: () => failing });

		await client.getAuth(request('a'));
		await vi.advanceTimersByTimeAsync(0);
		failing = false;
		await client.getAuth(request('a'));
		await vi.advanceTimersByTimeAsync(0);
		expect(recorded).toEqual([me, me]);

		await client.getAuth(request('a'));
		expect(recorded).toEqual([me, me]);
	});
});
