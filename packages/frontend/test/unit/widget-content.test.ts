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
import MkDraggable from '@/components/MkDraggable.vue';
import { useWidgetPropsManager } from '@/widgets/widget.js';
import { i18n } from '@/i18n.js';
import { store } from '@/store.js';
import { confetti } from '@/utility/confetti.js';
import * as os from '@/os.js';

vi.mock('@/utility/confetti.js', () => ({ confetti: vi.fn() }));

const global = { stubs: { MkContainer: { template: '<div><slot /></div>' }, TransitionGroup: false }, directives: { adaptiveBorder: {} } };

beforeEach(() => {
	vi.useFakeTimers();
	store.r.memo.value = '기존 메모';
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.mocked(confetti).mockClear();
});

function renderMemo(data?: Record<string, unknown>, id = 'w1') {
	const view = render(WidgetMemo, { props: { widget: data == null ? undefined : { id, data } }, global });
	const textarea = view.container.querySelector('textarea')!;
	return { view, textarea };
}

function renderChecklist(items: { id: string; text: string; done: boolean }[]) {
	return render(WidgetChecklist, { props: { widget: { id: 'w3', data: { items } } }, global });
}

const twoItems = () => [{ id: 'i1', text: '우유', done: false }, { id: 'i2', text: '빵', done: false }];

