/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { GlobalModule } from '@/GlobalModule.js';
import { CoreModule } from '@/core/CoreModule.js';
import { FederatedInstanceService } from '@/core/FederatedInstanceService.js';
import { DI } from '@/di-symbols.js';
import type { InstancesRepository } from '@/models/_.js';

describe('FederatedInstanceService', () => {
	const host = 'concurrent-register.test';

	let app: TestingModule;
	let service: FederatedInstanceService;
	let instancesRepository: InstancesRepository;

	beforeAll(async () => {
		app = await Test.createTestingModule({
			imports: [GlobalModule, CoreModule],
		}).compile();
		app.enableShutdownHooks();

		service = app.get<FederatedInstanceService>(FederatedInstanceService);
		instancesRepository = app.get<InstancesRepository>(DI.instancesRepository);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await instancesRepository.delete({ host });
		await service.federatedInstanceCache.delete(host);
	});

	afterAll(async () => {
		await app.close();
	});

	test('동시에 처음 등록해도 모두 같은 행을 돌려준다', async () => {
		const concurrency = 8;
		await service.federatedInstanceCache.delete(host);

		// 모든 호출이 행이 없다는 조회 결과를 받은 뒤에야 삽입으로 넘어가게 막는다.
		let arrived = 0;
		let releaseBarrier!: () => void;
		const barrier = new Promise<void>((resolve) => {
			releaseBarrier = resolve;
		});
		const originalFindOneBy = instancesRepository.findOneBy.bind(instancesRepository);
		vi.spyOn(instancesRepository, 'findOneBy').mockImplementation(async (where) => {
			const found = await originalFindOneBy(where);
			arrived++;
			if (arrived === concurrency) releaseBarrier();
			await barrier;
			return found;
		});

		const results = await Promise.all(Array.from({ length: concurrency }, () => service.fetchOrRegister(host)));

		const rows = await instancesRepository.findBy({ host });
		expect(arrived).toBe(concurrency);
		expect(rows).toHaveLength(1);
		for (const result of results) {
			expect(result.id).toBe(rows[0].id);
		}
	});
});
