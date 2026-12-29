/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test, vi } from 'vitest';
import { uploadRouteOptions } from '@/server/api/mastodon/MastodonServerUtilityService.js';
import { createTemp } from '@/misc/create-temp.js';
import { createServer } from '../../mastodon-server-fixture.js';

vi.mock('@/misc/create-temp.js', async importOriginal => {
	const actual = await importOriginal<typeof import('@/misc/create-temp.js')>();
	return { ...actual, createTemp: vi.fn(actual.createTemp) };
});

const boundary = '----upload-auth';
const payload = `--${boundary}\r\nContent-Disposition: form-data; name="description"\r\n\r\nalt\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--${boundary}--\r\n`;
const headers = { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: 'Bearer token' };

const token = (permission: string[]) => ({ id: 'token', permission });
const user = (state: { isSuspended?: boolean; isDeleted?: boolean } = {}) => ({ id: 'user', isSuspended: false, isDeleted: false, ...state });

async function upload(authenticate: () => Promise<unknown>, route: 'declared' | 'undeclared' = 'declared', requestHeaders: Record<string, string> = headers) {
	const { app } = await createServer({
		routes: fastify => {
			const handler = async (request: { savedRequestFiles?: unknown[] | null }) => ({ files: request.savedRequestFiles?.length ?? 0 });
			if (route === 'declared') fastify.post('/v1/upload', uploadRouteOptions('write:drive'), handler);
			else fastify.post('/v1/upload', handler);
		},
		authenticate: authenticate as never,
	});
	vi.mocked(createTemp).mockClear();
	const response = await app.inject({ method: 'POST', url: '/v1/upload', headers: requestHeaders, payload });
	return { response, written: vi.mocked(createTemp).mock.calls.length };
}

describe('Mastodon uploads are authenticated before a file is written', () => {
	test('writes the file of a token that may send it, which shows that the checks below see the write', async () => {
		const { response, written } = await upload(async () => [user(), token(['write:drive']), null]);
		expect(response.statusCode).toBe(200);
		expect(response.json()).toEqual({ files: 1 });
		expect(written).toBe(1);
	});

	test.each<[string, () => Promise<unknown>, number, string?]>([
		['no token', async () => [null, null, null], 401],
		['a suspended account', async () => [user({ isSuspended: true }), token(['write:drive']), null], 403, 'YOUR_ACCOUNT_SUSPENDED'],
		['an account being deleted', async () => [user({ isDeleted: true }), token(['write:drive']), null], 403, 'USER_IS_DELETED'],
		['a token without the permission', async () => [user(), token(['read:drive']), null], 403, 'PERMISSION_DENIED'],
	])('writes nothing for %s', async (_name, authenticate, status, code) => {
		const { response, written } = await upload(authenticate);
		expect(response.statusCode).toBe(status);
		if (code) expect(response.json()).toMatchObject({ error_description: expect.any(String) });
		if (code) expect(JSON.stringify(response.json())).toContain(code);
		expect(response.headers['access-control-allow-origin']).toBe('*');
		expect(written).toBe(0);
	});

	test('writes nothing for a route that takes no files, even for a valid token', async () => {
		const { response, written } = await upload(async () => [user(), token(['write:drive']), null], 'undeclared');
		expect(response.statusCode).toBe(200);
		expect(response.json()).toEqual({ files: 0 });
		expect(written).toBe(0);
	});
});