function lastSavedItems(view: ReturnType<typeof render>) {
	return (view.emitted('updateProps')!.at(-1) as any)[0].items.map((x: any) => `${x.text}:${x.done}`);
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

	test('입력란에서 포커스가 빠지면 바로 저장한다', async () => {
		const { view, textarea } = renderMemo({ text: '' });
		await fireEvent.update(textarea, '우유');

		await fireEvent.blur(textarea);

		expect(view.emitted('updateProps')).toEqual([[expect.objectContaining({ text: '우유' })]]);
	});

	test('입력란은 20000자까지 받는다', () => {
		const { textarea } = renderMemo({ text: '' });

		expect(textarea.maxLength).toBe(20000);
	});

	test('상한을 넘는 내용은 저장하지 않고 위젯 안에 상한과 글자 수를 보인다(오류 창은 뜨지 않는다)', async () => {
		const alert = vi.spyOn(os, 'alert').mockResolvedValue(undefined as any);
		const { view, textarea } = renderMemo({ text: '' });

		await fireEvent.update(textarea, 'a'.repeat(20001));
		await vi.advanceTimersByTimeAsync(1000);
		await fireEvent.update(textarea, 'a'.repeat(20002));
		await vi.advanceTimersByTimeAsync(1000);

		expect(view.emitted('updateProps')).toBeUndefined();
		expect(textarea.value).toHaveLength(20002);
		expect(view.queryByText(i18n.tsx._widgets.contentTooLong({ max: 20000, n: 20002 }))).not.toBeNull();
		expect(alert).not.toHaveBeenCalled();
	});

	test('상한을 넘는 내용이면 저장 버튼을 끈다', async () => {
		const { view, textarea } = renderMemo({ text: '' });
		const button = view.getByRole('button', { name: i18n.ts.save }) as HTMLButtonElement;

		await fireEvent.update(textarea, 'a'.repeat(20001));
		const over = button.disabled;
		await fireEvent.update(textarea, 'a'.repeat(20000));

		expect(over).toBe(true);
		expect(button.disabled).toBe(false);
	});

	test('기존 메모가 상한을 넘으면 처음부터 상한과 글자 수를 알린다', () => {
		store.r.memo.value = 'a'.repeat(25000);

		const { view } = renderMemo({});

		expect(view.queryByText(i18n.tsx._widgets.contentTooLong({ max: 20000, n: 25000 }))).not.toBeNull();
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

describe('랜덤 추첨', () => {
	function renderRaffle(text: string) {
		return render(WidgetRaffle, { props: { widget: { id: 'w2', data: { text } } }, global });
	}

	test('후보 목록을 위젯 데이터로 저장한다', async () => {
		const view = renderRaffle('');

		await fireEvent.update(view.getByRole('textbox'), '사과');
		await vi.advanceTimersByTimeAsync(1000);

		expect(view.emitted('updateProps')).toEqual([[expect.objectContaining({ text: '사과' })]]);
	});

	test('입력란에서 포커스가 빠지면 바로 저장한다', async () => {
		const view = renderRaffle('');
		await fireEvent.update(view.getByRole('textbox'), '사과');

		await fireEvent.focusOut(view.getByRole('textbox'));

		expect(view.emitted('updateProps')).toEqual([[expect.objectContaining({ text: '사과' })]]);
	});

	test('입력란은 20000자까지 받는다', () => {
		const view = renderRaffle('');

		expect((view.getByRole('textbox') as HTMLTextAreaElement).maxLength).toBe(20000);
	});

	test('같은 후보가 다시 뽑히면 회차가 바뀐 결과를 알린다', async () => {
		const view = renderRaffle('사과');
		const button = view.getByTestId('raffle-draw');

		await fireEvent.click(button);
		const first = view.getByTestId('raffle-result').textContent;
		await fireEvent.click(button);
		const second = view.getByTestId('raffle-result').textContent;

		expect(first).toContain('사과');
		expect(second).toContain('사과');
		expect(second).not.toBe(first);
		expect(view.getByTestId('raffle-result').closest('[aria-live="polite"]')?.getAttribute('aria-atomic')).toBe('true');
	});

	test('폭죽이 끝나기 전에는 다시 터뜨리지 않는다', async () => {
		const view = renderRaffle('사과');
		const button = view.getByTestId('raffle-draw');

		await fireEvent.click(button);
		await fireEvent.click(button);
		await vi.advanceTimersByTimeAsync(3000);
		await fireEvent.click(button);

		expect(confetti).toHaveBeenCalledTimes(2);
	});
});

describe('체크리스트', () => {
	test('추가한 항목을 바로 저장한다', async () => {
		const view = renderChecklist([]);
		const input = view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem });

		await fireEvent.update(input, '우유');
		await fireEvent.submit(input.closest('form')!);

		expect(lastSavedItems(view)).toEqual(['우유:false']);
	});

	test('체크한 상태를 저장한다', async () => {
		const view = renderChecklist(twoItems());

		await fireEvent.click(view.getByRole('checkbox', { name: '우유' }));

		expect(lastSavedItems(view)).toEqual(['우유:true', '빵:false']);
	});

	test('수정한 내용을 저장한다', async () => {
		const view = renderChecklist(twoItems());
		const input = view.getByRole('textbox', { name: `${i18n.ts.edit}: 우유` });

		await fireEvent.update(input, '두유');
		await fireEvent.change(input);

		expect(lastSavedItems(view)).toEqual(['두유:false', '빵:false']);
	});

	test('삭제한 항목을 빼고 저장한다', async () => {
		const view = renderChecklist(twoItems());

		await fireEvent.click(view.getByRole('button', { name: `${i18n.ts.remove}: 우유` }));

		expect(lastSavedItems(view)).toEqual(['빵:false']);
	});

	test('순서 손잡이에서 키보드로 연 메뉴로 항목을 옮긴다', async () => {
		const popupMenu = vi.spyOn(os, 'popupMenu').mockResolvedValue(undefined);
		const view = renderChecklist(twoItems());
		const handle = view.getByRole('button', { name: `${i18n.ts._widgets._checklist.reorderItem}: 우유` });

		await fireEvent.keyDown(handle, { key: 'Enter' });
		const items = popupMenu.mock.calls[0][0] as any[];
		items.find(x => x.text === i18n.ts._widgets._checklist.moveDown).action();
		await nextTick();

		expect(popupMenu.mock.calls[0][1]).toBe(handle);
		expect(document.activeElement).toBe(handle);
		expect(lastSavedItems(view)).toEqual(['빵:false', '우유:false']);
	});

	test('순서 손잡이의 마우스 설명에는 끌기 안내를 넣는다', () => {
		const view = renderChecklist(twoItems());

		const handle = view.getByRole('button', { name: `${i18n.ts._widgets._checklist.reorderItem}: 우유` });

		expect(handle.title).toBe(i18n.ts._widgets._checklist.reorder);
	});

	test('항목이 1개이면 순서 손잡이를 쓸 수 없다', async () => {
		const popupMenu = vi.spyOn(os, 'popupMenu').mockResolvedValue(undefined);
		const view = renderChecklist(twoItems().slice(0, 1));

		await fireEvent.click(view.getByTestId('checklist-item').firstElementChild!);

		expect(popupMenu).not.toHaveBeenCalled();
		expect(view.queryByRole('button', { name: `${i18n.ts._widgets._checklist.reorderItem}: 우유` })).toBeNull();
		expect(view.queryByTitle(i18n.ts._widgets._checklist.reorder)).toBeNull();
	});

	test('체크박스는 브라우저 기본 버튼 모양을 쓰지 않는다', () => {
		const view = renderChecklist(twoItems());

		const checkbox = view.getByRole('checkbox', { name: '우유' });

		expect(checkbox.classList).toContain('_button');
	});

	test('항목 입력란은 200자까지 받는다', () => {
		const view = renderChecklist(twoItems());

		expect(view.getAllByRole('textbox').map(x => (x as HTMLInputElement).maxLength)).toEqual([200, 200, 200]);
	});

	function itemField(view: ReturnType<typeof render>, text = '우유') {
		return view.getByRole('textbox', { name: `${i18n.ts.edit}: ${text}` }) as HTMLTextAreaElement;
	}

	// 줄바꿈되는 입력란의 높이는 같은 내용을 담은 부모의 data-value가 정한다.
	const sizingText = (field: HTMLElement) => field.parentElement!.dataset.value;

	test('항목 내용은 여러 줄로 보일 수 있는 입력란에 담는다', () => {
		const view = renderChecklist(twoItems());

		const field = itemField(view);

		expect(field.tagName).toBe('TEXTAREA');
		expect(field.getAttribute('rows')).toBe('1');
		expect(sizingText(field)).toBe('우유');
	});

	test('입력하는 동안 입력란의 높이 기준을 함께 바꾼다', async () => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);

		await fireEvent.update(field, '저지방 우유');

		expect(sizingText(field)).toBe('저지방 우유');
	});

	test('붙여넣은 줄바꿈은 공백으로 바꾸고 커서 위치를 유지한다', async () => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		field.value = '두유\n한 팩\n우유';
		field.setSelectionRange(6, 6);

		await fireEvent.input(field);

		expect(field.value).toBe('두유 한 팩 우유');
		expect(field.selectionStart).toBe(6);
		expect(sizingText(field)).toBe('두유 한 팩 우유');
	});

	test('Enter는 줄을 바꾸지 않고 편집한 내용을 저장하며 포커스를 뺀다', async () => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		await fireEvent.update(field, '두유');

		const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
		field.dispatchEvent(enter);
		await nextTick();
		await fireEvent.change(field);

		expect(enter.defaultPrevented).toBe(true);
		expect(lastSavedItems(view)).toEqual(['두유:false', '빵:false']);
		expect(view.emitted('updateProps')).toHaveLength(1);
		expect(document.activeElement).not.toBe(field);
	});

	test('조합 중인 Enter로는 저장하지 않는다', async () => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		await fireEvent.update(field, '두유');

		await fireEvent.keyDown(field, { key: 'Enter', isComposing: true });

		expect(view.emitted('updateProps')).toBeUndefined();
	});

	test('줄바꿈 입력은 막는다', () => {
		const view = renderChecklist(twoItems());
		const event = new InputEvent('beforeinput', { inputType: 'insertLineBreak', cancelable: true });

		itemField(view).dispatchEvent(event);

		expect(event.defaultPrevented).toBe(true);
	});

	test.each([
		['비우면 원래 내용으로 되돌린다', '  ', '우유'],
		['앞뒤 공백만 더하면 저장하지 않고 공백을 뺀다', ' 우유 ', '우유'],
	])('항목을 %s', async (_, input, expected) => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);

		await fireEvent.update(field, input);
		await fireEvent.change(field);

		expect(field.value).toBe(expected);
		expect(sizingText(field)).toBe(expected);
		expect(view.emitted('updateProps')).toBeUndefined();
	});

	test('입력한 항목 입력란에서 포커스가 빠지면 입력란을 새로 만든다', async () => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		await fireEvent.update(field, '  ');
		await fireEvent.change(field);

		field.blur();
		await nextTick();

		expect(itemField(view)).not.toBe(field);
		expect(itemField(view).value).toBe('우유');
	});

	test.each([
		['입력하지 않은 입력란에서 포커스가 빠지면', false, (field: HTMLTextAreaElement) => field.blur()],
		['창만 포커스를 잃어 입력란이 활성 요소로 남으면', true, (field: HTMLTextAreaElement) => field.dispatchEvent(new FocusEvent('blur'))],
	])('%s 입력란을 그대로 둔다', async (_, type, leave) => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		if (type) await fireEvent.input(field);

		leave(field);
		await nextTick();

		expect(itemField(view)).toBe(field);
	});

	test('추가 입력란은 추가한 뒤에도 포커스를 두고, 포커스가 빠지면 새로 만든다', async () => {
		const view = renderChecklist(twoItems());
		const adder = () => view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem });
		const input = adder();
		input.focus();
		await fireEvent.update(input, '두유');
		await fireEvent.submit(input.closest('form')!);
		const focused = document.activeElement;

		input.blur();
		await nextTick();

		expect(focused).toBe(input);
		expect(adder()).not.toBe(input);
	});

	test('줄바꿈이 있는 글을 붙여넣으면 공백으로 바꾼 글을 편집 명령으로 넣는다', () => {
		const execCommand = vi.fn(() => true);
		Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
		const view = renderChecklist(twoItems());
		const paste = new Event('paste', { cancelable: true });
		Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '두유\r\n한 팩\n' } });

		itemField(view).dispatchEvent(paste);

		expect(execCommand).toHaveBeenCalledExactlyOnceWith('insertText', false, '두유 한 팩 ');
		expect(paste.defaultPrevented).toBe(true);
		delete (document as any).execCommand;
	});

	test.each(['historyUndo', 'historyRedo'])('값을 코드로 바꾼 입력란에서는 %s를 막는다', async (inputType) => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		const before = new InputEvent('beforeinput', { inputType, cancelable: true });
		field.dispatchEvent(before);
		await fireEvent.update(field, '  ');
		await fireEvent.change(field);

		const after = new InputEvent('beforeinput', { inputType, cancelable: true });
		field.dispatchEvent(after);

		expect(before.defaultPrevented).toBe(false);
		expect(after.defaultPrevented).toBe(true);
	});

	test('항목이 100개이면 더 추가할 수 없다', async () => {
		const view = renderChecklist(Array.from({ length: 100 }, (_, i) => ({ id: `i${i}`, text: `${i}`, done: false })));
		const input = view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem });

		await fireEvent.update(input, '우유');
		await fireEvent.submit(input.closest('form')!);

		expect(view.emitted('updateProps')).toBeUndefined();
	});

	test('항목을 다른 목록의 빈 놓기 영역에 놓아도 옮기지 않는다', async () => {
		const view = renderChecklist(twoItems());
		const onUpdate = vi.fn();
		const target = render(MkDraggable, { props: { 'modelValue': [], 'direction': 'vertical', 'group': 'MkWidgets', 'onUpdate:modelValue': onUpdate } });
		const data = new Map<string, string>();
		const dataTransfer = {
			get types() { return [...data.keys()]; },
			setData: (type: string, value: string) => data.set(type.toLowerCase(), value),
			getData: (type: string) => data.get(type.toLowerCase()) ?? '',
		};

		await fireEvent.dragStart(view.getAllByTitle(i18n.ts._widgets._checklist.reorder)[0], { dataTransfer });
		await fireEvent.drop(target.container.firstElementChild!.firstElementChild!, { dataTransfer });

		expect(onUpdate).not.toHaveBeenCalled();
		expect(view.emitted('updateProps')).toBeUndefined();
	});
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
