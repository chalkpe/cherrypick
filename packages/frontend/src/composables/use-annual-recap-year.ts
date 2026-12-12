/*
 * SPDX-FileCopyrightText: noridev and cherrypick-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { ref, watch } from 'vue';
import { misskeyApi } from '@/utility/misskey-api.js';

export function useAnnualRecapYear(isVisible: () => boolean) {
	const year = ref<number | null>(null);
	watch(isVisible, (visible, _, onCleanup) => {
		year.value = null;
		if (!visible) return;
		const controller = new AbortController();
		let timer: number;
		onCleanup(() => {
			controller.abort();
			window.clearTimeout(timer);
		});
		misskeyApi('i/annual-recap', { statusOnly: true }, undefined, controller.signal).then(({ available, asOf }) => {
			if (controller.signal.aborted || available !== true) return;
			const now = new Date(asOf);
			const remaining = Date.UTC(now.getUTCFullYear() + 1, 0, 1) - now.getTime();
			if (!Number.isFinite(remaining) || now.getUTCMonth() !== 11 || now.getUTCDate() < 10) return;
			year.value = now.getUTCFullYear();
			timer = window.setTimeout(() => { year.value = null; }, remaining);
		}).catch(() => {});
	}, { flush: 'sync', immediate: true });
	return year;
}
