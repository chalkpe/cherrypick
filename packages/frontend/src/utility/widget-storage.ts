/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { store } from '@/store.js';
import { misskeyApi } from '@/utility/misskey-api.js';
import { deepClone } from '@/utility/clone.js';
import { TypedBroadcastChannel } from '@/utility/typed-broadcast-channel.js';
import { $i } from '@/i.js';
import type { ChecklistItem } from '@/utility/checklist.js';

// 위젯 ID별 내용을 담는 store 키. 지운 위젯의 내용은 다른 기기나 덱 프로필이
// 같은 ID를 쓰고 있을 수 있어 지우지 않는다.
export type WidgetDataValues = {
	widgetMemos: string;
	widgetRaffles: string;
	widgetChecklists: ChecklistItem[];
};

type Key = keyof WidgetDataValues;

type Message = {
	userId: string | null;
	key: Key;
	widgetId: string;
	value: WidgetDataValues[Key];
};

// 아직 서버에 반영되지 않은 내용
const pending: Record<Key, Map<string, WidgetDataValues[Key]>> = {
	widgetMemos: new Map(),
	widgetRaffles: new Map(),
	widgetChecklists: new Map(),
};

let queue: Promise<void> = Promise.resolve();

// 계정 범위 값은 store가 탭 사이에 알리지 않으므로 여기서 알린다.
const channel = new TypedBroadcastChannel<Message>('widget-data');

function setLocal(key: Key, widgetId: string, value: WidgetDataValues[Key]): void {
	const next = { ...store.s[key], [widgetId]: value } as any;
	store.r[key].value = store.s[key] = next;
}

channel.addEventListener('message', ev => {
	const { userId, key, widgetId, value } = ev.data;
	if (userId !== ($i?.id ?? null)) return;
	pending[key].delete(widgetId);
	setLocal(key, widgetId, value);
});

export function readWidgetData<K extends Key>(key: K, widgetId: string): WidgetDataValues[K] | undefined {
	return store.r[key].value[widgetId] as WidgetDataValues[K] | undefined;
}

// 위젯 하나를 저장할 때 맵 전체를 쓰게 되므로, 서버의 최신 맵에 합쳐서
// 다른 기기에서 바뀐 다른 위젯의 내용을 덮어쓰지 않게 한다.
async function flush(key: Key): Promise<void> {
	// 시작할 때의 불러오기가 실패하면 loaded는 끝나지 않으므로 한없이 기다리지 않는다.
	await Promise.race([store.loaded, new Promise(resolve => window.setTimeout(resolve, 10000))]);
	if (pending[key].size === 0) return;

	const latest = await misskeyApi('i/registry/get', { scope: ['client', 'base'], key })
		.catch(err => {
			// 아직 저장한 적이 없는 경우만 이어 간다. 최신 맵을 모르면 쓰지 않는다.
			if (err?.code === 'NO_SUCH_KEY') return store.s[key];
			throw err;
		}) as Record<string, unknown>;
	const saving = new Map(pending[key]);

	await store.set(key, { ...latest, ...Object.fromEntries(saving) } as any);

	for (const [widgetId, value] of saving) {
		if (pending[key].get(widgetId) === value) pending[key].delete(widgetId);
	}
}

export function writeWidgetData<K extends Key>(key: K, widgetId: string, value: WidgetDataValues[K]): Promise<void> {
	const raw = deepClone(value) as WidgetDataValues[K];
	pending[key].set(widgetId, raw);
	setLocal(key, widgetId, raw);
	channel.postMessage({ userId: $i?.id ?? null, key, widgetId, value: raw });

	queue = queue.then(() => flush(key)).catch(err => {
		console.error('failed to save widget data', err);
	});
	return queue;
}
