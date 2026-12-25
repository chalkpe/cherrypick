/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test, vi } from 'vitest';
import push from 'web-push';
import { PushNotificationService } from '@/core/PushNotificationService.js';

// 배달은 web-push가 요청을 만들고 PushNotificationService가 https로 보내는 구조라서, 요청 생성과 전송을 각각 대신한다.
vi.mock('web-push', () => ({
	default: {
		setVapidDetails: vi.fn(),
		generateRequestDetails: vi.fn((subscription: { endpoint: string }, payload: string) => ({ endpoint: subscription.endpoint, method: 'POST', headers: {}, body: payload })),
	},
}));
vi.mock('node:https', async importOriginal => {
	const { EventEmitter } = await import('node:events');
	const actual = await importOriginal<typeof import('node:https')>();
	return {
		...actual,
		request: vi.fn((_url: unknown, _options: unknown, onResponse: (res: { statusCode: number; destroy: () => void }) => void) => {
			const req = Object.assign(new EventEmitter(), { end: () => {} });
			req.end = () => onResponse({ statusCode: 201, destroy: () => {} });
			return req;
		}),
	};
});

function service(subscriptions: Record<string, unknown>[]) {
	return Object.assign(Object.create(PushNotificationService.prototype), {
		config: { url: 'https://local.test' },
		meta: { enableServiceWorker: true, swPublicKey: 'test-public-key', swPrivateKey: 'test-private-key' },
		subscriptionsCache: { fetch: vi.fn(async () => subscriptions) },
		httpRequestService: { getAgentForHttps: vi.fn() },
	}) as PushNotificationService;
}

function sentEndpoints() {
	return vi.mocked(push.generateRequestDetails).mock.calls.map(([subscription]) => subscription.endpoint);
}

describe('알림 종류별 기기 푸시 끄기', () => {
	test('끈 종류는 해당 구독에 푸시하지 않고 다른 구독에는 보낸다', async () => {
		const muted = { endpoint: 'https://push.example/a', auth: 'auth-a', publickey: 'key-a', mutedNotificationTypes: ['renote'] };
		const normal = { endpoint: 'https://push.example/b', auth: 'auth-b', publickey: 'key-b', mutedNotificationTypes: null };

		await service([muted, normal]).pushNotification('bob', 'notification', { id: 'notification', type: 'renote' } as never);

		expect(sentEndpoints()).toEqual(['https://push.example/b']);
	});

	test('끄기 목록이 없는 기존 구독은 모든 종류를 푸시한다', async () => {
		const legacy = { endpoint: 'https://push.example/legacy', auth: 'auth-l', publickey: 'key-l' };

		await service([legacy]).pushNotification('bob', 'notification', { id: 'notification', type: 'renote' } as never);

		expect(sentEndpoints()).toEqual(['https://push.example/legacy']);
	});

	test('끄지 않은 종류는 같은 구독에도 푸시한다', async () => {
		const muted = { endpoint: 'https://push.example/a', auth: 'auth-a', publickey: 'key-a', mutedNotificationTypes: ['renote'] };

		await service([muted]).pushNotification('bob', 'notification', { id: 'notification', type: 'mention' } as never);

		expect(sentEndpoints()).toEqual(['https://push.example/a']);
	});

	test('일반 알림 외의 푸시에는 종류별 끄기가 적용되지 않는다', async () => {
		const muted = { endpoint: 'https://push.example/a', auth: 'auth-a', publickey: 'key-a', mutedNotificationTypes: ['renote'], sendReadMessage: true };

		await service([muted]).pushNotification('bob', 'newChatMessage', { id: 'message', text: 'hello' } as never);
		await service([muted]).pushNotification('bob', 'readAllNotifications', undefined);

		expect(sentEndpoints()).toEqual(['https://push.example/a', 'https://push.example/a']);
	});
});
