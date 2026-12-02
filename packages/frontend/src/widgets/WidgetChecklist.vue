<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<MkContainer :showHeader="widgetProps.showHeader" data-testid="mkw-checklist" class="mkw-checklist">
	<template #icon><i class="ti ti-list-check"></i></template>
	<template #header>{{ i18n.ts._widgets.checklist }}</template>

	<div ref="root" :class="$style.root">
		<MkDraggable
			v-if="items.length > 0"
			:modelValue="items"
			direction="vertical"
			manualDragStart
			strictGroup
			confineItems
			@update:modelValue="reorder"
		>
			<template #default="{ item, dragStart }">
				<div :class="[$style.item, { [$style.done]: item.done }]" data-testid="checklist-item">
					<span
						v-if="items.length > 1"
						:class="$style.handle"
						role="button"
						tabindex="0"
						aria-haspopup="menu"
						:aria-label="`${i18n.ts._widgets._checklist.reorderItem}: ${item.text}`"
						draggable="true"
						:title="i18n.ts._widgets._checklist.reorder"
						@dragstart.stop="dragStart"
						@contextmenu.stop.prevent
						@click="openReorderMenu(item, $event)"
						@keydown.enter.prevent="openReorderMenu(item, $event)"
						@keydown.space.prevent="openReorderMenu(item, $event)"
					><i class="ti ti-grip-vertical"></i></span>
					<!-- 항목이 하나면 옮길 곳이 없으므로 자리만 남긴다 -->
					<span v-else :class="[$style.handle, $style.handleDisabled]" aria-hidden="true"><i class="ti ti-grip-vertical"></i></span>
					<button
						role="checkbox"
						class="_button"
						:class="$style.check"
						:aria-checked="item.done"
						:aria-label="item.text"
						@click="commit(setItemDone(items, item.id, !item.done))"
					>
						<i :class="item.done ? 'ti ti-square-check' : 'ti ti-square'"></i>
					</button>
					<!-- 입력란의 높이는 같은 내용을 담은 data-value가 정해, 폭이 바뀌어도 전체가 보인다 -->
					<div :key="fieldKeys[item.id] ?? 0" :class="$style.textWrap" :data-value="shownText(item)">
						<textarea
							:class="$style.text"
							rows="1"
							:value="shownText(item)"
							:maxlength="CHECKLIST_ITEM_MAX_LENGTH"
							:aria-label="`${i18n.ts.edit}: ${item.text}`"
							@beforeinput="onBeforeInput"
							@input="onItemInput(item, $event)"
							@keydown.enter="onItemEnter"
							@blur="onItemBlur(item, $event)"
							@dragstart.stop.prevent
						></textarea>
					</div>
					<button class="_button" :class="$style.remove" :aria-label="`${i18n.ts.remove}: ${item.text}`" @click="remove(item.id)"><i class="ti ti-x"></i></button>
				</div>
			</template>
		</MkDraggable>
		<form :class="$style.adder" @submit.prevent="add">
			<input ref="adder" v-model="newText" :class="$style.newText" type="text" :placeholder="i18n.ts._widgets._checklist.addItem" :maxlength="CHECKLIST_ITEM_MAX_LENGTH" :aria-label="i18n.ts._widgets._checklist.addItem" @beforeinput="onAdderBeforeInput">
			<MkButton small primary type="submit" :disabled="newText.trim() === '' || full" :aria-label="i18n.ts.add"><i class="ti ti-plus"></i></MkButton>
		</form>
		<MkInfo v-if="full && warning == null">{{ i18n.tsx._widgets._checklist.maxItems({ n: CHECKLIST_MAX_ITEMS }) }}</MkInfo>
		<MkInfo v-if="warning != null" warn>{{ warning }}</MkInfo>
	</div>
</MkContainer>
</template>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import { useWidgetPropsManager } from './widget.js';
import { useWidgetContent } from './use-widget-content.js';
import type { WidgetComponentEmits, WidgetComponentExpose, WidgetComponentProps } from './widget.js';
import type { FormWithDefault, GetFormResultType } from '@/utility/form.js';
import type { ChecklistItem } from '@/utility/checklist.js';
import MkContainer from '@/components/MkContainer.vue';
import MkInfo from '@/components/MkInfo.vue';
import * as os from '@/os.js';
import { CHECKLIST_ITEM_MAX_LENGTH, CHECKLIST_MAX_ITEMS, WIDGET_CONTENT_KEYS } from '@/utility/widget-content.js';
import { i18n } from '@/i18n.js';
import MkButton from '@/components/MkButton.vue';
import MkDraggable from '@/components/MkDraggable.vue';
import { addItem, moveItem, removeItem, setItemDone, setItemText } from '@/utility/checklist.js';
import { genId } from '@/utility/id.js';

