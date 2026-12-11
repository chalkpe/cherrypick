/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import type { DataSource, Logger, QueryRunner } from 'typeorm';
import { GlobalModule } from '@/GlobalModule.js';
import { CoreModule } from '@/core/CoreModule.js';
import { SearchService } from '@/core/SearchService.js';
import { IdService } from '@/core/IdService.js';
import { DI } from '@/di-symbols.js';
import type { NotesRepository, UserProfilesRepository, UsersRepository, MiUser } from '@/models/_.js';

type Executed = { sql: string; mode: string | undefined; inTransaction: boolean };

// 실제 PostgreSQL에서 SearchService 검색을 실행하고, 실행된 문장과 트랜잭션 경계를 기록한다.
describe('SearchService 노트 검색의 JIT 설정', () => {
	let app: TestingModule;
	let db: DataSource;
	let service: SearchService;
	let notesRepository: NotesRepository;
	let usersRepository: UsersRepository;
	let userProfilesRepository: UserProfilesRepository;
	let idService: IdService;
	let user: MiUser;
	const executed: Executed[] = [];
	let originalLogger: Logger;
	let defaultJit: string;

	beforeAll(async () => {
		app = await Test.createTestingModule({ imports: [GlobalModule, CoreModule] }).compile();
		await app.init();
		db = app.get(DI.db);
		service = app.get(SearchService);
		notesRepository = app.get(DI.notesRepository);
		usersRepository = app.get(DI.usersRepository);
		userProfilesRepository = app.get(DI.userProfilesRepository);
		idService = app.get(IdService);

		[{ jit: defaultJit }] = await db.query('SHOW jit');

		const id = idService.gen();
		await usersRepository.insert({ id, username: `jit_${id}`, usernameLower: `jit_${id}`.toLowerCase() });
		await userProfilesRepository.insert({ userId: id });
		user = await usersRepository.findOneByOrFail({ id });
		await notesRepository.insert({
			id: idService.gen(),
			userId: id,
			userHost: null,
			text: 'jit-probe-keyword',
			visibility: 'public',
		});

		originalLogger = db.logger;
		const record = (sql: string, _parameters?: unknown[], queryRunner?: QueryRunner) => {
			executed.push({ sql, mode: queryRunner?.getReplicationMode(), inTransaction: queryRunner?.isTransactionActive === true });
		};
		db.logger = {
			logQuery: record,
			logQueryError: () => {},
			logQuerySlow: () => {},
			logSchemaBuild: () => {},
			logMigration: () => {},
			log: () => {},
		};
	});

	afterAll(async () => {
		db.logger = originalLogger;
		await notesRepository.createQueryBuilder().delete().execute();
		await userProfilesRepository.createQueryBuilder().delete().execute();
		await usersRepository.createQueryBuilder().delete().execute();
		await app.close();
	});

	const poolMax = () => (db.driver as unknown as { master: { options: { max: number } } }).master.options.max;
	const search = (me: MiUser | null) => service.searchNote('jit-probe-keyword', me, {}, { limit: 10 });

	for (const [name, me] of [['로그인 sqlLike 검색', () => user], ['방문자 검색', () => null]] as const) {
		test(`${name}: SET LOCAL jit = off 뒤 같은 트랜잭션에서 SELECT를 실행한다`, async () => {
			executed.length = 0;
			const notes = await search(me());
			expect(notes.map(n => n.text)).toEqual(['jit-probe-keyword']);

			const selects = executed.filter(e => /^\s*SELECT\b/i.test(e.sql) && e.sql.includes('"note"'));
			expect(selects.length).toBeGreaterThan(0);

			// 모든 노트 SELECT 앞에 같은 트랜잭션 안에서 SET LOCAL jit = off 가 실행돼야 한다.
			for (const select of selects) {
				const i = executed.indexOf(select);
				const before = executed.slice(0, i).map(e => e.sql.trim());
				const setIndex = before.lastIndexOf('SET LOCAL jit = off');
				expect(setIndex).toBeGreaterThanOrEqual(0);
				expect(before.slice(0, setIndex).includes('START TRANSACTION')).toBe(true);
				expect(before.slice(setIndex + 1).some(s => /COMMIT|ROLLBACK/.test(s))).toBe(false);
				expect(select.inTransaction).toBe(true);
			}
			// 기존 getMany()와 같은 읽기 모드의 연결을 쓴다.
			expect(selects.every(s => s.mode === db.defaultReplicationModeForReads())).toBe(true);
			expect(executed.at(-1)?.sql.trim()).toBe('COMMIT');
		});
	}

	test('검색 뒤 같은 풀의 다른 쿼리는 세션 기본 JIT 설정을 유지한다', async ({ skip }) => {
		// 기본값이 off인 서버에서는 설정이 새도 구별할 수 없으므로 의미가 없다.
		if (defaultJit !== 'on') {
			console.info(`세션 기본 jit=${defaultJit}라 누수 시험을 건너뜀`);
			skip();
		}
		await search(user);
		await search(null);
		// 풀의 모든 연결에서 확인하도록 풀 최대치만큼 동시에 읽는다.
		const results = await Promise.all(Array.from({ length: poolMax() }, () => db.query('SELECT pg_sleep(0.05), current_setting(\'jit\') AS jit')));
		expect(results.every(([r]) => r.jit === defaultJit)).toBe(true);
	});

	test('검색 쿼리가 실패해도 트랜잭션이 남지 않고 연결이 반환된다', async () => {
		// 존재하지 않는 컬럼 참조로 SELECT 실패를 만든다.
		const broken = notesRepository.createQueryBuilder('note').where('note.noSuchColumn = 1');
		await expect((service as unknown as { getManyWithoutJit: (q: unknown) => Promise<unknown> }).getManyWithoutJit(broken)).rejects.toThrow();

		// 빌려 간 연결이 모두 풀로 돌아왔는지 풀 상태를 직접 본다.
		const pool = (db.driver as unknown as { master: { totalCount: number; idleCount: number } }).master;
		expect(pool.totalCount - pool.idleCount).toBe(0);
		// 풀 최대치만큼 동시에 쿼리해도 막히지 않고, 모든 연결이 세션 기본 JIT 설정이다.
		const results = await Promise.all(Array.from({ length: poolMax() }, () => db.query('SELECT pg_sleep(0.05), current_setting(\'jit\') AS jit')));
		expect(results.every(([r]) => r.jit === defaultJit)).toBe(true);
		const [{ leftover }] = await db.query('SELECT count(*)::int AS leftover FROM pg_stat_activity WHERE datname = current_database() AND state LIKE \'idle in transaction%\'');
		expect(leftover).toBe(0);
	});
});
