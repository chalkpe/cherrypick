/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { deepClone } from '@/utility/clone.js';
import { hasRoomForWidgetContent } from '@/utility/widget-content.js';
import { i18n } from '@/i18n.js';
import * as os from '@/os.js';

// 위젯 설정 대화상자의 미리보기가 쓰는 ID
const PREVIEW_ID = '__PREVIEW__';

/**
 * 위젯 데이터의 한 필드를 위젯의 내용으로 편집한다.
 * 위젯 ID가 없거나 미리보기이면 저장하지 않고 화면 안에서만 유지한다.
 */
export function useWidgetContent<P extends Record<string, unknown>, K extends keyof P>(
	key: K,
	widgetProps: P,
	widgetId: string | undefined,
	emit: (ev: 'updateProps', props: P) => void,
	fallback: () => NonNullable<P[K]>,
	fits: (value: NonNullable<P[K]>) => boolean,
) {
	const persistable = widgetId != null && widgetId !== PREVIEW_ID;

	// 저장 전 입력. 다른 위젯이 저장해 위젯 데이터가 다시 전달되어도 덮이지 않게 따로 둔다.
	const draft = shallowRef<NonNullable<P[K]> | null>(null);
	const value = computed<NonNullable<P[K]>>(() => draft.value ?? widgetProps[key] ?? fallback());
	const changed = computed(() => draft.value != null);
	// 마지막 저장 시도가 실패했는지. 저장 전 입력은 그대로 둔다.
	const failed = ref(false);
	let timeoutId: number | null = null;

	function clearTimer() {
		if (timeoutId != null) window.clearTimeout(timeoutId);
		timeoutId = null;
	}

	function save() {
		clearTimer();
		if (draft.value == null || !persistable) return;
		if (!fits(draft.value) || !hasRoomForWidgetContent(widgetProps[key], draft.value)) {
			// 입력할 때마다 창이 뜨지 않도록 처음 실패했을 때만 알린다.
			if (!failed.value) os.alert({ type: 'error', text: i18n.ts._widgets.contentNotSaved });
			failed.value = true;
			return;
		}
		failed.value = false;
		widgetProps[key] = draft.value;
		draft.value = null;
		emit('updateProps', deepClone(widgetProps) as P);
	}

	function set(newValue: NonNullable<P[K]>, delay = 1000) {
		draft.value = newValue;
		clearTimer();
		if (delay === 0) {
			save();
		} else {
			timeoutId = window.setTimeout(save, delay);
		}
	}

	function onVisibilityChange() {
		if (window.document.visibilityState === 'hidden') save();
	}

	onMounted(() => {
		window.addEventListener('pagehide', save);
		window.document.addEventListener('visibilitychange', onVisibilityChange);
	});

	// unmount가 끝난 뒤에는 emit이 전달되지 않으므로 그 전에 저장한다.
	onBeforeUnmount(() => {
		save();
		window.removeEventListener('pagehide', save);
		window.document.removeEventListener('visibilitychange', onVisibilityChange);
	});

	return { value, changed, failed, set, save };
}