const name = 'checklist';

const widgetPropsDef = {
	showHeader: {
		type: 'boolean',
		label: i18n.ts._widgetOptions.showHeader,
		default: true,
	},
	items: {
		type: 'array',
		default: null as ChecklistItem[] | null,
		required: false,
		hidden: true,
	},
} satisfies FormWithDefault;

type WidgetProps = GetFormResultType<typeof widgetPropsDef>;

const props = defineProps<WidgetComponentProps<WidgetProps>>();
const emit = defineEmits<WidgetComponentEmits<WidgetProps>>();

const { widgetProps, configure } = useWidgetPropsManager(name,
	widgetPropsDef,
	props,
	emit,
	{ contentKeys: [WIDGET_CONTENT_KEYS.checklist] },
);

const { value: items, warning, set } = useWidgetContent(WIDGET_CONTENT_KEYS.checklist, widgetProps, props.widget?.id, emit, {
	fallback: () => [],
	validate: value => {
		if (value.length > CHECKLIST_MAX_ITEMS) return i18n.tsx._widgets._checklist.maxItems({ n: CHECKLIST_MAX_ITEMS });
		const long = value.find(item => item.text.length > CHECKLIST_ITEM_MAX_LENGTH);
		return long == null ? null : i18n.tsx._widgets.contentTooLong({ max: CHECKLIST_ITEM_MAX_LENGTH, n: long.text.length });
	},
});
const newText = ref('');
const full = computed(() => items.value.length >= CHECKLIST_MAX_ITEMS);
const root = useTemplateRef('root');
const adder = useTemplateRef('adder');

// 항목 입력란에서 친 글. dirty는 아직 저장하지 않았다는 뜻이고, saved는 입력란의 글에 대응해 저장된 내용이다.
// 반응형으로 두면 칠 때마다 목록을 다시 그려 아래 항목에 이동 효과가 걸리므로, 보통 객체에 담는다.
const edits: Partial<Record<string, { text: string; saved: string; dirty: boolean }>> = {};

// 목록은 여기에서만 저장하며, 저장하지 않은 편집을 함께 담는다. 터치로 끌 때처럼 포커스가 빠지지 않은 채 목록이 바뀔 수 있다.
function commit(newItems: ChecklistItem[] = items.value) {
	let result = newItems;
	for (const [id, edit] of Object.entries(edits)) {
		const item = result.find(x => x.id === id);
		if (item == null) delete edits[id];
		if (edit?.dirty !== true || item == null) continue;
		// 붙여넣거나 끌어다 놓은 줄바꿈은 공백으로 바꾼다. 비운 채로 두면 원래 내용이 남는다. 삭제는 삭제 버튼으로 한다.
		const text = edit.text.replace(/\s*\n\s*/g, ' ').trim() || item.text;
		edit.saved = text;
		edit.dirty = false;
		if (text !== item.text) result = setItemText(result, id, text);
	}
	if (result !== items.value) set(result, 0);
}

// 입력란에는 친 글을 그대로 둔다. 다듬은 값으로 바꾸지 않는다. 저장한 뒤 다른 곳에서 내용이 바뀌면 바뀐 내용을 보여 준다.
function shownText(item: ChecklistItem) {
	const edit = edits[item.id];
	return edit != null && (edit.dirty || edit.saved === item.text) ? edit.text : item.text;
}

// 놓인 항목은 끌기를 시작할 때의 복사본이라, 순서만 받고 내용은 지금 목록에서 가져온다.
function reorder(newItems: ChecklistItem[]) {
	commit(newItems.map(x => items.value.find(item => item.id === x.id)).filter(x => x != null));
}

// 포커스를 둔 채 페이지를 떠날 수 있다.
const onPageHide = () => commit();
const onVisibilityChange = () => {
	if (window.document.visibilityState === 'hidden') commit();
};
onMounted(() => {
	window.addEventListener('pagehide', onPageHide);
	window.document.addEventListener('visibilitychange', onVisibilityChange);
});
// unmount가 끝난 뒤에는 emit이 전달되지 않으므로 그 전에 저장한다.
onBeforeUnmount(() => {
	commit();
	window.removeEventListener('pagehide', onPageHide);
	window.document.removeEventListener('visibilitychange', onVisibilityChange);
});

