/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Readable, PassThrough } from 'node:stream';
import * as dns from 'node:dns';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import { ApiCallService } from '@/server/api/ApiCallService.js';
import MembersEndpoint, { meta as membersMeta, paramDef as membersParams } from '@/server/api/endpoints/chat/rooms/members.js';
import AttachedChatMessagesEndpoint, { meta as attachedChatMeta, paramDef as attachedChatParams } from '@/server/api/endpoints/drive/files/attached-chat-messages.js';
import Logger from '@/logger.js';
import { envOption } from '@/env.js';
import { logManager } from '@/logging/logging-runtime.js';
import { PrettyConsoleBackend } from '@/logging/PrettyConsoleBackend.js';
import type { LogBackend } from '@/logging/LogBackend.js';
import type { LogRecord } from '@/logging/types.js';
import type { MiLocalUser } from '@/models/User.js';

/** API失敗ログを確認するための最小Fastify応答を作成します。 */
function createReply() {
	return {
		code: vi.fn(),
		header: vi.fn(),
		send: vi.fn(),
	};
}

/** APIサービスの依存関係を最小限の仮実装へ差し替えます。 */
function createService() {
	const authenticateService = {
		authenticate: vi.fn().mockResolvedValue([null, null]),
	};
	const telemetryService = {
		startSpan: vi.fn((_name: string, callback: () => unknown) => callback()),
		captureMessage: vi.fn(),
	};
	const apiLoggerService = { logger: new Logger('api') };

	const service = new ApiCallService(
		{} as never,
		{} as never,
		{} as never,
		authenticateService as never,
		{} as never,
		{} as never,
		apiLoggerService as never,
		telemetryService as never,
	);
	return { service, telemetryService, authenticateService };
}

describe('ApiCallService structured error logging', () => {
	test('redacts API credentials and serializes the endpoint error', async () => {
		const write = vi.fn<LogBackend['write']>();
		logManager.setBackend({ write });
		const previousQuiet = envOption.quiet;
		envOption.quiet = false;
		const { service, telemetryService } = createService();
		try {
			const reply = createReply();
			const endpoint = {
				name: 'notes/show',
				meta: {},
				params: {},
				exec: vi.fn().mockRejectedValue(new TypeError('broken endpoint')),
			};
			const request = {
				method: 'POST',
				body: {
					i: 'native-token',
					password: 'password',
					options: { visible: true },
				},
				query: {},
				headers: {},
				ip: '127.0.0.1',
			};

			await service.handleRequest(endpoint as never, request as never, reply as never);

			const record = write.mock.calls[0][0] as LogRecord;
			expect(record).toMatchObject({
				eventName: 'api.endpoint.failed',
				attributes: {
					'api.endpoint': 'notes/show',
					'api.params': {
						i: '[REDACTED]',
						password: '[REDACTED]',
						options: { visible: true },
					},
				},
				error: { type: 'TypeError', message: 'broken endpoint' },
			});
			expect(record.attributes?.['error.id']).toEqual(expect.any(String));
			expect(telemetryService.captureMessage.mock.calls[0][1].extra).not.toHaveProperty('ps');
		} finally {
			service.dispose();
			envOption.quiet = previousQuiet;
			logManager.setBackend(new PrettyConsoleBackend({ output: () => undefined }));
		}
	});
});

describe('Play token authorization', () => {
	for (const multipart of [false, true]) {
		for (const secure of [false, true]) {
			test(`rejects ${secure ? 'secure' : 'ungranted'} endpoints over ${multipart ? 'multipart' : 'JSON'}`, async () => {
				const { service, authenticateService } = createService();
				authenticateService.authenticate.mockResolvedValue([{ id: 'user' }, null, { permissions: [] }]);
				const endpoint = { name: 'test', meta: { secure, kind: 'write:notes', requireCredential: true }, params: {}, exec: vi.fn() };
				const reply = createReply();
				const request = {
					method: 'POST', body: { i: 'flash-token' }, headers: {}, ip: '127.0.0.1',
					files: () => (async function* () {
						yield { file: Readable.from(['test']), filename: 'test.txt', fields: { i: { value: 'flash-token' } } };
					})(),
				};
				try {
					if (multipart) await service.handleMultipartRequest(endpoint as never, request as never, reply as never);
					else await service.handleRequest(endpoint as never, request as never, reply as never);
					expect(endpoint.exec).not.toHaveBeenCalled();
					expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: secure ? 'ACCESS_DENIED' : 'PERMISSION_DENIED' }) }));
					if (secure) expect(reply.code).toHaveBeenCalledWith(403);
				} finally {
					service.dispose();
				}
			});
		}
	}
});

