/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, test, expect, vi } from 'vitest';
import type { MiMeta } from '@/models/_.js';
import type * as Redis from 'ioredis';

const { ev } = await vi.hoisted(async () => {
	const { EventEmitter } = await import('node:events');
	return { ev: new EventEmitter() };
});

vi.mock('xev', () => ({ default: class { constructor() { return ev; } } }));
vi.mock('systeminformation/mem', () => ({ mem: async () => ({ total: 100, available: 50, active: 10 }) }));
vi.mock('systeminformation/network-interface-default', () => ({ networkInterfaceDefault: async () => 'eth0' }));
vi.mock('systeminformation/network-stats', () => ({ networkStats: async () => [{ rx_sec: 1, tx_sec: 1 }] }));
vi.mock('systeminformation/disks-io', () => ({ disksIO: async () => ({ rIO_sec: 1, wIO_sec: 1 }) }));

import { ServerStatsService } from '@/daemons/ServerStatsService.js';

describe('ServerStatsService', () => {
	let redisForSub: EventEmitter;
	let meta: MiMeta;

	function metaUpdated(after: Partial<MiMeta>) {
		redisForSub.emit('message', 'internal', JSON.stringify({
			channel: 'internal',
			message: { type: 'metaUpdated', body: { after: { ...meta, ...after } } },
		}));
	}

	function createService(enabled: boolean) {
		meta = { enableServerMachineStats: enabled } as MiMeta;
		return new ServerStatsService(meta, redisForSub as unknown as Redis.Redis);
	}

	// 첫 측정이 CPU 사용률 표본(1초 대기)을 위해 잡는 타이머를 끝내서, 남은 타이머가 갱신 주기만 되게 한다
	async function settleFirstSample() {
		await vi.advanceTimersByTimeAsync(1000);
	}

	beforeEach(() => {
		vi.useFakeTimers();
		ev.removeAllListeners();
		redisForSub = new EventEmitter();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test('시작 때 설정이 꺼져 있으면 주기를 만들지 않는다', async () => {
		const service = createService(false);
		await service.start();

		expect(vi.getTimerCount()).toBe(0);
		expect(ev.listenerCount('requestServerStatsLog')).toBe(0);
		service.dispose();
	});

	test('start()를 여러 번 불러도 주기와 수신기가 하나만 남는다', async () => {
		const service = createService(true);
		await service.start();
		await service.start();
		await service.start();
		await settleFirstSample();

		expect(vi.getTimerCount()).toBe(1);
		expect(ev.listenerCount('requestServerStatsLog')).toBe(1);
		service.dispose();
	});

	test('dispose()가 주기와 수신기를 모두 정리한다', async () => {
		const service = createService(true);
		await service.start();
		await settleFirstSample();
		service.dispose();

		expect(vi.getTimerCount()).toBe(0);
		expect(ev.listenerCount('requestServerStatsLog')).toBe(0);
		expect(redisForSub.listenerCount('message')).toBe(0);
	});

	test('시작한 인스턴스가 설정 변경으로 꺼지고 다시 켜진다', async () => {
		const service = createService(true);
		await service.start();
		await settleFirstSample();

		metaUpdated({ enableServerMachineStats: false });
		expect(vi.getTimerCount()).toBe(0);
		expect(ev.listenerCount('requestServerStatsLog')).toBe(0);

		metaUpdated({ enableServerMachineStats: true });
		await settleFirstSample();
		expect(vi.getTimerCount()).toBe(1);
		expect(ev.listenerCount('requestServerStatsLog')).toBe(1);
		service.dispose();
	});

	test('켜기를 반복해도 주기가 하나다', async () => {
		const service = createService(false);
		await service.start();

		metaUpdated({ enableServerMachineStats: true });
		metaUpdated({ enableServerMachineStats: true });
		metaUpdated({ enableServerMachineStats: true });
		await settleFirstSample();

		expect(vi.getTimerCount()).toBe(1);
		expect(ev.listenerCount('requestServerStatsLog')).toBe(1);
		service.dispose();
	});

	test('다른 설정만 바뀌면 켜진 통계도 꺼진 통계도 그대로다', async () => {
		const on = createService(true);
		await on.start();
		await settleFirstSample();
		metaUpdated({ name: 'other' } as Partial<MiMeta>);
		expect(vi.getTimerCount()).toBe(1);
		on.dispose();

		const off = createService(false);
		await off.start();
		metaUpdated({ name: 'other' } as Partial<MiMeta>);
		expect(vi.getTimerCount()).toBe(0);
		off.dispose();
	});

	test('start()를 부르지 않은 인스턴스는 설정 변경으로도 시작하지 않는다', async () => {
		const service = createService(false);

		metaUpdated({ enableServerMachineStats: true });

		expect(vi.getTimerCount()).toBe(0);
		expect(ev.listenerCount('requestServerStatsLog')).toBe(0);
		service.dispose();
	});

	test('dispose() 뒤에는 설정 변경에 반응하지 않는다', async () => {
		const service = createService(false);
		await service.start();
		service.dispose();

		metaUpdated({ enableServerMachineStats: true });

		expect(vi.getTimerCount()).toBe(0);
	});
});