function add() {
	if (newText.value.trim() === '' || full.value) return;
	commit(addItem(items.value, newText.value, genId()));
	newText.value = '';
}

// 추가한 뒤 포커스를 둔 채 칸을 비우므로, 실행 취소·다시 실행은 치지 않은 글자를 겹쳐 넣을 수 있어 받지 않는다.
function onAdderBeforeInput(ev: Event) {
	const { inputType } = ev as InputEvent;
	if (inputType === 'historyUndo' || inputType === 'historyRedo') ev.preventDefault();
}

// 브라우저의 실행 취소 기록은 입력란의 값을 코드로 바꿔도 남아, 나중의 실행 취소가 지웠던 글자를 겹쳐 넣는다.
// 그래서 포커스를 둔 입력란의 값은 코드로 바꾸지 않는다. 포커스가 빠지면 입력란을 새로 만들어 저장된 내용을 보여 준다.
const fieldKeys = ref<Record<string, number>>({});

// 항목은 한 줄의 글이다. 화면에서만 여러 줄로 보인다.
function onBeforeInput(ev: Event) {
	const { inputType } = ev as InputEvent;
	if (inputType === 'insertLineBreak' || inputType === 'insertParagraph') ev.preventDefault();
}

function onItemInput(item: ChecklistItem, ev: Event) {
	const field = ev.target as HTMLTextAreaElement;
	edits[item.id] = { text: field.value, saved: item.text, dirty: true };
	if (field.parentElement != null) field.parentElement.dataset.value = field.value;
}

function onItemEnter(ev: KeyboardEvent) {
	// 글자를 조합하는 중의 Enter는 입력기가 처리한다.
	if (ev.isComposing || ev.keyCode === 229) return;
	ev.preventDefault();
	// 포커스가 빠질 때 저장한다. 휴대폰의 화면 키보드도 내려간다.
	(ev.target as HTMLTextAreaElement).blur();
}

function onItemBlur(item: ChecklistItem, ev: Event) {
	if (edits[item.id] == null) return;
	commit();
	// 창만 포커스를 잃으면 입력란은 활성 요소로 남는다.
	if (window.document.activeElement === ev.target) return;
	delete edits[item.id];
	fieldKeys.value[item.id] = (fieldKeys.value[item.id] ?? 0) + 1;
}

// 누르는 도중에 편집하던 항목의 높이가 바뀌면 아래의 버튼이 밀려 클릭이 빗나간다. 손을 뗄 때까지 높이를 붙잡는다.
function holdEditedRow(ev: PointerEvent) {
	const field = window.document.activeElement;
	if (!(field instanceof HTMLTextAreaElement) || !root.value?.contains(field)) return;
	const row = field.parentElement?.parentElement;
	// 편집하던 행 안의 버튼은 첫 줄에 있어 밀리지 않는다. Firefox는 누르는 순간 누른 요소를 품은 행의 높이를 고정하면 끌기를 시작하지 않는다.
	if (row == null || row.contains(ev.target as Node)) return;
	row.style.height = `${row.offsetHeight}px`;
	row.style.overflow = 'hidden';
	const pressed = new AbortController();
	const release = () => {
		pressed.abort();
		// click은 mouseup에 이어서 온다.
		window.setTimeout(() => {
			row.style.height = '';
			row.style.overflow = '';
		});
	};
	// 터치에서는 pointerup 뒤에 mousedown이 오므로 mouseup을 기다린다. 끌기나 스크롤이 시작되면 pointercancel이 온다.
	window.addEventListener('mouseup', release, { capture: true, signal: pressed.signal });
	window.addEventListener('pointercancel', release, { capture: true, signal: pressed.signal });
	// 오른쪽 버튼이나 길게 누르기로 메뉴가 열리면 mouseup이 오지 않을 수 있다.
	window.addEventListener('contextmenu', release, { capture: true, signal: pressed.signal });
	// WebKit은 끌기를 시작해도 pointercancel과 mouseup이 오지 않는다.
	window.addEventListener('dragend', release, { capture: true, signal: pressed.signal });
	// Firefox는 비활성 버튼의 누름에 pointerdown과 pointerup만 보낸다. 비활성 요소는 클릭을 받지 않으므로 pointerup에 풀어도 된다.
	if ((ev.target as Element).closest(':disabled') != null) window.addEventListener('pointerup', release, { capture: true, signal: pressed.signal });
}

