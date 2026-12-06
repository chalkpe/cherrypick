/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { describe, expect, onTestFinished, test } from 'vitest';
import { MastodonApiServerService } from '@/server/api/mastodon/MastodonApiServerService.js';
import { MastodonClientService } from '@/server/api/mastodon/MastodonClientService.js';
import { MastodonServerUtilityService } from '@/server/api/mastodon/MastodonServerUtilityService.js';

const unused = { register: () => {} };
const boundary = '----limits-boundary';
const contentType = `multipart/form-data; boundary=${boundary}`;

type Field = [name: string, value: string];

function multipartBody(fields: Field[], file?: { name: string, content: string }): string {
	const parts = fields.map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
	if (file) parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n${file.content}\r\n`);
	return parts.join('') + `--${boundary}--\r\n`;
}

async function createServer(options: { upstream?: { url: string, port: number } } = {}) {
	const config = { maxFileSize: 1024 * 1024, ...options.upstream };
	const authenticate = async () => [{ id: 'user', isSuspended: false }, { permission: ['read:drive', 'write:drive'] }, null];
	const clientService = new MastodonClientService(config as never, { authenticate } as never, { updateLastActiveDate: async () => {} } as never);
	const service = new MastodonApiServerService(
		{} as never,
		{ exception: () => {}, error: () => {} } as never,
		clientService,
		unused as never,
		{
			register: (fastify: FastifyInstance) => {
				fastify.post('/v1/echo', async request => ({ body: request.body, files: request.savedRequestFiles?.length ?? 0 }));
			},
		} as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		new MastodonServerUtilityService(config as never),
		{} as never,
	);
	const app = Fastify();
	app.register((fastify, opts, done) => service.createServer(fastify, opts, done));
	onTestFinished(() => app.close());
	await app.ready();
	return app;
}

async function post(fields: Field[], file?: { name: string, content: string }) {
	const app = await createServer();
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

	test('accepts the longest status the server takes, with CRLF line breaks and three-byte characters', async () => {
		// 3000 characters, the longest note, where browsers turn every line break into CRLF
		const status = 'あ'.repeat(1500) + '\r\n'.repeat(750);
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

describe('Mastodon media upload with the multipart limits', () => {
	test.each(['/v1/media', '/v2/media'])('uploads a file with its description and focus to %s', async url => {
		const upstream = Fastify();
		let created = 0;
		upstream.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
		upstream.post('/api/drive/files/create', async (_request, reply) => {
			created++;
			return reply.send({ id: 'file1', name: 'a.png', type: 'image/png', url: 'https://files.example/a.png', thumbnailUrl: 'https://files.example/t.png', comment: null, blurhash: null, properties: { width: 1, height: 1 } });
		});
		onTestFinished(() => upstream.close());
		const address = new URL(await upstream.listen({ host: '127.0.0.1', port: 0 }));
		const app = await createServer({ upstream: { url: address.origin, port: Number(address.port) } });

		const response = await app.inject({
			method: 'POST',
			url,
			headers: { 'content-type': contentType, authorization: 'Bearer drive' },
			payload: multipartBody([['description', 'あ'.repeat(1500)], ['focus', '0.5,-0.5']], { name: 'file', content: 'PNGDATA' }),
		});

		expect(response.statusCode).toBe(200);
		expect(response.json()).toMatchObject({ id: 'file1', type: 'image' });
		expect(created).toBe(1);
	});
});
