/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as os from '@/os.js';
import { i18n } from '@/i18n.js';

const prefer = await vi.hoisted(async () => {
	const { createFakePrefer } = await import('./fake-prefer.js');
	return createFakePrefer();
});

vi.mock('@/preferences.js', () => ({ prefer }));
vi.mock('@/os.js', () => ({ popupMenu: vi.fn(), inputText: vi.fn(), confirm: vi.fn() }));

function profile(name: string, text: string) {
	return {
		id: `p-${name}`,
		name,
		layout: [[`n-${name}`], [`w-${name}`]],
		columns: [
			{ id: `n-${name}`, type: 'notifications', name: null, width: 300, excludeTypes: ['follow'] },
			{ id: `w-${name}`, type: 'widgets', name: null, width: 300, widgets: [{ id: `memo-${name}`, name: 'memo', data: { text } }] },
		],
	};
}

// deck.ts는 읽을 때의 설정으로 화면 상태를 만들므로 새로고침처럼 다시 읽는다.
async function openDeck() {
	vi.resetModules();
	return await import('@/deck.js');
}

type Deck = Awaited<ReturnType<typeof openDeck>>;

function saveMemo(deck: Deck, name: string, text: string) {
	deck.updateColumnWidget(`w-${name}`, `memo-${name}`, { text });
}

function savedMemo(name: string) {
	return prefer.s['deck.profiles'].find((p: any) => p.name === name)?.columns[1]?.widgets[0].data.text;
}

async function chooseMenu(deck: Deck, text: string) {
	deck.switchProfileMenu({ currentTarget: null, target: null } as any);
	const items = vi.mocked(os.popupMenu).mock.calls.at(-1)![0] as any[];
	await items.find(x => x.text === text).action();
}

beforeEach(() => {
	vi.mocked(os.popupMenu).mockReset();
	vi.mocked(os.inputText).mockReset();
	vi.mocked(os.confirm).mockReset();
	prefer.reset({ 'deck.profile': 'A', 'deck.profiles': [profile('A', '가'), profile('B', '나')] });
});

describe('위젯 내용 반영', () => {
	test('저장된 덱 프로필이 바뀌면 화면 칼럼의 위젯 내용도 바뀐다', async () => {
		const deck = await openDeck();

		prefer.commit('deck.profiles', [profile('A', '최신'), profile('B', '나')]);

		expect(deck.columns.value[1].widgets![0].data).toEqual({ text: '최신' });
	});

	test('띄우지 않은 프로필의 내용은 화면에 반영하지 않는다', async () => {
		const deck = await openDeck();

		// 설정 백업을 손으로 복제하면 두 프로필의 칼럼 ID가 같을 수 있다.
		prefer.commit('deck.profiles', [profile('A', '가'), { ...profile('A', '다른 프로필'), id: 'p-B', name: 'B' }]);

		expect(deck.columns.value[1].widgets![0].data).toEqual({ text: '가' });
	});

	test('위젯 내용을 저장해도 알림 칼럼의 제외 종류는 같은 배열이다', async () => {
		const deck = await openDeck();
		const excludeTypes = deck.columns.value[0].excludeTypes;

		saveMemo(deck, 'A', '우유');

		expect(deck.columns.value[0].excludeTypes).toBe(excludeTypes);
		expect(savedMemo('A')).toBe('우유');
	});

	test('다른 탭의 위젯 내용을 받아도 알림 칼럼의 제외 종류는 같은 배열이다', async () => {
		const deck = await openDeck();
		const excludeTypes = deck.columns.value[0].excludeTypes;

		prefer.commit('deck.profiles', [profile('A', '최신'), profile('B', '나')]);

		expect(deck.columns.value[0].excludeTypes).toBe(excludeTypes);
	});
});

