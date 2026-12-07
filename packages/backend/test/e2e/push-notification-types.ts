/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createECDH, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import push from 'web-push';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { CoreModule } from '@/core/CoreModule.js';
import { GlobalModule } from '@/GlobalModule.js';
import { DI } from '@/di-symbols.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { PushNotificationService } from '@/core/PushNotificationService.js';
import type { Config } from '@/config.js';
import type * as Redis from 'ioredis';
import type { MiMeta, SwSubscriptionsRepository } from '@/models/_.js';
import { api, initTestDb, post, signup } from '../utils.js';

describe('알림 종류별 기기 푸시 끄기', () => {
	let receiver: Awaited<ReturnType<typeof signup>>;
	let actor: Awaited<ReturnType<typeof signup>>;
	let db: Awaited<ReturnType<typeof initTestDb>>;
	let app: TestingModule;

	beforeAll(async () => {
		receiver = await signup({ username: 'pushfilterrcv' });
		actor = await signup({ username: 'pushfilteract' });
		db = await initTestDb(true);
		const vapid = push.generateVAPIDKeys();
		app = await Test.createTestingModule({ imports: [GlobalModule, CoreModule] })
			.overrideProvider(DI.db).useValue(db)
			.overrideProvider(PushNotificationService).useFactory({
				inject: [DI.config, DI.meta, DI.redis, DI.swSubscriptionsRepository, HttpRequestService],
				factory: (config: Config, meta: MiMeta, redis: Redis.Redis, subscriptions: SwSubscriptionsRepository, http: HttpRequestService) => new PushNotificationService(
					{ ...config, url: 'https://push-filter.example' },
					{ ...meta, enableServiceWorker: true, swPublicKey: vapid.publicKey, swPrivateKey: vapid.privateKey },
					redis, subscriptions, http,
				),
			}).compile();
		await app.init();
	});

	afterAll(async () => {
		await app?.close();
		if (db?.isInitialized) await db.destroy();
	}, 30_000);

	function subscriptionKeys() {
		const keys = createECDH('prime256v1');
		keys.generateKeys();
		return { auth: randomBytes(16).toString('base64url'), publickey: keys.getPublicKey().toString('base64url') };
	}

	// 푸시 전송 경로는 TCP 연결 수립까지 확인하므로 실제 푸시 서버가 필요 없다.
	async function pushCollector() {
		let connections = 0;
		const server = createServer(socket => {
			socket.on('error', () => {});
			socket.once('data', () => { connections++; socket.destroy(); });
		});
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const address = server.address();
		if (address == null || typeof address === 'string') throw new Error('push collector is not listening');
		return {
			endpoint: `https://127.0.0.1:${address.port}/push`,
			connections: () => connections,
			close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
		};
	}

	test('구독별로 끈 종류를 저장하고 다른 구독에는 영향을 주지 않는다', async () => {
		const deviceA = { endpoint: 'https://push-a.example/sub', ...subscriptionKeys() };
		const deviceB = { endpoint: 'https://push-b.example/sub', ...subscriptionKeys() };
		const registeredA = await api('sw/register', deviceA, receiver);
		expect(registeredA.status).toBe(200);
		expect(registeredA.body.mutedNotificationTypes).toBeNull();
		expect((await api('sw/register', deviceB, receiver)).status).toBe(200);

		try {
			const updated = await api('sw/update-registration', { endpoint: deviceA.endpoint, mutedNotificationTypes: ['renote', 'reaction'] }, receiver);
			expect(updated.status).toBe(200);
			expect(updated.body.mutedNotificationTypes).toEqual(['renote', 'reaction']);

			const shownA = await api('sw/show-registration', { endpoint: deviceA.endpoint }, receiver);
			expect(shownA.body?.mutedNotificationTypes).toEqual(['renote', 'reaction']);
			const shownB = await api('sw/show-registration', { endpoint: deviceB.endpoint }, receiver);
			expect(shownB.body?.mutedNotificationTypes).toBeNull();

			expect((await api('sw/update-registration', { endpoint: deviceA.endpoint, mutedNotificationTypes: ['noSuchType'] } as never, receiver)).status).toBe(400);

			const cleared = await api('sw/update-registration', { endpoint: deviceA.endpoint, mutedNotificationTypes: null }, receiver);
			expect(cleared.status).toBe(200);
			expect(cleared.body.mutedNotificationTypes).toBeNull();
		} finally {
			await api('sw/unregister', deviceA, receiver);
			await api('sw/unregister', deviceB, receiver);
		}
	});

	test('서로 다른 필드를 동시에 바꾸면 두 변경이 모두 남는다', async () => {
		const device = { endpoint: 'https://push-race.example/sub', ...subscriptionKeys() };
		expect((await api('sw/register', device, receiver)).status).toBe(200);
		try {
			for (let i = 0; i < 10; i++) {
				expect((await api('sw/update-registration', { endpoint: device.endpoint, sendReadMessage: false, mutedNotificationTypes: null }, receiver)).status).toBe(200);
				const [sendRead, muted] = await Promise.all([
					api('sw/update-registration', { endpoint: device.endpoint, sendReadMessage: true }, receiver),
					api('sw/update-registration', { endpoint: device.endpoint, mutedNotificationTypes: ['renote'] }, receiver),
				]);
				expect(sendRead.status).toBe(200);
				expect(muted.status).toBe(200);
				expect(sendRead.body.sendReadMessage).toBe(true);
				expect(muted.body.mutedNotificationTypes).toEqual(['renote']);
				const shown = await api('sw/show-registration', { endpoint: device.endpoint }, receiver);
				expect(shown.body?.sendReadMessage).toBe(true);
				expect(shown.body?.mutedNotificationTypes).toEqual(['renote']);
			}
		} finally {
			await api('sw/unregister', device, receiver);
		}
	});

	test('바꿀 필드를 보내지 않으면 기존 값이 유지된다', async () => {
		const device = { endpoint: 'https://push-noop.example/sub', ...subscriptionKeys() };
		expect((await api('sw/register', device, receiver)).status).toBe(200);
		try {
			expect((await api('sw/update-registration', { endpoint: device.endpoint, sendReadMessage: true, mutedNotificationTypes: ['renote'] }, receiver)).status).toBe(200);
			const noop = await api('sw/update-registration', { endpoint: device.endpoint }, receiver);
			expect(noop.status).toBe(200);
			expect(noop.body.sendReadMessage).toBe(true);
			expect(noop.body.mutedNotificationTypes).toEqual(['renote']);
			const shown = await api('sw/show-registration', { endpoint: device.endpoint }, receiver);
			expect(shown.body?.sendReadMessage).toBe(true);
			expect(shown.body?.mutedNotificationTypes).toEqual(['renote']);
		} finally {
			await api('sw/unregister', device, receiver);
		}
	});

	test('끈 종류의 푸시만 해당 기기에서 막고 앱 내 알림은 남긴다', async () => {
		const collectorA = await pushCollector();
		const collectorB = await pushCollector();
		const deviceA = { endpoint: collectorA.endpoint, ...subscriptionKeys() };
		const deviceB = { endpoint: collectorB.endpoint, ...subscriptionKeys() };
		expect((await api('sw/register', deviceA, receiver)).status).toBe(200);
		expect((await api('sw/register', deviceB, receiver)).status).toBe(200);
		try {
			expect((await api('sw/update-registration', { endpoint: deviceA.endpoint, mutedNotificationTypes: ['renote'] }, receiver)).status).toBe(200);

			const note = await post(receiver, { text: '푸시 끄기 시험 원본' });
			const renote = await post(actor, { renoteId: note.id });
			await expect.poll(async () => {
				const list = (await api('i/notifications', {}, receiver)).body;
				return list.some(n => n.type === 'renote' && n.note.id === renote.id);
			}).toBe(true);

			const pushService = app.get(PushNotificationService);
			pushService.refreshCache(receiver.id);
			const renoteNotification = (await api('i/notifications', {}, receiver)).body.find(n => n.type === 'renote' && n.note.id === renote.id)!;
			await pushService.pushNotification(receiver.id, 'notification', renoteNotification as never);

			await expect.poll(() => collectorB.connections(), { timeout: 10_000 }).toBe(1);
			await new Promise(resolve => setTimeout(resolve, 1000));
			expect(collectorA.connections()).toBe(0);

			const mention = await post(actor, { text: `@${receiver.username} 맨션 시험` });
			await expect.poll(async () => {
				const list = (await api('i/notifications', {}, receiver)).body;
				return list.some(n => n.type === 'mention' && n.note.id === mention.id);
			}).toBe(true);
			const mentionNotification = (await api('i/notifications', {}, receiver)).body.find(n => n.type === 'mention' && n.note.id === mention.id)!;
			await pushService.pushNotification(receiver.id, 'notification', mentionNotification as never);

			await expect.poll(() => collectorA.connections(), { timeout: 10_000 }).toBe(1);
			await expect.poll(() => collectorB.connections(), { timeout: 10_000 }).toBe(2);
		} finally {
			await api('sw/unregister', deviceA, receiver);
			await api('sw/unregister', deviceB, receiver);
			await collectorA.close();
			await collectorB.close();
		}
	}, 30_000);

	test('수신 설정을 끄면 앱 내 알림과 푸시가 함께 사라지는 기존 동작은 유지된다', async () => {
		expect((await api('i/update', { notificationRecieveConfig: { renote: { type: 'never' } } }, receiver)).status).toBe(200);
		try {
			const note = await post(receiver, { text: '수신 끄기 시험 원본' });
			const renote = await post(actor, { renoteId: note.id });
			await new Promise(resolve => setTimeout(resolve, 2500));
			const list = (await api('i/notifications', {}, receiver)).body;
			expect(list.some(n => n.type === 'renote' && n.note.id === renote.id)).toBe(false);
		} finally {
			await api('i/update', { notificationRecieveConfig: {} }, receiver);
		}
	});
});
