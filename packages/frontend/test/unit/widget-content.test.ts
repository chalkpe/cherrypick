/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { cleanup, fireEvent, render } from '@testing-library/vue';
import WidgetChecklist from '@/widgets/WidgetChecklist.vue';
import WidgetMemo from '@/widgets/WidgetMemo.vue';
import WidgetRaffle from '@/widgets/WidgetRaffle.vue';
import { useWidgetPropsManager } from '@/widgets/widget.js';
import { i18n } from '@/i18n.js';
import * as os from '@/os.js';

vi.mock('@/store.js', async importOriginal => {
	const { ref } = await import('vue');
	const original = await importOriginal<typeof import('@/store.js')>();
	const r = new Proxy(original.store.r, {
		get: (target, key) => key === 'memo' ? ref('기존 메모') : Reflect.get(target, key),
	});
	return { ...original, store: new Proxy(original.store, { get: (target, key) => key === 'r' ? r : Reflect.get(target, key) }) };
});
vi.mock('@/utility/confetti.js', () => ({ confetti: vi.fn() }));

const global = { stubs: { MkContainer: { template: '<div><slot /></div>' } }, directives: { adaptiveBorder: {} } };

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function renderMemo(data?: Record<string, unknown>, id = 'w1') {
	const view = render(WidgetMemo, { props: { widget: data == null ? undefined : { id, data } }, global });
	const textarea = view.container.querySelector('textarea')!;
	return { view, textarea };
}

describe('스티커 메모', () => {
	test('내용이 저장되지 않은 위젯은 기존 메모를 보여 준다', () => {
		const { textarea } = renderMemo({});

		expect(textarea.value).toBe('기존 메모');
	});

	test('빈 내용을 가진 위젯은 비어 있다', () => {
		const { textarea } = renderMemo({ text: '' });

		expect(textarea.value).toBe('');
	});

	test('입력이 멈추면 위젯 데이터로 저장한다', async () => {
		const { view, textarea } = renderMemo({ text: '' });

		await fireEvent.update(textarea, '우유');
		await vi.advanceTimersByTimeAsync(1000);

		expect(view.emitted('updateProps')).toEqual([[expect.objectContaining({ text: '우유', height: 100 })]]);
	});

	test.each([
		['화면에서 사라질 때', (view: ReturnType<typeof render>) => view.unmount()],
		['페이지를 떠날 때', () => window.dispatchEvent(new Event('pagehide'))],
	])('%s 저장 전 입력을 저장한다', async (_, leave) => {
		const onUpdateProps = vi.fn();
		const view = render(WidgetMemo, { props: { widget: { id: 'w1', data: { text: '' } }, onUpdateProps }, global });
		const textarea = view.container.querySelector('textarea')!;
		await fireEvent.update(textarea, '우유');

		leave(view);

		expect(onUpdateProps).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: '우유' }));
	});

	test('위젯 데이터가 다시 전달되어도 저장 전 입력과 기본 설정을 유지한다', async () => {
		const { view, textarea } = renderMemo({ text: '' });
		await fireEvent.update(textarea, '우유');

		await view.rerender({ widget: { id: 'w1', data: { text: '' } } });

		expect(textarea.value).toBe('우유');
		expect(textarea.style.height).toBe('100px');
	});

	test.each([
		['widget 속성이 없는 자리', undefined, 'w1'],
		['설정 미리보기', {}, '__PREVIEW__'],
	])('%s에서는 저장하지 않고 입력을 유지한다', async (_, data, id) => {
		const { view, textarea } = renderMemo(data, id);

		await fireEvent.update(textarea, '우유');
		await vi.advanceTimersByTimeAsync(1000);

		expect(textarea.value).toBe('우유');
		expect(view.emitted('updateProps')).toBeUndefined();
	});
});

test('후보 목록을 위젯 데이터로 저장한다', async () => {
	const view = render(WidgetRaffle, { props: { widget: { id: 'w2', data: {} } }, global });

	await fireEvent.update(view.getByRole('textbox'), '사과');
	await vi.advanceTimersByTimeAsync(1000);

	expect(view.emitted('updateProps')).toEqual([[expect.objectContaining({ text: '사과' })]]);
});

test('체크리스트는 조작 즉시 위젯 데이터로 저장한다', async () => {
	const view = render(WidgetChecklist, { props: { widget: { id: 'w3', data: {} } }, global });
	const input = view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem });

	await fireEvent.update(input, '우유');
	await fireEvent.submit(input.closest('form')!);

	expect(view.emitted('updateProps')).toEqual([[expect.objectContaining({ items: [expect.objectContaining({ text: '우유', done: false })] })]]);
});

test('설정을 저장해도 대화상자를 연 뒤에 바뀐 내용은 되돌리지 않는다', async () => {
	let saved!: (settings: Record<string, unknown>) => void;
	vi.spyOn(os, 'popup').mockImplementation((_component, _props, events: any) => {
		saved = events.saved;
		return { dispose: () => {} } as any;
	});
	let manager!: ReturnType<typeof useWidgetPropsManager>;
	const emit = vi.fn();
	const props = { widget: { id: 'w4', data: {} as Record<string, unknown> } };
	render(defineComponent(() => {
		manager = useWidgetPropsManager('memo', {
			height: { type: 'number', default: 100 },
			text: { type: 'string', default: 'a', hidden: true },
		}, props as any, emit, { contentKeys: ['text'] });
		return () => h('div');
	}));
	manager.configure();
	manager.widgetProps.text = 'b';

	saved({ height: 200, text: 'a' });
	await nextTick();

	expect(emit).toHaveBeenCalledWith('updateProps', expect.objectContaining({ height: 200, text: 'b' }));
});