describe('저장할 프로필', () => {
	test('다른 탭이 프로필을 바꿔도 화면에 띄운 프로필에 저장한다', async () => {
		const deck = await openDeck();
		prefer.commit('deck.profile', 'B');

		saveMemo(deck, 'A', '우유');

		expect(savedMemo('A')).toBe('우유');
		expect(prefer.s['deck.profiles'].find((p: any) => p.name === 'B')).toEqual(profile('B', '나'));
		expect(prefer.s['deck.profile']).toBe('B');
	});

	test('다른 탭이 화면에 띄운 프로필을 지우면 남은 프로필을 바꾸지 않는다', async () => {
		const deck = await openDeck();
		prefer.commit('deck.profiles', [profile('B', '나')]);
		prefer.commit('deck.profile', 'B');

		saveMemo(deck, 'A', '우유');

		expect(prefer.s['deck.profiles']).toEqual([profile('B', '나')]);
	});

	test('프로필을 전환하면 전환한 프로필에 저장한다', async () => {
		const deck = await openDeck();
		await chooseMenu(deck, 'B');

		saveMemo(deck, 'B', '우유');

		expect(savedMemo('B')).toBe('우유');
		expect(savedMemo('A')).toBe('가');
	});

	test('새 프로필을 만들면 새 프로필에 저장한다', async () => {
		vi.mocked(os.inputText).mockResolvedValue({ canceled: false, result: 'C' });
		const deck = await openDeck();
		await chooseMenu(deck, i18n.ts._deck.newProfile);

		deck.addColumn({ id: 'c', type: 'main', name: null, width: 300 });

		expect(prefer.s['deck.profiles'].find((p: any) => p.name === 'C').layout).toEqual([['c']]);
		expect(savedMemo('A')).toBe('가');
	});

	test('프로필을 지우면 남은 첫 프로필에 저장한다', async () => {
		const deck = await openDeck();
		deck.deleteProfile('A');

		saveMemo(deck, 'B', '우유');

		expect(prefer.s['deck.profiles'].map((p: any) => p.name)).toEqual(['B']);
		expect(savedMemo('B')).toBe('우유');
	});

	test('다시 열면 마지막으로 고른 프로필을 띄우고 그 프로필에 저장한다', async () => {
		await chooseMenu(await openDeck(), 'B');

		const deck = await openDeck();
		saveMemo(deck, 'B', '우유');

		expect(deck.columns.value[1].id).toBe('w-B');
		expect(savedMemo('B')).toBe('우유');
	});
});

describe('칼럼 삭제', () => {
	function columnIds(deck: Deck) {
		return deck.columns.value.map(c => c.id);
	}

	function openDeckWith(column: Record<string, unknown>) {
		const base = profile('A', '');
		prefer.reset({ 'deck.profile': 'A', 'deck.profiles': [{ ...base, layout: [['n-A'], ['x']], columns: [base.columns[0], { id: 'x', name: null, width: 300, ...column }] }] });
		return openDeck();
	}

	test.each([
		['메모', 'memo', { text: '우유' }],
		['추첨', 'raffle', { text: '사과' }],
		['체크리스트', 'checklist', { items: [{ id: 'i1', text: '우유', done: false }] }],
	])('내용이 있는 %s 위젯이 든 칼럼은 확인한 뒤에 지운다', async (_, name, data) => {
		vi.mocked(os.confirm).mockResolvedValue({ canceled: false });
		const deck = await openDeckWith({ type: 'widgets', widgets: [{ id: 'c', name: 'clock', data: {} }, { id: 'w', name, data }] });

		await deck.removeColumn('x');

		expect(os.confirm).toHaveBeenCalledOnce();
		expect(vi.mocked(os.confirm).mock.calls[0][0].type).toBe('warning');
		expect(columnIds(deck)).toEqual(['n-A']);
		expect(deck.layout.value).toEqual([['n-A']]);
	});

	test('확인을 취소하면 칼럼을 지우지 않는다', async () => {
		vi.mocked(os.confirm).mockResolvedValue({ canceled: true });
		const deck = await openDeckWith({ type: 'widgets', widgets: [{ id: 'w', name: 'memo', data: { text: '우유' } }] });

		await deck.removeColumn('x');

		expect(columnIds(deck)).toEqual(['n-A', 'x']);
		expect(prefer.s['deck.profiles'][0].columns).toHaveLength(2);
	});

	test.each([
		['타임라인 칼럼', { type: 'tl', tl: 'home' }],
		['알림 칼럼', { type: 'notifications' }],
		['빈 위젯 칼럼', { type: 'widgets', widgets: [] }],
		['내용 없는 위젯만 있는 칼럼', { type: 'widgets', widgets: [{ id: 'w', name: 'memo', data: { text: ' ' } }, { id: 'c', name: 'clock', data: {} }] }],
	])('%s은 묻지 않고 바로 지운다', async (_, column) => {
		const deck = await openDeckWith(column);

		void deck.removeColumn('x');

		expect(columnIds(deck)).toEqual(['n-A']);
		expect(os.confirm).not.toHaveBeenCalled();
	});
});
