/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import Xev from 'xev';
import * as osUtils from 'os-utils';
import { bindThis } from '@/decorators.js';
import { MiMeta } from '@/models/_.js';
import { DI } from '@/di-symbols.js';
import type * as Redis from 'ioredis';
import type { GlobalEvents } from '@/core/GlobalEventService.js';
import type { OnApplicationShutdown } from '@nestjs/common';

const ev = new Xev();

const interval = 2000;

const roundCpu = (num: number) => Math.round(num * 1000) / 1000;
const round = (num: number) => Math.round(num * 10) / 10;

@Injectable()
export class ServerStatsService implements OnApplicationShutdown {
	private intervalId: NodeJS.Timeout | null = null;
	private log = [] as any[];

	// start()가 불린 프로세스만 설정 변경에 반응한다 (테스트·noDaemons·작업 큐 프로세스는 시작하지 않는다)
	private activated = false;

	constructor(
		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.redisForSub)
		private redisForSub: Redis.Redis,
	) {
	}

	@bindThis
	private onRequestServerStatsLog(x: { id: string; length: number }): void {
		ev.emit(`serverStatsLog:${x.id}`, this.log.slice(0, x.length));
	}

	@bindThis
	private async onMessage(_: string, data: string): Promise<void> {
		const obj = JSON.parse(data);

		if (obj.channel === 'internal') {
			const { type, body } = obj.message as GlobalEvents['internal']['payload'];
			if (type === 'metaUpdated') {
				if (body.after.enableServerMachineStats) {
					this.run();
				} else {
					this.stop();
				}
			}
		}
	}

	/**
	 * Report server stats regularly.
	 * 부팅 때 한 번 부르며, 이후 설정 변경(metaUpdated)에 따라 스스로 켜고 끈다
	 */
	@bindThis
	public async start(): Promise<void> {
		if (!this.activated) {
			this.activated = true;
			this.redisForSub.on('message', this.onMessage);
		}

		if (!this.meta.enableServerMachineStats) return;

		this.run();
	}

	@bindThis
	private run(): void {
		// 이미 돌고 있으면 주기와 수신기를 더 만들지 않는다
		if (this.intervalId) return;

		this.log = [];
		ev.on('requestServerStatsLog', this.onRequestServerStatsLog);

		const tick = async () => {
			const cpu = await cpuUsage();
			const memStats = await mem();
			const netStats = await net();
			const fsStats = await fs();

			const stats = {
				cpu: roundCpu(cpu),
				mem: {
					used: round(memStats.total - memStats.available),
					active: round(memStats.active),
				},
				net: {
					rx: round(Math.max(0, netStats.rx_sec)),
					tx: round(Math.max(0, netStats.tx_sec)),
				},
				fs: {
					r: round(Math.max(0, fsStats.rIO_sec ?? 0)),
					w: round(Math.max(0, fsStats.wIO_sec ?? 0)),
				},
			};
			ev.emit('serverStats', stats);
			this.log.unshift(stats);
			if (this.log.length > 200) this.log.pop();
		};

		tick();

		this.intervalId = setInterval(tick, interval);
	}

	@bindThis
	private stop(): void {
		if (this.intervalId) {
			clearInterval(this.intervalId);
			this.intervalId = null;
		}
		ev.off('requestServerStatsLog', this.onRequestServerStatsLog);
	}

	@bindThis
	public dispose(): void {
		this.activated = false;
		this.redisForSub.off('message', this.onMessage);
		this.stop();
	}

	@bindThis
	public onApplicationShutdown(signal?: string | undefined): void {
		this.dispose();
	}
}

// CPU STAT
function cpuUsage(): Promise<number> {
	return new Promise((res, rej) => {
		osUtils.cpuUsage((cpuUsage) => {
			res(cpuUsage);
		});
	});
}

// MEMORY STAT
async function mem() {
	const si = await import('systeminformation');
	const data = await si.mem();
	return data;
}

// NETWORK STAT
async function net() {
	const si = await import('systeminformation');
	const iface = await si.networkInterfaceDefault();
	const data = await si.networkStats(iface);
	return data[0];
}

// FS STAT
async function fs() {
	const si = await import('systeminformation');
	return await si.disksIO().catch(() => ({ rIO_sec: 0, wIO_sec: 0 }));
}
