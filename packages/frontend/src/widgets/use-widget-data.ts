/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { onUnmounted, ref, watch } from 'vue';
import type { Ref } from 'vue';
import type { WidgetDataValues } from '@/utility/widget-storage.js';
import { readWidgetData, writeWidgetData } from '@/utility/widget-storage.js';
import { deepClone } from '@/utility/clone.js';

// 위젯 설정 대화상자의 미리보기가 쓰는 ID
const PREVIEW_ID = '__PREVIEW__';

/**
 * 위젯 인스턴스별 내용을 읽고 쓴다.
 * 위젯 ID가 없거나 미리보기이면 저장하지 않고 화면 안에서만 유지한다.
 */
export function useWidgetData<K extends keyof WidgetDataValues>(
	key: K,
	widgetId: string | undefined,
	empty: WidgetDataValues[K],
	resolve?: (id: string) => WidgetDataValues[K],
) {
	const id = widgetId === PREVIEW_ID ? undefined : widgetId;

	function stored(): WidgetDataValues[K] {
		if (id == null) return empty;
		return resolve ? resolve(id) : readWidgetData(key, id) ?? empty;
	}

	const value = ref(deepClone(stored())) as Ref<WidgetDataValues[K]>;
	const changed = ref(false);
	let timeoutId: number | null = null;

	function save() {
		if (timeoutId != null) window.clearTimeout(timeoutId);
		timeoutId = null;
		if (!changed.value) return;
		changed.value = false;
		if (id != null) writeWidgetData(key, id, value.value);
	}

	function set(newValue: WidgetDataValues[K], delay = 1000) {
		value.value = newValue;
		changed.value = true;
		if (timeoutId != null) window.clearTimeout(timeoutId);
		timeoutId = null;
		if (delay === 0) {
			save();
		} else {
			timeoutId = window.setTimeout(save, delay);
		}
	}

	watch(() => JSON.stringify(stored()), json => {
		value.value = JSON.parse(json);
	});

	onUnmounted(save);

	return { value, changed, set, save };
}
