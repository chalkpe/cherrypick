/*
 * SPDX-FileCopyrightText: noridev and cherrypick-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import type { MiMeta, NotesRepository } from '@/models/_.js';
import { MiNoteReaction } from '@/models/NoteReaction.js';
import { IdService } from '@/core/IdService.js';
import { QueryService } from '@/core/QueryService.js';
import { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import { Endpoint } from '@/server/api/endpoint-base.js';

const integer = { type: 'integer' } as const;
const ranking = { type: 'object', properties: { name: { type: 'string' }, count: integer } } as const;
const note = { type: 'object', ref: 'Note', nullable: true } as const;

export const meta = {
	tags: ['account'],
	requireCredential: true,
	kind: 'read:account',
	res: {
		type: 'object',
		properties: {
			available: { type: 'boolean' },
			asOf: { type: 'string', format: 'date-time' },
			stats: {
				type: 'object', nullable: true,
				properties: {
					notesCount: integer, activeDays: integer, longestStreak: integer,
					months: { type: 'array', items: integer },
					tag: { ...ranking, nullable: true },
					reactions: { type: 'array', items: ranking },
					mostRenoted: note, mostReacted: note,
				},
			},
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: { statusOnly: { type: 'boolean', default: false } },
	required: [],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> {
	constructor(
		@Inject(DI.meta)
		private serverSettings: MiMeta,
		@Inject(DI.notesRepository)
		private notesRepository: NotesRepository,
		private idService: IdService,
		private queryService: QueryService,
		private noteEntityService: NoteEntityService,
	) {
		super(meta, paramDef, async (ps, me) => {
			const now = new Date();
			const asOf = now.toISOString();
			const available = now.getUTCMonth() === 11 && now.getUTCDate() >= 10;
			if (!available || ps.statusOnly) return { available, asOf, stats: null };

			const start = Date.UTC(now.getUTCFullYear(), 0, 1);
			const publicNotes = this.notesRepository.createQueryBuilder('note')
				.innerJoin('note.user', 'user')
				.leftJoin('note.channel', 'channel')
				.where("note.visibility IN ('home', 'public')")
				.andWhere('note.localOnly = FALSE')
				.andWhere('user.isSuspended = FALSE')
				.andWhere('(note.channelId IS NULL OR (channel.isSensitive = FALSE AND channel.allowRenoteToExternal = TRUE))');
			this.queryService.generateNoteContentVisibilityQuery(publicNotes, null, true);
			this.queryService.generateBlockedUserQueryForNotes(publicNotes, me);

			const duringYear = (alias: string) => {
				const lower = this.idService.aidTimePrefix(start);
				const upper = this.idService.aidTimePrefix(now.getTime() + 1);
				if (lower && upper) return { sql: `${alias}.id >= :lower AND ${alias}.id < :upper`, params: { lower, upper } };
				return { sql: `${this.idService.timestampSql(alias + '.id')} BETWEEN :start AND :end`, params: { start, end: now.getTime() } };
			};
			const noteRange = duringYear('note');
			const own = publicNotes.clone().andWhere('note.userId = :id', { id: me.id })
				.andWhere(noteRange.sql, noteRange.params)
				.andWhere('(note.renoteId IS NULL OR note.text IS NOT NULL OR note.cw IS NOT NULL OR note.replyId IS NOT NULL OR note.hasPoll OR cardinality(note.fileIds) > 0)');

			const day = `(${this.idService.timestampSql('note.id')} / 86400000)`;
			const daily = await own.clone().select(day, 'day').addSelect('count(*)::int', 'count')
				.groupBy(day).orderBy(day, 'ASC').getRawMany<{ day: string; count: number }>();
			const months = Array<number>(12).fill(0);
			let previous = -2;
			let streak = 0;
			let longestStreak = 0;
			for (const row of daily) {
				const index = Number(row.day);
				months[new Date(index * 86400000).getUTCMonth()] += row.count;
				streak = previous + 1 === index ? streak + 1 : 1;
				longestStreak = Math.max(longestStreak, streak);
				previous = index;
			}
			const tag = await own.clone().select('unnest(note.tags)', 'name').addSelect('count(DISTINCT note.id)::int', 'count')
				.groupBy('unnest(note.tags)').orderBy('count', 'DESC').addOrderBy('name', 'ASC').limit(1)
				.getRawOne<{ name: string; count: number }>();
			const reactionRange = duringYear('reaction');
			const reactions = await publicNotes.clone().innerJoin(MiNoteReaction, 'reaction', 'reaction.noteId = note.id')
				.andWhere('reaction.userId = :id', { id: me.id }).andWhere(reactionRange.sql, reactionRange.params)
				.select('reaction.reaction', 'name').addSelect('count(*)::int', 'count')
				.groupBy('reaction.reaction').orderBy('count', 'DESC').addOrderBy('reaction.reaction', 'ASC')
				.limit(5).getRawMany<{ name: string; count: number }>();

			const representative = async (score: string) => {
				const candidate = await own.clone().andWhere(`${score} > 0`)
					.orderBy(score, 'DESC').addOrderBy('note.id', 'DESC').limit(1).getOne();
				if (!candidate) return null;
				const packed = await this.noteEntityService.pack(candidate, me, { detail: false });
				if (packed.isHidden) return null;
				packed.reactions = Object.fromEntries(Object.entries(packed.reactions).filter(([, count]) => count > 0));
				delete packed.myReaction;
				delete packed.deliveryTargets;
				return packed;
			};
			const mostRenoted = await representative('note.renoteCount');
			// While counter updates are buffered, reaction rows already reflect creations and cancellations.
			const reactionScore = this.serverSettings.enableReactionsBuffering
				? '(SELECT count(*) FROM note_reaction received WHERE received."noteId" = note.id)'
				: '(SELECT SUM(value::int) FROM jsonb_each_text(note.reactions))';
			const mostReacted = await representative(reactionScore);
			return { available, asOf, stats: {
				notesCount: months.reduce((a, b) => a + b, 0), months, activeDays: daily.length, longestStreak,
				tag: tag ?? null, reactions, mostRenoted, mostReacted,
			} };
		});
	}
}
