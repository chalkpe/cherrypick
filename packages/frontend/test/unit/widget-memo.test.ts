/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test } from 'vitest';
import { resolveMemo } from '@/utility/widget-memo.js';

test('업데이트 전부터 있던 위젯은 저장한 내용이 없으면 기존 메모를 보여 준다', () => {
	const memo = resolveMemo({}, 'old', {}, '기존 메모');

	expect(memo).toBe('기존 메모');
});

test('위젯에 저장한 내용이 있으면 기존 메모보다 우선한다', () => {
	const memo = resolveMemo({ old: '' }, 'old', {}, '기존 메모');

	expect(memo).toBe('');
});

test('새로 추가한 위젯은 비어 있다', () => {
	const memo = resolveMemo({}, 'new', { ownMemo: true }, '기존 메모');

	expect(memo).toBe('');
});

test('기존 메모가 없으면 비어 있다', () => {
	const memo = resolveMemo({}, 'old', undefined, null);

	expect(memo).toBe('');
});
