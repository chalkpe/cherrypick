/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test } from 'vitest';
import type { DataSource } from 'typeorm';
import { loadConfig } from '@/config.js';
import type { Config } from '@/config.js';
import { createPostgresDataSource } from '@/postgres.js';

// The setting only takes effect when the server accepts it at connection time, so this uses the real PostgreSQL.
describe('createPostgresDataSource JIT', () => {
	let dataSource: DataSource | undefined;

	async function showJit(extra?: Record<string, unknown>): Promise<string> {
		const base = loadConfig();
		const config: Config = { ...base, db: { ...base.db, extra }, dbReplications: false };
		dataSource = createPostgresDataSource(config);
		await dataSource.initialize();
		const [{ jit }] = await dataSource.query('SHOW jit') as { jit: string }[];
		return jit;
	}

	afterEach(async () => {
		if (dataSource?.isInitialized) await dataSource.destroy();
		dataSource = undefined;
	});

	test('sessions have JIT turned off by default', async () => {
		expect(await showJit()).toBe('off');
	});

	test('options given in db.extra take precedence', async () => {
		expect(await showJit({ options: '-c jit=on' })).toBe('on');
	});
});