describe('chat room member listing permissions', () => {
	test.each([
		['write only', ['write:chat'], true, 'PERMISSION_DENIED'],
		['read only', ['read:chat'], true, null],
		['read and write', ['read:chat', 'write:chat'], true, null],
		['nonmember with read', ['read:chat'], false, 'NO_SUCH_ROOM'],
	] as const)('%s', async (_label, permission, member, errorCode) => {
		const { service, authenticateService } = createService();
		authenticateService.authenticate.mockResolvedValue([{ id: 'user' }, { permission }, null]);
		const chat = {
			checkChatAvailability: vi.fn().mockResolvedValue(undefined),
			findRoomById: vi.fn().mockResolvedValue({ id: 'room1' }),
			isRoomMember: vi.fn().mockResolvedValue(member),
			getRoomMembershipsWithPagination: vi.fn().mockResolvedValue([{ id: 'member' }]),
		};
		const entities = { packRoomMemberships: vi.fn().mockResolvedValue([{ id: 'member' }]) };
		const endpoint = new MembersEndpoint(chat as never, entities as never, {} as never);
		const reply = createReply();
		const request = { method: 'POST', body: { i: 'app-token', roomId: 'room1' }, headers: {}, ip: '127.0.0.1' };
		try {
			await service.handleRequest({ name: 'chat/rooms/members', meta: membersMeta, params: membersParams, exec: endpoint.exec } as never, request as never, reply as never);
			if (errorCode == null) {
				expect(reply.send).toHaveBeenCalledWith([{ id: 'member' }]);
			} else {
				expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: errorCode }) }));
				expect(entities.packRoomMemberships).not.toHaveBeenCalled();
			}
		} finally {
			service.dispose();
		}
	});
});

describe('chat messages attached to a drive file', () => {
	test.each([
		['drive only', ['read:drive'], null, 'PERMISSION_DENIED'],
		['chat only', ['read:chat'], null, null],
		['chat and drive', ['read:chat', 'read:drive'], null, null],
		['native session', null, null, null],
		['Play with drive only', null, ['read:drive'], 'PERMISSION_DENIED'],
		['Play with chat', null, ['read:chat'], null],
	] as const)('%s requires chat access to read the message', async (_label, permission, flashPermission, errorCode) => {
		const { service, authenticateService } = createService();
		authenticateService.authenticate.mockResolvedValue([{ id: 'user' }, permission == null ? null : { permission }, flashPermission == null ? null : { permissions: flashPermission }]);
		const query = {
			andWhere() { return this; },
			limit() { return this; },
			getMany: async () => [{ id: 'message1', text: 'private text' }],
		};
		const endpoint = new AttachedChatMessagesEndpoint(
			{ findOneBy: async () => ({ id: 'file1', userId: 'user' }) } as never,
			{ createQueryBuilder: () => query } as never,
			{ checkChatAvailability: async () => undefined } as never,
			{ packMessagesDetailed: async (messages: unknown) => messages } as never,
			{ makePaginationQuery: () => query } as never,
			{ isModerator: async () => false } as never,
		);
		const reply = createReply();
		const request = { method: 'POST', body: { i: 'app-token', fileId: 'file1' }, headers: {}, ip: '127.0.0.1' };
		try {
			await service.handleRequest({ name: 'drive/files/attached-chat-messages', meta: attachedChatMeta, params: attachedChatParams, exec: endpoint.exec } as never, request as never, reply as never);
			if (errorCode == null) {
				expect(reply.send).toHaveBeenCalledWith([{ id: 'message1', text: 'private text' }]);
			} else {
				expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: errorCode }) }));
			}
		} finally {
			service.dispose();
		}
	});
});

describe('ApiCallService IP logging', () => {
	const values = vi.fn();
	let service: ApiCallService;
	let histories: Map<string, Set<string>>;

	async function logIp(userId: string, ip: string) {
		await service['logIp']({ ip } as FastifyRequest, { id: userId } as MiLocalUser);
	}

	function insertedIps() {
		return values.mock.calls.map(([value]) => `${value.userId}/${value.ip}`);
	}

	beforeEach(() => {
		vi.spyOn(dns.promises, 'reverse').mockResolvedValue([]);
		values.mockReset();
		histories = new Map();
		const queryBuilder = {
			insert: () => queryBuilder,
			values: (value: unknown) => {
				values(value);
				return queryBuilder;
			},
			orIgnore: () => queryBuilder,
			execute: () => Promise.resolve(),
		};
		service = Object.assign(Object.create(ApiCallService.prototype) as ApiCallService, {
			meta: { enableIpLogging: true },
			userIpHistories: histories,
			userIpsRepository: { createQueryBuilder: () => queryBuilder },
		});
	});

	test('records each IP of a user only once while it is remembered', async () => {
		await logIp('alice', '192.0.2.1');
		await logIp('alice', '192.0.2.1');
		await logIp('alice', '192.0.2.2');

		expect(insertedIps()).toEqual(['alice/192.0.2.1', 'alice/192.0.2.2']);
	});

	test('does nothing when IP logging is disabled', async () => {
		Object.assign(service, { meta: { enableIpLogging: false } });

		await logIp('alice', '192.0.2.1');

		expect(values).not.toHaveBeenCalled();
		expect(histories.size).toBe(0);
	});

	test('remembers at most 32 IPs per user, forgetting the oldest first', async () => {
		for (let i = 0; i < 33; i++) await logIp('alice', `192.0.2.${i}`);

		expect(histories.get('alice')!.size).toBe(32);
		expect(histories.get('alice')!.has('192.0.2.0')).toBe(false);

		// 忘れたIPは再度INSERTされる (ユニーク制約とorIgnoreにより記録内容は変わらない)
		await logIp('alice', '192.0.2.0');
		expect(insertedIps().filter(x => x === 'alice/192.0.2.0')).toHaveLength(2);
	});

	test('remembers at most 20000 users, forgetting the oldest first', async () => {
		for (let i = 0; i < 20_001; i++) await logIp(`user-${i}`, '192.0.2.1');

		expect(histories.size).toBe(20_000);
		expect(histories.has('user-0')).toBe(false);
		expect(histories.has('user-20000')).toBe(true);
	});
});

