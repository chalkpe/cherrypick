/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/vue';
import WidgetChecklist from '@/widgets/WidgetChecklist.vue';
import WidgetRaffle from '@/widgets/WidgetRaffle.vue';
import { i18n } from '@/i18n.js';
import { writeWidgetData } from '@/utility/widget-storage.js';

vi.mock('@/utility/widget-storage.js', () => ({ readWidgetData: vi.fn(), writeWidgetData: vi.fn() }));
vi.mock('@/utility/confetti.js', () => ({ confetti: vi.fn() }));

const global = { stubs: { MkContainer: { template: '<div><slot /></div>' } }, directives: { adaptiveBorder: {} } };
const places = [
	['widget 속성이 없는 자리', undefined],
	['추가 미리보기', { id: '__PREVIEW__', data: {} }],
] as const;

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

test.each(places)('%s의 체크리스트는 저장하지 않고 동작한다', async (_, widget) => {
	const view = render(WidgetChecklist, { props: { widget }, global });
	const input = view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem });

	await fireEvent.update(input, '우유');
	await fireEvent.submit(input.closest('form')!);
	view.unmount();

	expect(writeWidgetData).not.toHaveBeenCalled();
});

test('체크리스트에 추가한 항목은 위젯 ID로 저장한다', async () => {
	const view = render(WidgetChecklist, { props: { widget: { id: 'w1', data: {} } }, global });
	const input = view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem });

	await fireEvent.update(input, '우유');
	await fireEvent.submit(input.closest('form')!);

	expect(view.getByRole('checkbox', { name: '우유' }).getAttribute('aria-checked')).toBe('false');
	expect(writeWidgetData).toHaveBeenCalledExactlyOnceWith('widgetChecklists', 'w1', [expect.objectContaining({ text: '우유', done: false })]);
});

test('후보가 없으면 추첨할 수 없고, 입력한 후보를 뽑아 보여 준 뒤 저장한다', async () => {
	const view = render(WidgetRaffle, { props: { widget: { id: 'w2', data: {} } }, global });
	const button = view.getByTestId('raffle-draw') as HTMLButtonElement;
	expect(button.disabled).toBe(true);

	await fireEvent.update(view.getByRole('textbox'), '\n사과\n');
	await fireEvent.click(button);
	view.unmount();

	expect(writeWidgetData).toHaveBeenCalledExactlyOnceWith('widgetRaffles', 'w2', '\n사과\n');
});
