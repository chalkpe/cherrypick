/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

const isConcurrentIndexMigrationEnabled = process.env.CHERRYPICK_MIGRATION_CREATE_INDEX_CONCURRENTLY === '1';

const indexName = 'IDX_note_cw_pgroonga';

// PGroonga 확장이 설치된 DB에서만 note.cw 전문 검색 인덱스를 만든다.
// 확장이 없는 PostgreSQL(기본 설치, Meilisearch 사용 등)에서는 아무 일도 하지 않는다.
export class NoteCwPgroongaIndex1796215700775 {
	name = 'NoteCwPgroongaIndex1796215700775';
	transaction = isConcurrentIndexMigrationEnabled ? false : undefined;

	async up(queryRunner) {
		const extension = await queryRunner.query(`SELECT 1 FROM pg_extension WHERE extname = 'pgroonga'`);
		if (extension.length === 0) return;

		// 운영자가 만든 인덱스라도 note.cw 전체에 대한 유효한 &@~ 지원 인덱스면 재사용한다.
		const reusable = await queryRunner.query(
			`SELECT 1
			 FROM pg_index x
			 INNER JOIN pg_class i ON i.oid = x.indexrelid
			 INNER JOIN pg_class t ON t.oid = x.indrelid
			 INNER JOIN pg_am am ON am.oid = i.relam
			 INNER JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = x.indkey[0]
			 INNER JOIN pg_opclass oc ON oc.oid = x.indclass[0]
			 WHERE t.relname = 'note' AND t.relnamespace = current_schema()::regnamespace
			   AND am.amname = 'pgroonga' AND a.attname = 'cw'
			   AND x.indisvalid AND x.indnkeyatts = 1 AND x.indpred IS NULL AND x.indexprs IS NULL
			   AND EXISTS (
			     SELECT 1 FROM pg_amop ao INNER JOIN pg_operator o ON o.oid = ao.amopopr
			     WHERE ao.amopfamily = oc.opcfamily AND o.oprname = '&@~')`,
		);
		if (reusable.length > 0) return;

		// 중단되어 남은 이 마이그레이션의 인덱스만 정리하고 다시 만든다.
		await queryRunner.query(`DROP INDEX IF EXISTS "${indexName}"`);

		// varchar 기본 연산자 클래스는 &@~ 를 지원하지 않아 전문 검색용 클래스를 지정한다.
		const concurrently = isConcurrentIndexMigrationEnabled ? 'CONCURRENTLY' : '';
		await queryRunner.query(`CREATE INDEX ${concurrently} "${indexName}" ON "note" USING pgroonga ("cw" pgroonga_varchar_full_text_search_ops_v2)`);
	}

	async down(queryRunner) {
		const concurrently = isConcurrentIndexMigrationEnabled ? 'CONCURRENTLY' : '';
		await queryRunner.query(`DROP INDEX ${concurrently} IF EXISTS "${indexName}"`);
	}
}