describe('ApiCallService multipart requests', () => {
	const BOUNDARY = 'boundary';

	type Part = { name: string; value: string; filename?: string };

	function createBody(parts: Part[], end = true): Buffer {
		const chunks = parts.map(({ name, value, filename }) => filename != null
			? `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n${value}\r\n`
			: `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
		if (end) chunks.push(`--${BOUNDARY}--\r\n`);
		return Buffer.from(chunks.join(''));
	}

	const file: Part = { name: 'file', value: 'x', filename: 'a.bin' };

	// ファイルの終わりを確定させるため、次のパートの値の手前までを先に送り、残りを遅らせる
	function splitAfterFile(before: Part[], after: Part[]): [Buffer, Buffer] {
		const body = createBody([...before, file, ...after]).toString();
		const index = body.indexOf('\r\n\r\n', body.indexOf(`name="${after[0].name}"`)) + 4;
		return [Buffer.from(body.slice(0, index)), Buffer.from(body.slice(index))];
	}

	let service: ApiCallService;
	let call: ReturnType<typeof vi.fn>;
	let app: FastifyInstance;

	beforeEach(async () => {
		service = createService().service;
		call = vi.fn(async () => ({ ok: true }));
		Object.defineProperty(service, 'call', { value: call });

		app = Fastify();
		await app.register(multipart, {
			limits: { fileSize: 1024, files: 1, fields: 3, fieldSize: 8, parts: 4 },
		});
		app.post('/upload', async (request, reply) => {
			await service.handleMultipartRequest({ name: 'drive/files/create', meta: {}, params: {}, exec: vi.fn() } as never, request as never, reply);
			return reply;
		});
	});

	afterEach(async () => {
		await app.close();
		service.dispose();
	});

	async function post(body: Buffer, delayedBody?: Buffer) {
		const payload = new PassThrough();
		payload.write(body);
		if (delayedBody == null) {
			payload.end();
		} else {
			setTimeout(() => payload.end(delayedBody), 50);
		}
		return await app.inject({
			method: 'POST',
			url: '/upload',
			headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
			payload,
		});
	}

	test('fields sent after the file are passed to the endpoint', async () => {
		const res = await post(...splitAfterFile([{ name: 'i', value: 'token' }], [{ name: 'name', value: 'a.png' }, { name: 'comment', value: 'hello' }]));

		expect(res.statusCode).toBe(200);
		expect(call).toHaveBeenCalledOnce();
		expect(call.mock.calls[0][4]).toEqual({ i: 'token', name: 'a.png', comment: 'hello' });
	});

	test.each([
		['before', createBody([{ name: 'comment', value: 'x'.repeat(9) }, file]), undefined],
		['after', ...splitAfterFile([], [{ name: 'comment', value: 'x'.repeat(9) }])],
	])('too long field %s the file', async (_, body, delayedBody) => {
		const res = await post(body, delayedBody);

		expect(res.statusCode).toBe(413);
		expect(call).not.toHaveBeenCalled();
	});

	test.each([
		['before', [...Array.from({ length: 4 }, (_, i) => ({ name: `f${i}`, value: 'x' })), file]],
		['after', [file, ...Array.from({ length: 4 }, (_, i) => ({ name: `f${i}`, value: 'x' }))]],
	])('too many fields %s the file', async (_, parts) => {
		const res = await post(createBody(parts));

		expect(res.statusCode).toBe(413);
		expect(call).not.toHaveBeenCalled();
	});

	test('too many files', async () => {
		const res = await post(createBody([file, { ...file, name: 'file2' }]));

		expect(res.statusCode).toBe(413);
		expect(call).not.toHaveBeenCalled();
	});

	test.each([
		['no file', createBody([{ name: 'i', value: 'token' }])],
		['unterminated body', createBody([file, { name: 'name', value: 'a' }], false)],
	])('malformed request: %s', async (_, body) => {
		const res = await post(body);

		expect(res.statusCode).toBe(400);
		expect(call).not.toHaveBeenCalled();
	});
});
