/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/vue';
import MkWidgets from '@/components/MkWidgets.vue';
import { i18n } from '@/i18n.js';
import * as os from '@/os.js';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

const stub = { render: () => null };

async function clickRemove(name: string, data: Record<string, unknown>) {
	const widget = { id: 'w1', name, data };
	const view = render(MkWidgets, {
		props: { widgets: [widget], edit: true },
		global: {
			components: { [`widget-${name}`]: stub },
			stubs: { MkSelect: true, MkButton: true, TransitionGroup: false },
		},
	});
	await fireEvent.click(view.getByTestId('customize-container-remove'));
	return { view, widget };
}

const contentWidgets = [
	['memo', { text: '우유' }],
	['raffle', { text: '사과' }],
	['checklist', { items: [{ id: 'i1', text: '우유', done: false }] }],
] as const;

describe('위젯 삭제', () => {
	test.each(contentWidgets)('내용이 있는 %s 위젯은 확인한 뒤에 지운다', async (name, data) => {
		const confirm = vi.spyOn(os, 'confirm').mockResolvedValue({ canceled: false });

		const { view, widget } = await clickRemove(name, data);

		expect(confirm).toHaveBeenCalledExactlyOnceWith({ type: 'warning', text: i18n.tsx._widgets.removeWithContentConfirm({ x: i18n.ts._widgets[name] }) });
		expect(view.emitted('removeWidget')).toEqual([[widget]]);
	});

	test.each(contentWidgets)('확인을 취소하면 %s 위젯을 지우지 않는다', async (name, data) => {
		vi.spyOn(os, 'confirm').mockResolvedValue({ canceled: true });

		const { view } = await clickRemove(name, data);

		expect(view.emitted('removeWidget')).toBeUndefined();
	});

	test.each([
		['빈 메모', 'memo', { text: '' }],
		['공백만 있는 메모', 'memo', { text: ' \n ' }],
		['공용 메모를 보여 주는 메모', 'memo', {}],
		['빈 추첨', 'raffle', { text: '' }],
		['입력한 적 없는 추첨', 'raffle', {}],
		['빈 체크리스트', 'checklist', { items: [] }],
		['입력한 적 없는 체크리스트', 'checklist', {}],
		['내용 위젯이 아닌 위젯', 'aiscript', { script: 'a', text: '우유', items: ['a'] }],
		['설정이 있는 시계', 'clock', { size: 'large' }],
	])('%s: 묻지 않고 바로 지운다', async (_, name, data) => {
		const confirm = vi.spyOn(os, 'confirm').mockResolvedValue({ canceled: true });

		const { view, widget } = await clickRemove(name, data);

		expect(confirm).not.toHaveBeenCalled();
		expect(view.emitted('removeWidget')).toEqual([[widget]]);
	});
});
