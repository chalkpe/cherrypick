/*
 * SPDX-FileCopyrightText: noridev and cherrypick-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { note as sdkNote } from 'cherrypick-js';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { GlobalModule } from '@/GlobalModule.js';
import { CoreModule } from '@/core/CoreModule.js';
import { ReactionsBufferingService } from '@/core/ReactionsBufferingService.js';
import { DI } from '@/di-symbols.js';
import { MiNote, MiUser, MiChannel, MiNoteReaction, MiEvent, MiPoll, MiPollVote, type MiMeta } from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import { genAidx } from '@/misc/id/aidx.js';
import AnnualRecap from '@/server/api/endpoints/i/annual-recap.js';
import { api, initTestDb, signup } from '../utils.js';

describe('i/annual-recap', () => {
	let app: TestingModule;
	let db: Awaited<ReturnType<typeof initTestDb>>;
	let owner: MiLocalUser;
	let endpoint: AnnualRecap;
	const id = (date: string) => genAidx(Date.parse(date));
	beforeAll(async () => {
		const account = await signup({ username: 'recap' });
		expect((await api('admin/update-meta', { ugcVisibilityForVisitor: 'none' }, account)).status).toBe(204);
		db = await initTestDb(true);
		app = await Test.createTestingModule({ imports: [GlobalModule, CoreModule], providers: [AnnualRecap] })
			.overrideProvider(DI.db).useValue(db).compile();
		await app.init();
		owner = await db.getRepository(MiUser).findOneByOrFail({ id: account.id }) as MiLocalUser;
		endpoint = app.get(AnnualRecap);
	});
	afterAll(async () => {
		await app?.close();
		if (db?.isInitialized) await db.destroy();
	});

	test('requires authentication', async () => {
		expect((await api('i/annual-recap', {})).status).toBe(401);
	});

	test('uses UTC season boundaries', async () => {
		try {
			for (const [date, available] of [
				['2024-12-09T23:59:59.999Z', false], ['2024-12-10T00:00:00Z', true],
				['2024-12-31T23:59:59.999Z', true], ['2025-01-01T00:00:00Z', false],
			] as const) {
				vi.setSystemTime(new Date(date));
				expect(await endpoint.exec({ statusOnly: true }, owner, null, null)).toMatchObject({ available, stats: null });
			}
		} finally {
			vi.useRealTimers();
		}
	});

	test('uses shareable delivery targets and packed counts for poll-only quotes', async () => {
		const notes = db.getRepository(MiNote);
		const save = (data: Partial<MiNote>) => notes.save({
			id: id('2022-02-01'), userId: owner.id, visibility: 'public', text: 'note', ...data,
		});
		const original = await save({ deliveryTargets: null });
		const event = await save({ hasEvent: true, reactions: { '👍': 2 }, renoteCount: 1 });
		expect(event.deliveryTargets).toEqual({});
		await db.getRepository(MiEvent).save({ noteId: event.id, userId: owner.id, noteVisibility: 'public',
			title: 'Picnic', start: new Date('2022-03-01') });
		const quote = await save({ text: null, renoteId: original.id, hasPoll: true, reactions: { '👍': 2, '😆': -5 } });
		await db.getRepository(MiPoll).save({ noteId: quote.id, userId: owner.id, noteVisibility: 'public',
			multiple: false, choices: ['A', 'B'], votes: [1, 0] });
		for (const mode of ['include', 'exclude'] as const) {
			await save({ deliveryTargets: { mode, hosts: ['example.org'] }, renoteCount: 10 });
			await save({ deliveryTargets: { mode, hosts: [] }, renoteCount: 10 });
		}
		await db.getRepository(MiPollVote).save({ id: id('2022-03-02'), userId: owner.id, noteId: quote.id, choice: 0 });
		const settings = app.get<MiMeta>(DI.meta);
		const buffering = settings.enableReactionsBuffering;
		const blockedHosts = settings.blockedHosts;
		const suspended = await signup({ username: 'recapsuspended' });
		await db.getRepository(MiUser).update(suspended.id, { isSuspended: true });
		const parent = await save({ userId: suspended.id });
		const related = await save({ replyId: parent.id, replyUserId: suspended.id });
		const blocked = await save({ renoteId: original.id, renoteUserId: owner.id, renoteUserHost: 'blocked.example' });
		for (const target of [related, blocked]) {
			await db.getRepository(MiNoteReaction).save({ id: id('2022-03-01'), userId: owner.id, noteId: target.id, reaction: '😆' });
		}
		try {
			vi.setSystemTime(new Date('2022-12-10'));
			settings.enableReactionsBuffering = true;
			settings.blockedHosts = ['blocked.example'];
			await app.get(ReactionsBufferingService).create(quote.id, owner.id, '👍', []);
			const { stats } = await endpoint.exec({}, owner, null, null);
			expect(stats.notesCount).toBe(5);
			expect(stats.reactions).toEqual([]);
			expect(stats.mostRenoted).toMatchObject({ id: event.id, event: { title: 'Picnic' } });
			expect(stats.mostReacted).toMatchObject({ id: quote.id, reactionCount: 3, poll: { choices: [
				{ text: 'A', votes: 1, isVoted: false }, { text: 'B', votes: 0, isVoted: false },
			] } });
			expect(stats.mostReacted.renote).toBeUndefined();
			expect(sdkNote.isPureRenote(stats.mostReacted)).toBe(false);
		} finally {
			settings.blockedHosts = blockedHosts;
			settings.enableReactionsBuffering = buffering;
			vi.useRealTimers();
		}
	});

	test('counts shareable activity and ranks remaining reactions by their own date', async () => {
		const notes = db.getRepository(MiNote);
		const channels = db.getRepository(MiChannel);
		const reactions = db.getRepository(MiNoteReaction);
		const channel = await channels.save({ id: id('2023-02-01'), name: 'sensitive', isSensitive: true, allowRenoteToExternal: true });
		const restricted = await channels.save({ id: id('2023-02-01'), name: 'restricted', allowRenoteToExternal: false });
		const save = (date: string, data: Partial<MiNote> = {}) => notes.save({
			id: id(date), userId: owner.id, text: 'note', visibility: 'public', deliveryTargets: null, ...data,
		});
		const old = await save('2023-12-31T23:59:59.999Z');
		const first = await save('2024-01-01', { tags: ['a', 'b'], reactions: { '👍': 2 } });
		await save('2024-01-02', { replyId: old.id, tags: ['b', 'a'], visibility: 'home', renoteCount: 3 });
		const last = await save('2024-03-01', { renoteId: old.id, renoteCount: 3 });
		const hidden = await save('2024-01-03', { visibility: 'followers', renoteCount: 99 });
		for (const data of [{ visibility: 'specified' }, { localOnly: true }, { channelId: channel.id }, { channelId: restricted.id }, { text: null, renoteId: first.id }] as const) {
			await save('2024-01-03', data);
		}
		await reactions.save([
			{ id: id('2024-01-01'), userId: owner.id, noteId: old.id, reaction: ':wave@a.test:' },
			{ id: id('2024-01-02'), userId: owner.id, noteId: first.id, reaction: ':wave@b.test:' },
			{ id: id('2024-01-03'), userId: owner.id, noteId: hidden.id, reaction: '😆' },
			{ id: id('2023-12-31'), userId: owner.id, noteId: last.id, reaction: '❤️' },
		]);
		try {
			vi.setSystemTime(new Date('2024-12-10T00:00:00Z'));
			const { stats } = await endpoint.exec({}, owner, null, null);
			expect(stats).toMatchObject({
				notesCount: 5, longestStreak: 3, activeDays: 4, months: [4, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
				tag: { name: 'a', count: 2 }, mostRenoted: { id: last.id, renoteCount: 3 }, mostReacted: { id: first.id },
				reactions: [{ name: ':wave@a.test:', count: 1 }, { name: ':wave@b.test:', count: 1 }],
			});
			expect(stats.mostRenoted.renote).toBeUndefined();
			await reactions.delete({ userId: owner.id, noteId: old.id });
			expect((await endpoint.exec({}, owner, null, null)).stats.reactions).toHaveLength(1);
			for (const name of ['f', 'e', 'd', 'c', 'b', 'a']) {
				const target = await save('2023-12-31');
				await reactions.save({ id: id('2024-03-03'), userId: owner.id, noteId: target.id, reaction: ':' + name + '@example.test:' });
			}
			expect((await endpoint.exec({}, owner, null, null)).stats.reactions).toEqual(
				['a', 'b', 'c', 'd', 'e'].map(name => ({ name: ':' + name + '@example.test:', count: 1 })),
			);
			await db.getRepository(MiUser).update(owner.id, { makeNotesFollowersOnlyBefore: Date.parse('2024-01-02') / 1000 });
			expect((await endpoint.exec({}, owner, null, null)).stats).toMatchObject({
				notesCount: 3, mostReacted: null, reactions: [], tag: null,
			});
			await db.getRepository(MiUser).update(owner.id, { makeNotesHiddenBefore: Date.parse('2024-03-01') / 1000 });
			expect((await endpoint.exec({}, owner, null, null)).stats.notesCount).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	test('counts own notes of an account that requires sign-in to view contents', async () => {
		const account = await signup({ username: 'recapsignin' });
		await db.getRepository(MiUser).update(account.id, { requireSigninToViewContents: true });
		const me = await db.getRepository(MiUser).findOneByOrFail({ id: account.id }) as MiLocalUser;
		const save = (date: string, data: Partial<MiNote> = {}) => db.getRepository(MiNote).save({
			id: id(date), userId: me.id, text: 'note', visibility: 'public', deliveryTargets: null, ...data,
		});
		const first = await save('2021-03-01', { renoteCount: 1 });
		await save('2021-03-02', { visibility: 'home' });
		await save('2021-03-03', { visibility: 'followers' });
		try {
			vi.setSystemTime(new Date('2021-12-10T00:00:00Z'));
			const { stats } = await endpoint.exec({}, me, null, null);
			expect(stats).toMatchObject({
				notesCount: 3, activeDays: 3, longestStreak: 3, months: [0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0],
				mostRenoted: { id: first.id, text: 'note' },
			});
		} finally {
			vi.useRealTimers();
		}
	});

	test('ranks reactions to notes of accounts that require sign-in to view contents', async () => {
		const account = await signup({ username: 'recapreactor' });
		const author = await signup({ username: 'recapsigninauthor' });
		await db.getRepository(MiUser).update(author.id, { requireSigninToViewContents: true });
		const me = await db.getRepository(MiUser).findOneByOrFail({ id: account.id }) as MiLocalUser;
		const target = await db.getRepository(MiNote).save({
			id: id('2021-03-01'), userId: author.id, text: 'note', visibility: 'public', deliveryTargets: null,
		});
		await db.getRepository(MiNoteReaction).save({ id: id('2021-03-02'), userId: me.id, noteId: target.id, reaction: '😆' });
		try {
			vi.setSystemTime(new Date('2021-12-10T00:00:00Z'));
			const { stats } = await endpoint.exec({}, me, null, null);
			expect(stats.reactions).toEqual([{ name: '😆', count: 1 }]);
		} finally {
			vi.useRealTimers();
		}
	});

	test('includes followers-only highlights only when includeFollowers is true', async () => {
		const account = await signup({ username: 'recapfollowers' });
		const me = await db.getRepository(MiUser).findOneByOrFail({ id: account.id }) as MiLocalUser;
		const save = (date: string, data: Partial<MiNote> = {}) => db.getRepository(MiNote).save({
			id: id(date), userId: me.id, text: 'note', visibility: 'public', deliveryTargets: null, ...data,
		});
		const pub = await save('2021-04-01', { renoteCount: 2, reactions: { '👍': 2 } });
		const followersOnly = await save('2021-04-02', { visibility: 'followers', renoteCount: 10, reactions: { '👍': 10 } });
		try {
			vi.setSystemTime(new Date('2021-12-10T00:00:00Z'));
			const defaultRes = await endpoint.exec({}, me, null, null);
			expect(defaultRes.stats).toMatchObject({
				notesCount: 2, activeDays: 2, longestStreak: 2,
				mostRenoted: { id: pub.id, renoteCount: 2 },
				mostReacted: { id: pub.id },
			});
			const optInRes = await endpoint.exec({ includeFollowers: true }, me, null, null);
			expect(optInRes.stats).toMatchObject({
				notesCount: 2, activeDays: 2, longestStreak: 2,
				mostRenoted: { id: followersOnly.id, renoteCount: 10 },
				mostReacted: { id: followersOnly.id },
			});
		} finally {
			vi.useRealTimers();
		}
	});

	test('takes the top hashtag from followers-only notes only when includeFollowers is true', async () => {
		const account = await signup({ username: 'recaptags' });
		const me = await db.getRepository(MiUser).findOneByOrFail({ id: account.id }) as MiLocalUser;
		const save = (date: string, data: Partial<MiNote> = {}) => db.getRepository(MiNote).save({
			id: id(date), userId: me.id, text: 'note', visibility: 'public', deliveryTargets: null, ...data,
		});
		for (const date of ['2021-06-01', '2021-06-02', '2021-06-03']) {
			await save(date, { visibility: 'followers', tags: ['followers'] });
		}
		for (const date of ['2021-06-04', '2021-06-05']) {
			await save(date, { localOnly: true, tags: ['local'] });
		}
		try {
			vi.setSystemTime(new Date('2021-12-10T00:00:00Z'));
			const counts = { notesCount: 5, activeDays: 5, longestStreak: 5, months: [0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0] };
			expect((await endpoint.exec({}, me, null, null)).stats).toMatchObject({ ...counts, tag: null });
			expect((await endpoint.exec({ includeFollowers: true }, me, null, null)).stats)
				.toMatchObject({ ...counts, tag: { name: 'followers', count: 3 } });

			await save('2021-06-06', { tags: ['open'] });
			const nextCounts = { notesCount: 6, activeDays: 6, longestStreak: 6, months: [0, 0, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0] };
			expect((await endpoint.exec({}, me, null, null)).stats).toMatchObject({ ...nextCounts, tag: { name: 'open', count: 1 } });
			expect((await endpoint.exec({ includeFollowers: true }, me, null, null)).stats)
				.toMatchObject({ ...nextCounts, tag: { name: 'followers', count: 3 } });
		} finally {
			vi.useRealTimers();
		}
	});

	test('excludes specified notes from counts and highlights even when includeFollowers is true', async () => {
		const account = await signup({ username: 'recapspecified' });
		const me = await db.getRepository(MiUser).findOneByOrFail({ id: account.id }) as MiLocalUser;
		const save = (date: string, data: Partial<MiNote> = {}) => db.getRepository(MiNote).save({
			id: id(date), userId: me.id, text: 'note', visibility: 'public', deliveryTargets: null, ...data,
		});
		const pub = await save('2021-05-01', { renoteCount: 1, reactions: { '👍': 1 } });
		await save('2021-05-02', { visibility: 'specified', renoteCount: 50, reactions: { '👍': 50 } });
		try {
			vi.setSystemTime(new Date('2021-12-10T00:00:00Z'));
			const { stats } = await endpoint.exec({ includeFollowers: true }, me, null, null);
			expect(stats).toMatchObject({
				notesCount: 1, activeDays: 1, longestStreak: 1,
				months: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
				mostRenoted: { id: pub.id, renoteCount: 1 },
				mostReacted: { id: pub.id },
			});
		} finally {
			vi.useRealTimers();
		}
	});
});
