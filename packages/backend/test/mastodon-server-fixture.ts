/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import Fastify from 'fastify';
import { onTestFinished } from 'vitest';
import { MastodonApiServerService } from '@/server/api/mastodon/MastodonApiServerService.js';
import { MastodonClientService } from '@/server/api/mastodon/MastodonClientService.js';
import { MastodonServerUtilityService } from '@/server/api/mastodon/MastodonServerUtilityService.js';
import type { FastifyInstance } from 'fastify';

const unused = { register: () => {} };

export interface ServerOptions {
	routes?: (fastify: FastifyInstance) => void;
	authenticate?: (token: string | null) => Promise<unknown[]>;
	upstream?: { url: string, port: number };
}

export async function createServer(options: ServerOptions = {}) {
	const config = { maxFileSize: 1024 * 1024, ...options.upstream };
	const me = { id: 'user', isSuspended: false };
	const authenticate = options.authenticate ?? (async () => [null, null, null]);
	const clientService = new MastodonClientService(config as never, { authenticate } as never, { updateLastActiveDate: async () => {} } as never);
	const logged: unknown[] = [];
	const service = new MastodonApiServerService(
		{} as never,
		{ exception: (_request: unknown, error: unknown) => logged.push(error), error: () => {} } as never,
		clientService,
		unused as never,
		{ register: options.routes ?? (() => {}) } as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		unused as never,
		new MastodonServerUtilityService(config as never, clientService),
		{} as never,
	);
	const app = Fastify();
	app.register((fastify, opts, done) => service.createServer(fastify, opts, done));
	onTestFinished(() => app.close());
	await app.ready();
	return { app, me, logged };
}

// drive/files/create だけを受ける仮の upstream を立てる
export async function createDriveUpstream() {
	const upstream = Fastify();
	let created = 0;
	upstream.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
	upstream.post('/api/drive/files/create', async (_request, reply) => {
		created++;
		return reply.send({ id: 'file1', name: 'a.png', type: 'image/png', url: 'https://files.example/a.png', thumbnailUrl: 'https://files.example/t.png', comment: null, blurhash: null, properties: { width: 1, height: 1 } });
	});
	onTestFinished(() => upstream.close());
	const address = new URL(await upstream.listen({ host: '127.0.0.1', port: 0 }));
	return { upstream: { url: address.origin, port: Number(address.port) }, created: () => created };
}
