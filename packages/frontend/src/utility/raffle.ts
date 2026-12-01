/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// 한 줄이 후보 하나다. 빈 줄은 후보가 아니다.
export function parseCandidates(text: string): string[] {
	return text.split('\n').map(line => line.trim()).filter(line => line !== '');
}

// 0 이상 count 미만의 정수를 치우침 없이 뽑는다.
export function randomIndex(
	count: number,
	getRandomValues: (array: Uint32Array<ArrayBuffer>) => unknown = array => window.crypto.getRandomValues(array),
): number {
	const range = 2 ** 32;
	if (!Number.isInteger(count) || count < 1 || count > range) throw new RangeError('invalid count');

	// count의 배수를 넘는 값은 특정 결과를 더 자주 나오게 하므로 버리고 다시 뽑는다.
	const limit = range - (range % count);
	const buffer = new Uint32Array(1);
	do {
		getRandomValues(buffer);
	} while (buffer[0] >= limit);

	return buffer[0] % count;
}
