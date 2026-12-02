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

	test('상한을 넘는 내용은 저장하지 않고 위젯 안에 상한과 글자 수를 보인다', async () => {
		const { view, textarea } = renderMemo({ text: '' });

		await fireEvent.update(textarea, 'a'.repeat(20001));
		await vi.advanceTimersByTimeAsync(1000);
		await fireEvent.update(textarea, 'a'.repeat(20002));
		await vi.advanceTimersByTimeAsync(1000);

		expect(view.emitted('updateProps')).toBeUndefined();
		expect(textarea.value).toHaveLength(20002);
		expect(view.queryByText(i18n.tsx._widgets.contentTooLong({ max: 20000, n: 20002 }))).not.toBeNull();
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
		await fireEvent.blur(input);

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

	test('항목 입력란은 200자까지 받는다', () => {
		const view = renderChecklist(twoItems());

		expect(view.getAllByRole('textbox').map(x => (x as HTMLInputElement).maxLength)).toEqual([200, 200, 200]);
	});

	function itemField(view: ReturnType<typeof render>, text = '우유') {
		return view.getByRole('textbox', { name: `${i18n.ts.edit}: ${text}` }) as HTMLTextAreaElement;
	}

	async function editAndLeave(view: ReturnType<typeof render>, value: string) {
		const field = itemField(view);
		field.focus();
		await fireEvent.update(field, value);
		field.blur();
		await nextTick();
	}

	test('Enter로 편집을 끝내면 한 번 저장하고 다른 곳에 포커스를 주지 않는다', async () => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		await fireEvent.update(field, '두유');

		await fireEvent.keyDown(field, { key: 'Enter' });

		expect(lastSavedItems(view)).toEqual(['두유:false', '빵:false']);
		expect(view.emitted('updateProps')).toHaveLength(1);
		expect(document.activeElement).toBe(document.body);
	});

	test('조합 중인 Enter는 편집을 끝내지 않는다', async () => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		await fireEvent.update(field, '두유');

		await fireEvent.keyDown(field, { key: 'Enter', isComposing: true });

		expect(document.activeElement).toBe(field);
		expect(view.emitted('updateProps')).toBeUndefined();
	});

	test.each([
		['줄바꿈이 든 글은 공백으로 바꿔', '두유\n한 팩\n', '두유 한 팩'],
		['앞뒤 공백을 빼고', '  두유 ', '두유'],
	])('%s 저장한다', async (_, input, expected) => {
		const view = renderChecklist(twoItems());

		await editAndLeave(view, input);

		expect(lastSavedItems(view)).toEqual([`${expected}:false`, '빵:false']);
		expect(itemField(view, expected).value).toBe(expected);
	});

	test.each([
		['비우고', '  '],
		['앞뒤 공백만 더하고', ' 우유 '],
	])('%s 포커스를 빼면 저장하지 않고 원래 내용이 보인다', async (_, input) => {
		const view = renderChecklist(twoItems());

		await editAndLeave(view, input);

		expect(itemField(view).value).toBe('우유');
		expect(view.emitted('updateProps')).toBeUndefined();
	});

	test.each([
		['  ', undefined],
		['우유 ', undefined],
		['우유\n두유', ['우유 두유:false', '빵:false']],
	])('창만 포커스를 잃으면 입력란은 그대로 두고 다듬은 내용을 저장한다(%j)', async (input, saved) => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		await fireEvent.update(field, input);

		// 창이 포커스를 잃으면 blur는 오지만 입력란은 활성 요소로 남는다.
		field.dispatchEvent(new FocusEvent('blur'));
		await nextTick();

		expect(field.value).toBe(input);
		expect(view.emitted('updateProps') && lastSavedItems(view)).toEqual(saved);
	});

	test('창만 포커스를 잃어도 다듬을 것이 없는 편집은 바로 저장한다', async () => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		await fireEvent.update(field, '두유');

		field.dispatchEvent(new FocusEvent('blur'));
		await nextTick();

		expect(lastSavedItems(view)).toEqual(['두유:false', '빵:false']);
	});

	test('창만 포커스를 잃은 뒤 포커스가 빠지면 다듬은 내용을 보여 준다', async () => {
		const view = renderChecklist(twoItems());
		const field = itemField(view);
		field.focus();
		await fireEvent.update(field, '두유 ');
		field.dispatchEvent(new FocusEvent('blur'));
		await nextTick();

		field.blur();
		await nextTick();

		expect(view.getByRole<HTMLTextAreaElement>('textbox', { name: `${i18n.ts.edit}: 두유` }).value).toBe('두유');
	});

	// 포커스를 둔 채 첫 항목을 고친다
	async function typeFirstItem(view: ReturnType<typeof render>, text: string) {
		const field = itemField(view);
		field.focus();
		await fireEvent.update(field, text);
		return field;
	}

	function fakeDataTransfer() {
		const data = new Map<string, string>();
		return {
			get types() { return [...data.keys()]; },
			setData: (type: string, value: string) => data.set(type.toLowerCase(), value),
			getData: (type: string) => data.get(type.toLowerCase()) ?? '',
		};
	}

	// 첫 항목의 손잡이를 끌어 둘째 항목 아래에 놓는다. 터치 끌기처럼 blur는 없다.
	async function dragFirstBelowSecond(view: ReturnType<typeof render>, between = () => {}) {
		const dataTransfer = fakeDataTransfer();
		const handle = view.getAllByTitle(i18n.ts._widgets._checklist.reorder)[0];
		const target = view.getAllByTestId('checklist-item')[1].parentElement!.nextElementSibling!;
		await fireEvent.dragStart(handle, { dataTransfer });
		between();
		await fireEvent.drop(target, { dataTransfer });
	}

	test('편집 중에 끌어 순서를 바꾸면 편집도 저장한다', async () => {
		const view = renderChecklist(twoItems());
		await typeFirstItem(view, '두유');

		await dragFirstBelowSecond(view);

		expect(lastSavedItems(view)).toEqual(['빵:false', '두유:false']);
	});

	test('끄는 중에 저장한 편집은 놓은 뒤에도 남는다', async () => {
		const view = renderChecklist(twoItems());
		await typeFirstItem(view, '두유');

		await dragFirstBelowSecond(view, () => window.dispatchEvent(new Event('pagehide')));

		expect(lastSavedItems(view)).toEqual(['빵:false', '두유:false']);
	});

	test.each([
		['다른 항목을 체크하면', (view: ReturnType<typeof render>) => fireEvent.click(view.getByRole('checkbox', { name: '빵' })), ['두유:false', '빵:true']],
		['다른 항목을 지우면', (view: ReturnType<typeof render>) => fireEvent.click(view.getByRole('button', { name: `${i18n.ts.remove}: 빵` })), ['두유:false']],
		['페이지를 떠나면', () => window.dispatchEvent(new Event('pagehide')), ['두유:false', '빵:false']],
		['문서가 숨겨지면', () => {
			vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
			document.dispatchEvent(new Event('visibilitychange'));
		}, ['두유:false', '빵:false']],
		['위젯이 사라지면', (view: ReturnType<typeof render>) => view.unmount(), ['두유:false', '빵:false']],
	])('편집 중에 %s 편집도 저장한다', async (_, act, expected) => {
		const view = renderChecklist(twoItems());
		await typeFirstItem(view, '두유');

		await act(view);

		expect(lastSavedItems(view)).toEqual(expected);
	});

	test('편집 중에 항목을 추가하면 편집도 저장한다', async () => {
		const view = renderChecklist(twoItems());
		await typeFirstItem(view, '두유');
		const input = view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem });

		await fireEvent.update(input, '달걀');
		await fireEvent.submit(input.closest('form')!);

		expect(lastSavedItems(view)).toEqual(['두유:false', '빵:false', '달걀:false']);
	});

	test('편집 중에 위젯 내용이 바뀌면 입력란을 그대로 두고, 포커스가 빠질 때 바뀐 내용에 편집을 더해 저장한다', async () => {
		const view = renderChecklist(twoItems());
		const field = await typeFirstItem(view, '두유 ');

		await view.rerender({ widget: { id: 'w3', data: { items: [twoItems()[0], { id: 'i2', text: '식빵', done: true }] } } });
		await nextTick();
		const shown = field.value;
		const savedBeforeBlur = view.emitted('updateProps');
		field.blur();
		await nextTick();

		expect(shown).toBe('두유 ');
		expect(savedBeforeBlur).toBeUndefined();
		expect(lastSavedItems(view)).toEqual(['두유:false', '식빵:true']);
	});

	test('저장한 뒤 이어서 친 내용도 저장한다', async () => {
		const view = renderChecklist(twoItems());
		const field = await typeFirstItem(view, '두유 ');
		window.dispatchEvent(new Event('pagehide'));
		await nextTick();

		await fireEvent.update(field, '두유 한 팩');
		window.dispatchEvent(new Event('pagehide'));

		expect(lastSavedItems(view)).toEqual(['두유 한 팩:false', '빵:false']);
	});

	test('저장한 뒤 다른 곳에서 그 항목이 바뀌면 바뀐 내용을 보여 준다', async () => {
		const view = renderChecklist(twoItems());
		const field = await typeFirstItem(view, '두유 ');
		window.dispatchEvent(new Event('pagehide'));
		await nextTick();

		await view.rerender({ widget: { id: 'w3', data: { items: [{ id: 'i1', text: '치즈', done: false }, twoItems()[1]] } } });
		await nextTick();

		expect(field.value).toBe('치즈');
	});

	test('고치는 중에 다른 곳에서 지워진 항목이 같은 ID로 돌아와도 예전 편집이 적용되지 않는다', async () => {
		const view = renderChecklist(twoItems());
		await typeFirstItem(view, '두유');
		await view.rerender({ widget: { id: 'w3', data: { items: [twoItems()[1]] } } });
		window.dispatchEvent(new Event('pagehide'));

		await view.rerender({ widget: { id: 'w3', data: { items: twoItems() } } });
		window.dispatchEvent(new Event('pagehide'));
		await nextTick();

		expect(view.emitted('updateProps')).toBeUndefined();
		expect(itemField(view).value).toBe('우유');
	});

	test.each([
		['historyUndo', true],
		['historyRedo', true],
		['insertText', false],
	])('추가 입력란의 %s 입력을 막는지(%s)', (inputType, blocked) => {
		const view = renderChecklist(twoItems());
		const input = view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem });
		const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true });

		input.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(blocked);
	});

	// 편집 중인 첫 항목의 행
	function editFirstItem(view: ReturnType<typeof render>) {
		const field = itemField(view);
		field.focus();
		return view.getAllByTestId('checklist-item')[0];
	}

	test.each(['mouseup', 'pointercancel', 'contextmenu', 'dragend'])('편집 중에 위젯 바깥을 누르면 %s까지 행의 높이를 붙잡는다', async (release) => {
		const view = renderChecklist(twoItems());
		const row = editFirstItem(view);

		await fireEvent.pointerDown(document.body);
		const held = row.style.height;
		window.dispatchEvent(new Event(release));
		vi.runAllTimers();

		expect(held).not.toBe('');
		expect(row.style.height).toBe('');
	});

	test('편집 중인 행 안을 누르면 그 행의 높이를 붙잡지 않는다', async () => {
		const view = renderChecklist(twoItems());
		const row = editFirstItem(view);

		await fireEvent.pointerDown(view.getAllByTitle(i18n.ts._widgets._checklist.reorder)[0]);

		expect(row.style.height).toBe('');
	});

	test('편집 중에 비활성 버튼을 누르면 pointerup까지 행의 높이를 붙잡는다', async () => {
		const view = renderChecklist(twoItems());
		const row = editFirstItem(view);
		const button = view.getByRole('button', { name: i18n.ts.add }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);

		await fireEvent.pointerDown(button.querySelector('i') ?? button);
		const held = row.style.height;
		window.dispatchEvent(new Event('pointerup'));
		vi.runAllTimers();

		expect(held).not.toBe('');
		expect(row.style.height).toBe('');
	});

	test('체크리스트 밖의 입력란을 쓰는 중에는 누름에 손대지 않는다', async () => {
		renderChecklist(twoItems());
		const outside = document.createElement('div');
		outside.innerHTML = '<div><textarea></textarea></div>';
		document.body.append(outside);
		outside.querySelector('textarea')!.focus();

		await fireEvent.pointerDown(document.body);
		const height = outside.style.height;
		outside.remove();

		expect(height).toBe('');
	});

	test('추가한 뒤에도 추가 입력란에 포커스를 둔다', async () => {
		const view = renderChecklist(twoItems());
		const input = view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem });
		input.focus();
		await fireEvent.update(input, '두유');

		await fireEvent.submit(input.closest('form')!);

		expect(document.activeElement).toBe(input);
	});

	test.each([
		['첫 항목', '우유', '빵'],
		['끝 항목', '빵', '우유'],
	])('%s을 지우면 남은 이웃 항목의 체크박스에 포커스를 둔다', async (_, removed, neighbor) => {
		const view = renderChecklist(twoItems());
		const button = view.getByRole('button', { name: `${i18n.ts.remove}: ${removed}` });
		button.focus();

		await fireEvent.click(button);
		await nextTick();

		expect(document.activeElement).toBe(view.getByRole('checkbox', { name: neighbor }));
	});

	test('마지막 남은 항목을 지우면 추가 입력란에 포커스를 둔다', async () => {
		const view = renderChecklist(twoItems().slice(0, 1));
		const button = view.getByRole('button', { name: `${i18n.ts.remove}: 우유` });
		button.focus();

		await fireEvent.click(button);
		await nextTick();

		expect(document.activeElement).toBe(view.getByRole('textbox', { name: i18n.ts._widgets._checklist.addItem }));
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
