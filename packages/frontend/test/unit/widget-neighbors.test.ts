/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { cleanup, fireEvent, render } from '@testing-library/vue';
import WidgetChecklist from '@/widgets/WidgetChecklist.vue';
import WidgetNotifications from '@/widgets/WidgetNotifications.vue';

const received = vi.hoisted(() => [] as unknown[]);

// 알림 목록은 excludeTypes가 교체될 때마다 다시 불러오므로, 받은 값을 기록한다.
vi.mock('@/components/MkStreamingNotificationsTimeline.vue', async () => {
	const { defineComponent, watch } = await import('vue');
	return {
		default: defineComponent({
			props: ['excludeTypes'],
			setup(props) {
				watch(() => props.excludeTypes, value => received.push(value), { immediate: true });
				return () => null;
			},
		}),
	};
});

const global = {
	stubs: { MkContainer: { template: '<div><slot /></div>' } },
	directives: { adaptiveBorder: {}, tooltip: {} },
};

afterEach(() => {
	cleanup();
	received.length = 0;
});

// 설정 저장처럼 위젯 하나가 저장하면 목록 전체를 복제해 다시 전달한다.
function renderColumn(notificationsData: Record<string, unknown>) {
	const widgets = ref<{ id: string; data: Record<string, unknown> }[]>([
		{ id: 'n1', data: notificationsData },
		{ id: 'c1', data: { items: [{ id: 'i1', text: '우유', done: false }] } },
	]);

	return render(defineComponent(() => () => h('div', widgets.value.map(widget => h((widget.id === 'n1' ? WidgetNotifications : WidgetChecklist) as any, {
		key: widget.id,
		widget,
		onUpdateProps: (data: Record<string, unknown>) => {
			widgets.value = JSON.parse(JSON.stringify(widgets.value.map(x => x.id === widget.id ? { ...x, data } : x)));
		},
	})))), { global });
}

test.each([
	['설정한 적 없는', {}],
	['설정을 저장한', { showHeader: true, height: 300, excludeTypes: ['follow'] }],
])('체크리스트를 조작해도 %s 알림 위젯의 높이와 제외 종류를 유지한다', async (_, data) => {
	const view = renderColumn(data);
	const body = view.getByTestId('mkw-notifications');

	await fireEvent.click(view.getByRole('checkbox', { name: '우유' }));
	await nextTick();

	expect(body.style.height).toBe('300px');
	expect(received).toHaveLength(1);
});
