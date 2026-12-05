/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { GlobalModule } from '@/GlobalModule.js';
import { CoreModule } from '@/core/CoreModule.js';
import { FederatedInstanceService } from '@/core/FederatedInstanceService.js';
import { DI } from '@/di-symbols.js';
import type { InstancesRepository } from '@/models/_.js';

describe('FederatedInstanceService', () => {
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
		await instancesRepository.delete({ host: 'concurrent-register.test' });
		await service.federatedInstanceCache.delete('concurrent-register.test');
	});

	afterAll(async () => {
		await app.close();
	});

	test('동시에 처음 등록해도 모두 같은 행을 돌려준다', async () => {
		const host = 'concurrent-register.test';
		await service.federatedInstanceCache.delete(host);

		const results = await Promise.all(Array.from({ length: 8 }, () => service.fetchOrRegister(host)));

		const rows = await instancesRepository.findBy({ host });
		expect(rows).toHaveLength(1);
		for (const result of results) {
			expect(result.id).toBe(rows[0].id);
		}
	});
});
