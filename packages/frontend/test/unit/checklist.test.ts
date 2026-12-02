/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test } from 'vitest';
import { addItem, moveItem, removeItem, setItemDone, setItemText } from '@/utility/checklist.js';

const items = [
	{ id: 'a', text: '우유', done: false },
	{ id: 'b', text: '빵', done: true },
];

test('새 항목은 앞뒤 공백 없이 맨 아래에 추가한다', () => {
	const next = addItem(items, '  달걀 ', 'c');

	expect(next).toEqual([...items, { id: 'c', text: '달걀', done: false }]);
});

test('빈 내용은 추가하지 않는다', () => {
	const next = addItem(items, '   ', 'c');

	expect(next).toEqual(items);
});

test('체크 상태는 지정한 항목만 바꾼다', () => {
	const next = setItemDone(items, 'a', true);

	expect(next.map(x => x.done)).toEqual([true, true]);
	expect(items[0].done).toBe(false);
});

test('내용 수정은 지정한 항목만 바꾼다', () => {
	const next = setItemText(items, 'b', ' 호밀빵 ');

	expect(next.map(x => x.text)).toEqual(['우유', '호밀빵']);
});

test('빈 내용으로는 수정하지 않는다', () => {
	const next = setItemText(items, 'b', '  ');

	expect(next).toEqual(items);
});

test('삭제는 지정한 항목만 지운다', () => {
	const next = removeItem(items, 'a');

	expect(next).toEqual([items[1]]);
});

test.each([
	['첫 항목을 위로', 'a', -1],
	['끝 항목을 아래로', 'b', 1],
	['없는 ID를', 'x', 1],
])('%s 옮기면 순서가 그대로다', (_, id, delta) => {
	const next = moveItem(items, id, delta);

	expect(next).toEqual(items);
});
