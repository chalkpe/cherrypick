/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { store } from '@/store.js';
import { misskeyApi } from '@/utility/misskey-api.js';
import { readWidgetData, writeWidgetData } from '@/utility/widget-storage.js';

vi.mock('@/utility/misskey-api.js', () => ({ misskeyApi: vi.fn() }));
vi.mock('@/store.js', () => {
	const r = { widgetMemos: { value: {} as Record<string, string> } };
	const s = { widgetMemos: {} as Record<string, string> };
	return {
		store: {
			s, r,
			loaded: Promise.resolve(),
			set: vi.fn(async (key: 'widgetMemos', value: Record<string, string>) => {
				s[key] = r[key].value = value;
			}),
		},
	};
});

beforeEach(() => {
	store.s.widgetMemos = store.r.widgetMemos.value = {};
});

afterEach(() => {
	vi.clearAllMocks();
});

test('저장할 때 다른 곳에서 바뀐 다른 위젯의 내용을 보존한다', async () => {
	store.s.widgetMemos = { a: '옛 내용' };
	vi.mocked(misskeyApi).mockResolvedValue({ a: '다른 곳에서 고친 내용' });

	await writeWidgetData('widgetMemos', 'b', '새 내용');

	expect(store.s.widgetMemos).toEqual({ a: '다른 곳에서 고친 내용', b: '새 내용' });
});

test('저장 요청 직후에 화면에서 읽을 수 있다', async () => {
	vi.mocked(misskeyApi).mockResolvedValue({});

	const saving = writeWidgetData('widgetMemos', 'a', '내용');

	expect(readWidgetData('widgetMemos', 'a')).toBe('내용');
	await saving;
});

test('연달아 저장한 두 위젯이 모두 남는다', async () => {
	// 서버는 직전에 저장한 맵을 돌려준다
	let server: Record<string, string> = {};
	vi.mocked(misskeyApi).mockImplementation(async () => server);
	vi.mocked(store.set).mockImplementation(async (_key, value) => {
		server = value as Record<string, string>;
		store.s.widgetMemos = store.r.widgetMemos.value = server;
	});

	await Promise.all([
		writeWidgetData('widgetMemos', 'a', '1'),
		writeWidgetData('widgetMemos', 'b', '2'),
	]);

	expect(store.s.widgetMemos).toEqual({ a: '1', b: '2' });
});

test('저장한 적이 없는 키여도 저장한다', async () => {
	vi.mocked(misskeyApi).mockRejectedValue({ code: 'NO_SUCH_KEY' });

	await writeWidgetData('widgetMemos', 'a', '1');

	expect(store.s.widgetMemos).toEqual({ a: '1' });
});

test('서버의 값을 읽지 못하면 다른 위젯의 내용을 덮어쓰지 않도록 쓰지 않는다', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.mocked(misskeyApi).mockRejectedValue(new Error('offline'));

	await writeWidgetData('widgetMemos', 'b', '2');

	expect(store.set).not.toHaveBeenCalled();
	expect(readWidgetData('widgetMemos', 'b')).toBe('2');
});

test('시작할 때의 불러오기가 끝나지 않아도 저장한다', async () => {
	vi.useFakeTimers();
	const loaded = store.loaded;
	Object.assign(store, { loaded: new Promise<void>(() => {}) });
	vi.mocked(misskeyApi).mockResolvedValue({});

	const saving = writeWidgetData('widgetMemos', 'a', '1');
	await vi.advanceTimersByTimeAsync(10000);

	expect(store.set).toHaveBeenCalledOnce();
	await saving;
	Object.assign(store, { loaded });
	vi.useRealTimers();
});
