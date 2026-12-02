/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test } from 'vitest';
import { parseCandidates, randomIndex } from '@/utility/raffle.js';

function sequence(values: number[]) {
	let i = 0;
	return (array: Uint32Array) => {
		array[0] = values[i++];
		return array;
	};
}

test('빈 줄과 공백뿐인 줄은 후보가 아니다', () => {
	const text = ' 사과 \r\n\n   \n바나나 우유\n사과\n';

	const candidates = parseCandidates(text);

	expect(candidates).toEqual(['사과', '바나나 우유', '사과']);
});

test('범위 밖 값은 버리고 다시 뽑는다', () => {
	// 2^32를 3으로 나눈 나머지가 1이므로 가장 큰 값 하나가 범위 밖이다
	const source = sequence([0xffffffff, 4]);

	const index = randomIndex(3, source);

	expect(index).toBe(1);
});

test('범위 안의 가장 큰 값은 그대로 쓴다', () => {
	const source = sequence([0xfffffffe]);

	const index = randomIndex(3, source);

	expect(index).toBe(2);
});

test('기본 난수원으로 뽑은 값은 후보 범위 안이다', () => {
	const count = 5;

	const results = Array.from({ length: 200 }, () => randomIndex(count));

	expect(results.every(x => Number.isInteger(x) && x >= 0 && x < count)).toBe(true);
});

test.each([0, -1, 1.5, 2 ** 32 + 1])('후보 수가 %s이면 거부한다', count => {
	const draw = () => randomIndex(count);

	expect(draw).toThrow(RangeError);
});
