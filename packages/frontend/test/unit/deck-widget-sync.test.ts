/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test, vi } from 'vitest';

const prefer = await vi.hoisted(async () => {
	const { createFakePrefer } = await import('./fake-prefer.js');
	const profile = (text: string) => [{ id: 'p1', name: 'Main', layout: [['c1']], columns: [{ id: 'c1', type: 'widgets', width: 300, widgets: [{ id: 'w1', name: 'memo', data: { text } }] }] }];
	return Object.assign(createFakePrefer({ 'deck.profile': 'Main', 'deck.profiles': profile('이전') }), { profile });
});

vi.mock('@/preferences.js', () => ({ prefer }));

const { columns } = await import('@/deck.js');

test('저장된 덱 프로필이 바뀌면 화면 칼럼의 위젯 내용도 바뀐다', () => {
	prefer.r['deck.profiles'].value = prefer.profile('최신');

	expect(columns.value[0].widgets![0].data).toEqual({ text: '최신' });
});