// 위젯 아래에 놓인 것도 밀리므로 화면 어디를 누르든 받는다.
onMounted(() => window.addEventListener('pointerdown', holdEditedRow, true));
onBeforeUnmount(() => window.removeEventListener('pointerdown', holdEditedRow, true));

// 지운 뒤 포커스가 문서로 빠지지 않게 이웃 항목으로 옮긴다. 화면 키보드가 올라오지 않도록 입력란보다 체크박스를 먼저 고른다.
function remove(id: string) {
	const checks = root.value?.querySelectorAll<HTMLElement>('[role="checkbox"]');
	const index = items.value.findIndex(x => x.id === id);
	const next = checks?.[index + 1] ?? checks?.[index - 1] ?? adder.value;
	commit(removeItem(items.value, id));
	nextTick(() => next?.focus());
}

function move(id: string, delta: number, handle: HTMLElement) {
	commit(moveItem(items.value, id, delta));
	// 옮긴 항목에 포커스를 두어 이어서 옮길 수 있게 한다.
	nextTick(() => handle.focus());
}

// 끌 수 없는 환경(키보드, 스크린 리더)에서 순서를 바꾸는 메뉴
function openReorderMenu(item: ChecklistItem, ev: Event) {
	// 이벤트 처리가 끝나면 currentTarget이 비므로 먼저 담아 둔다.
	const handle = ev.currentTarget as HTMLElement;
	const index = items.value.findIndex(x => x.id === item.id);
	os.popupMenu([...(index > 0 ? [{
		icon: 'ti ti-arrow-up',
		text: i18n.ts._widgets._checklist.moveUp,
		action: () => move(item.id, -1, handle),
	}] : []), ...(index < items.value.length - 1 ? [{
		icon: 'ti ti-arrow-down',
		text: i18n.ts._widgets._checklist.moveDown,
		action: () => move(item.id, 1, handle),
	}] : [])], handle);
}

defineExpose<WidgetComponentExpose>({
	name,
	configure,
	id: props.widget ? props.widget.id : null,
});
</script>

<style lang="scss" module>
.root {
	padding: 8px;
}

.item {
	display: flex;
	// 여러 줄인 항목에서도 버튼은 첫 줄에 맞춘다.
	align-items: flex-start;
	line-height: 1.5rem;
}

.handle,
.check,
.remove {
	flex-shrink: 0;
	padding: 8px 6px;
}

.handle {
	cursor: grab;
	opacity: 0.5;
	user-select: none;
	-webkit-user-select: none;
	-webkit-touch-callout: none;
}

.handleDisabled {
	visibility: hidden;
}

.remove {
	opacity: 0.5;
}

.textWrap {
	display: grid;
	grid-template-columns: minmax(0, 1fr);
	flex: 1;
	min-width: 0;
	font-size: 0.9em;

	// 보이지 않는 사본이 줄 수만큼 칸의 높이를 만들고, 입력란이 그 칸을 채운다.
	&::after {
		content: attr(data-value) ' ';
		visibility: hidden;
	}

	> .text,
	&::after {
		grid-area: 1 / 1;
		box-sizing: border-box;
		min-width: 0;
		// 위아래 여백과 줄 높이를 더한 첫 줄의 가운데가 버튼의 가운데와 같다.
		padding: 8px 4px 7px;
		border: none;
		border-bottom: solid 1px transparent;
		font: inherit;
		line-height: 1.5rem;
		letter-spacing: normal;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	> .text {
		display: block;
		width: 100%;
		margin: 0;
		overflow: hidden;
		resize: none;
		border-radius: 0;

		&:focus {
			border-bottom-color: var(--MI_THEME-accent);
		}
	}
}

.text,
.newText {
	color: var(--MI_THEME-fg);
	background: transparent;
	outline: none;
}

.newText {
	flex: 1;
	min-width: 0;
	padding: 6px 4px;
	border: none;
	border-bottom: solid 1px var(--MI_THEME-divider);
	font: inherit;
	font-size: 0.9em;
}

.done {
	.check,
	.text {
		opacity: 0.5;
	}

	.text {
		text-decoration: line-through;
	}
}

.adder {
	display: flex;
	align-items: center;
	gap: 6px;
	padding: 4px 6px 0;
}
</style>
