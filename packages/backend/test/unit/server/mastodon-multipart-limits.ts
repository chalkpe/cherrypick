/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { uploadRouteOptions } from '@/server/api/mastodon/MastodonServerUtilityService.js';
import { createDriveUpstream, createServer } from '../../mastodon-server-fixture.js';

const boundary = '----limits-boundary';
const contentType = `multipart/form-data; boundary=${boundary}`;

type Field = [name: string, value: string];

function multipartBody(fields: Field[], file?: { name: string, content: string }): string {
	const parts = fields.map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
	if (file) parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n${file.content}\r\n`);
	return parts.join('') + `--${boundary}--\r\n`;
}

async function post(fields: Field[], file?: { name: string, content: string }) {
	const { app } = await createServer({
		routes: fastify => {
			fastify.post('/v1/echo', uploadRouteOptions('write:drive'), async request => ({ body: request.body, files: request.savedRequestFiles?.length ?? 0 }));
		},
		authenticate: async () => [{ id: 'user', isSuspended: false }, { permission: ['read:drive', 'write:drive'] }, null],
	});
	return await app.inject({ method: 'POST', url: '/v1/echo', headers: { 'content-type': contentType }, payload: multipartBody(fields, file) });
}

describe('Mastodon multipart request limits', () => {
	test.each([900, 5000])('rejects a request with %i fields, more than any client sends', async count => {
		const response = await post(Array.from({ length: count }, (_, i) => [`f${i}`, 'x']));

		expect(response.statusCode).toBe(413);
		expect(response.json()).toMatchObject({ error: expect.any(String), error_description: expect.any(String) });
	});

	test.each([[20 * 1024], [100 * 1024]])('rejects a field of %i bytes, longer than any value a client sends', async size => {
		const response = await post([['status', 'a'.repeat(size)]]);

		expect(response.statusCode).toBe(413);
		expect(response.json()).toMatchObject({ error: expect.any(String), error_description: expect.any(String) });
	});

	test('accepts the longest status the server takes, made of four-byte characters', async () => {
		// 글 본문은 3000자(코드 포인트)까지이고, 한 글자가 최대 4바이트라 12,000바이트가 된다
		const status = '😀'.repeat(3000);
		const response = await post([['status', status], ['spoiler_text', 'あ'.repeat(100)]]);

		expect(response.statusCode).toBe(200);
		expect(response.json().body.status).toBe(status);
	});

	test('accepts a status with the most media and poll options', async () => {
		const fields: Field[] = [
			['status', 'text'],
			['spoiler_text', 'cw'],
			['visibility', 'public'],
			['sensitive', 'false'],
			['language', 'ja'],
			['in_reply_to_id', 'id'],
			['scheduled_at', '2030-01-01T00:00:00.000Z'],
			['local_only', 'false'],
			['poll[expires_in]', '86400'],
			['poll[multiple]', 'true'],
			['poll[hide_totals]', 'false'],
			...Array.from({ length: 16 }, (_, i): Field => ['media_ids[]', `media${i}`]),
			...Array.from({ length: 10 }, (_, i): Field => ['poll[options][]', `option${i}`]),
		];
		const response = await post(fields);

		expect(response.statusCode).toBe(200);
		expect(response.json().body['media_ids[]']).toHaveLength(16);
		expect(response.json().body['poll[options][]']).toHaveLength(10);
	});

	test('accepts a profile update with the most profile fields', async () => {
		const fields: Field[] = [
			['display_name', 'あ'.repeat(50)],
			['note', 'あ'.repeat(1500)],
			['locked', 'false'],
			['bot', 'false'],
			['discoverable', 'true'],
			['source[privacy]', 'public'],
			['source[sensitive]', 'false'],
			['source[language]', 'ja'],
			...Array.from({ length: 16 }, (_, i): Field[] => [[`fields_attributes[${i}][name]`, 'あ'.repeat(256)], [`fields_attributes[${i}][value]`, 'あ'.repeat(1500)]]).flat(),
		];
		const response = await post(fields);

		expect(response.statusCode).toBe(200);
		expect(Object.keys(response.json().body)).toHaveLength(fields.length);
	});

	test('accepts a filter update changing every keyword of a filter that holds the most keywords', async () => {
		const fields: Field[] = [
			['title', 'filter'],
			['filter_action', 'warn'],
			['expires_in', '3600'],
			['context[]', 'home'],
			['context[]', 'notifications'],
			['context[]', 'public'],
			['context[]', 'thread'],
			['context[]', 'account'],
			...Array.from({ length: 200 }, (_, i): Field[] => [
				[`keywords_attributes[${i}][id]`, `id${i}`],
				[`keywords_attributes[${i}][keyword]`, `word${i}`],
				[`keywords_attributes[${i}][whole_word]`, 'true'],
				[`keywords_attributes[${i}][_destroy]`, 'false'],
			]).flat(),
		];
		const response = await post(fields);

		expect(response.statusCode).toBe(200);
		expect(Object.keys(response.json().body)).toHaveLength(fields.length - 4);
	});

	test('keeps the files of a request that carries fields', async () => {
		const response = await post([['status', 'text']], { name: 'avatar', content: 'PNGDATA' });

		expect(response.statusCode).toBe(200);
		expect(response.json()).toMatchObject({ body: { status: 'text' }, files: 1 });
	});
});

describe('Mastodon multipart part headers', () => {
	test.each([
		['a long RFC 5987 file name', 'filename="a.png"; filename*=UTF-8\'\'' + encodeURIComponent('あ'.repeat(85) + '.png')],
		['a file name of 255 characters', `filename="${'a'.repeat(251)}.png"`],
	])('keeps a file with %s', async (_label, disposition) => {
		const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; ${disposition}\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--${boundary}--\r\n`;
		const { app } = await createServer({ routes: fastify => {
			fastify.post('/v1/echo', uploadRouteOptions('write:drive'), async request => ({ files: request.savedRequestFiles?.map(f => f.fieldname) }));
		}, authenticate: async () => [{ id: 'user', isSuspended: false }, { permission: ['read:drive', 'write:drive'] }, null] });
		const response = await app.inject({ method: 'POST', url: '/v1/echo', headers: { 'content-type': contentType }, payload });

		expect(response.statusCode).toBe(200);
		expect(response.json()).toEqual({ files: ['file'] });
	});

	test('bounds the name of a field by the part header size', async () => {
		const response = await post([['f'.repeat(80 * 1024), 'x']]);

		expect(response.statusCode).toBe(200);
		const names = Object.keys(response.json().body);
		expect(names).toHaveLength(1);
		expect(names[0].length).toBeLessThanOrEqual(8 * 1024);
	});
});

describe('Mastodon media upload with the multipart limits', () => {
	test.each(['/v1/media', '/v2/media'])('uploads a file to %s', async url => {
		const drive = await createDriveUpstream();
		const { app } = await createServer({
			authenticate: async () => [{ id: 'user', isSuspended: false }, { permission: ['read:drive', 'write:drive'] }, null],
			upstream: drive.upstream,
		});

		const response = await app.inject({
			method: 'POST',
			url,
			headers: { 'content-type': contentType, authorization: 'Bearer drive' },
			payload: multipartBody([['description', 'あ'.repeat(1500)], ['focus', '0.5,-0.5']], { name: 'file', content: 'PNGDATA' }),
		});

		expect(response.statusCode).toBe(200);
		expect(response.json()).toMatchObject({ id: 'file1', type: 'image' });
		expect(drive.created()).toBe(1);
	});
});
