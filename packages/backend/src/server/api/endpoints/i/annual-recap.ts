/*
 * SPDX-FileCopyrightText: noridev and cherrypick-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { Brackets } from 'typeorm';
import type { SelectQueryBuilder } from 'typeorm';
import { DI } from '@/di-symbols.js';
import type { MiMeta, MiNote, NotesRepository } from '@/models/_.js';
import { MiNoteReaction } from '@/models/NoteReaction.js';
import { IdService } from '@/core/IdService.js';
import { ReactionsBufferingService } from '@/core/ReactionsBufferingService.js';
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
	properties: {
		statusOnly: { type: 'boolean', default: false },
		includeFollowers: { type: 'boolean', default: false },
	},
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
		private reactionsBufferingService: ReactionsBufferingService,
		private noteEntityService: NoteEntityService,
	) {
		super(meta, paramDef, async (ps, me) => {
			const now = new Date();
			const asOf = now.toISOString();
			const available = now.getUTCMonth() === 11 && now.getUTCDate() >= 10;
			if (!available || ps.statusOnly) return { available, asOf, stats: null };

			const start = Date.UTC(now.getUTCFullYear(), 0, 1);
			const baseNotes = this.notesRepository.createQueryBuilder('note')
				.innerJoin('note.user', 'user')
				.leftJoin('note.channel', 'channel')
				.where(`jsonb_typeof(note."deliveryTargets"->'hosts') IS DISTINCT FROM 'array'`)
				.andWhere('user.isSuspended = FALSE')
				.andWhere('(note.channelId IS NULL OR (channel.isSensitive = FALSE AND channel.allowRenoteToExternal = TRUE))');
			// 작성자의 시간 기준 숨김·팔로워 공개 전환만 적용한다. 0 이하 설정은 현재 기준 상대값(초), 양수는 절대 시각(초)이다.
			// 로그인 필요와 방문자 열람 제한은 로그인한 본인의 공개 집계에는 적용하지 않는다.
			const timestamp = this.idService.timestampSql('note.id');
			const allowsByAge = (setting: string) => new Brackets(qb => qb
				.where(`${setting} IS NULL`)
				.orWhere(`${timestamp} > CASE WHEN ${setting} <= 0 THEN CAST(:recapNow AS bigint) ELSE 0 END + CAST(${setting} AS bigint) * 1000`));
			baseNotes
				.andWhere(allowsByAge('user.makeNotesHiddenBefore'))
				.andWhere(allowsByAge('user.makeNotesFollowersOnlyBefore'))
				.setParameter('recapNow', now.getTime());
			this.queryService.generateBlockedUserQueryForNotes(baseNotes, me);

			const publicNotes = baseNotes.clone()
				.andWhere("note.visibility IN ('home', 'public')")
				.andWhere('note.localOnly = FALSE');

			const duringYear = (alias: string) => {
				const lower = this.idService.aidTimePrefix(start);
				const upper = this.idService.aidTimePrefix(now.getTime() + 1);
				if (lower && upper) return { sql: `${alias}.id >= :${alias}Lower AND ${alias}.id < :${alias}Upper`, params: { [`${alias}Lower`]: lower, [`${alias}Upper`]: upper } };
				return { sql: `${this.idService.timestampSql(alias + '.id')} BETWEEN :${alias}Start AND :${alias}End`, params: { [`${alias}Start`]: start, [`${alias}End`]: now.getTime() } };
			};
			const noteRange = duringYear('note');
			const ownCriteria = (qb: SelectQueryBuilder<MiNote>) => qb
				.andWhere('note.userId = :ownUserId', { ownUserId: me.id })
				.andWhere(noteRange.sql, noteRange.params)
				.andWhere('(note.renoteId IS NULL OR note.text IS NOT NULL OR note.cw IS NOT NULL OR note.replyId IS NOT NULL OR note.hasPoll OR note.hasEvent OR cardinality(note.fileIds) > 0)');
			const own = ownCriteria(baseNotes.clone()
				.andWhere("note.visibility IN ('home', 'public', 'followers')"));
			const highlightPool = ps.includeFollowers
				? own
				: ownCriteria(publicNotes.clone());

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
			const tag = await highlightPool.clone().select('unnest(note.tags)', 'name').addSelect('count(DISTINCT note.id)::int', 'count')
				.groupBy('unnest(note.tags)').orderBy('count', 'DESC').addOrderBy('name', 'ASC').limit(1)
				.getRawOne<{ name: string; count: number }>();
			const reactionRange = duringYear('reaction');
			const reactionQuery = publicNotes.clone().innerJoin(MiNoteReaction, 'reaction', 'reaction.noteId = note.id')
				.andWhere('reaction.userId = :reactionUserId', { reactionUserId: me.id }).andWhere(reactionRange.sql, reactionRange.params)
				.leftJoin('note.reply', 'reply').leftJoin('reply.user', 'replyUser')
				.leftJoin('note.renote', 'renote').leftJoin('renote.user', 'renoteUser');
			this.queryService.generateBlockedHostQueryForNote(reactionQuery);
			this.queryService.generateSuspendedUserQueryForNote(reactionQuery);
			const reactions = await reactionQuery.select('reaction.reaction', 'name').addSelect('count(*)::int', 'count')
				.groupBy('reaction.reaction').orderBy('count', 'DESC').addOrderBy('reaction.reaction', 'ASC')
				.limit(5).getRawMany<{ name: string; count: number }>();

			const pack = async (candidate: MiNote | null) => {
				if (!candidate) return null;
				// Every remaining target setting is unrestricted, including legacy empty objects.
				candidate.deliveryTargets = null;
				const packed = await this.noteEntityService.pack(candidate, me, { detail: false });
				if (packed.isHidden) return null;
				if (candidate.hasPoll) packed.poll = await this.noteEntityService.populatePoll(candidate, null);
				if (candidate.hasEvent) packed.event = await this.noteEntityService.populateEvent(candidate);
				delete packed.myReaction;
				delete packed.deliveryTargets;
				return packed;
			};
			const highest = (score: string) => highlightPool.clone().andWhere(`${score} > 0`)
				.orderBy(score, 'DESC').addOrderBy('note.id', 'DESC').limit(1).getOne();
			const mostRenoted = await pack(await highest('note.renoteCount'));
			const mostReactedCandidate = async () => {
				if (!this.serverSettings.enableReactionsBuffering) {
					return highest('(SELECT SUM(value::int) FROM jsonb_each_text(note.reactions) WHERE value::int > 0)');
				}
				let bestId: string | undefined;
				let bestCount = 0;
				let before: string | undefined;
				for (;;) {
					const query = highlightPool.clone().select(['note.id', 'note.reactions']).orderBy('note.id', 'DESC').limit(256);
					if (before) query.andWhere('note.id < :before', { before });
					const candidates = await query.getMany();
					if (!candidates.length) break;
					const buffer = await this.reactionsBufferingService.getMany(candidates.map(n => n.id));
					for (const candidate of candidates) {
						const counts = this.reactionsBufferingService.mergeReactions(candidate.reactions, buffer.get(candidate.id)!.deltas);
						const count = Object.values(counts).reduce((sum, n) => sum + Math.max(0, n), 0);
						if (count > bestCount) {
							bestId = candidate.id;
							bestCount = count;
						}
					}
					if (candidates.length < 256) break;
					before = candidates[candidates.length - 1].id;
				}
				return bestId ? highlightPool.clone().andWhere('note.id = :bestId', { bestId }).getOne() : null;
			};
			const mostReacted = await pack(await mostReactedCandidate());
			return { available, asOf, stats: {
				notesCount: months.reduce((a, b) => a + b, 0), months, activeDays: daily.length, longestStreak,
				tag: tag ?? null, reactions, mostRenoted, mostReacted,
			} };
		});
	}
}
