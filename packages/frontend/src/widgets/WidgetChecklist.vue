<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<MkContainer :showHeader="widgetProps.showHeader" data-testid="mkw-checklist" class="mkw-checklist">
	<template #icon><i class="ti ti-list-check"></i></template>
	<template #header>{{ i18n.ts._widgets.checklist }}</template>

	<div :class="$style.root">
		<MkDraggable
			v-if="items.length > 0"
			:modelValue="items"
			direction="vertical"
			manualDragStart
			strictGroup
			confineItems
			@update:modelValue="v => update(v)"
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
						@click="update(setItemDone(items, item.id, !item.done))"
					><i :class="item.done ? 'ti ti-square-check' : 'ti ti-square'"></i></button>
					<!-- 입력란의 높이는 같은 내용을 담은 data-value가 정해, 폭이 바뀌어도 전체가 보인다 -->
					<div :class="$style.textWrap" :data-value="item.text">
						<textarea
							:key="fieldKeys[item.id] ?? 0"
							:class="$style.text"
							rows="1"
							:value="item.text"
							:maxlength="CHECKLIST_ITEM_MAX_LENGTH"
							:aria-label="`${i18n.ts.edit}: ${item.text}`"
							@beforeinput="onBeforeInput"
							@paste="onItemPaste"
							@input="onItemInput"
							@blur="onItemBlur(item.id, $event)"
							@keydown.enter="onItemEnter(item, $event)"
							@change="onEdit(item, $event)"
							@dragstart.stop.prevent
						></textarea>
					</div>
					<button class="_button" :class="$style.remove" :aria-label="`${i18n.ts.remove}: ${item.text}`" @click="update(removeItem(items, item.id))"><i class="ti ti-x"></i></button>
				</div>
			</template>
		</MkDraggable>
		<form :class="$style.adder" @submit.prevent="add">
			<input :key="adderKey" v-model="newText" :class="$style.newText" type="text" :placeholder="i18n.ts._widgets._checklist.addItem" :maxlength="CHECKLIST_ITEM_MAX_LENGTH" :aria-label="i18n.ts._widgets._checklist.addItem" @input="markEdited" @blur="onAdderBlur">
			<MkButton small primary type="submit" :disabled="newText.trim() === '' || full" :aria-label="i18n.ts.add"><i class="ti ti-plus"></i></MkButton>
		</form>
		<MkInfo v-if="full && warning == null">{{ i18n.tsx._widgets._checklist.maxItems({ n: CHECKLIST_MAX_ITEMS }) }}</MkInfo>
		<MkInfo v-if="warning != null" warn>{{ warning }}</MkInfo>
	</div>
</MkContainer>
</template>

<script lang="ts" setup>
import { computed, nextTick, ref } from 'vue';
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

function update(newItems: ChecklistItem[]) {
	set(newItems, 0);
}

function add() {
	if (newText.value.trim() === '' || full.value) return;
	update(addItem(items.value, newText.value, genId()));
	newText.value = '';
}

// 브라우저의 실행 취소 기록은 값을 코드로 바꿔도 남아, 나중의 실행 취소가 지웠던 글자를 겹쳐 넣는다.
// 포커스가 빠진 입력란은 새로 만들어 기록이 가리킬 곳을 없앤다.
const fieldKeys = ref<Record<string, number>>({});
const adderKey = ref(0);

function markEdited(ev: Event) {
	(ev.target as HTMLElement).dataset.edited = 'true';
}

function isLeftAfterEdit(ev: Event) {
	const field = ev.target as HTMLElement;
	// 창만 포커스를 잃은 경우에는 돌아와 이어서 쓸 수 있게 둔다.
	return field.dataset.edited != null && window.document.activeElement !== field;
}

function onItemBlur(id: string, ev: Event) {
	if (isLeftAfterEdit(ev)) fieldKeys.value[id] = (fieldKeys.value[id] ?? 0) + 1;
}

function onAdderBlur(ev: Event) {
	if (isLeftAfterEdit(ev)) adderKey.value++;
}

// 포커스를 둔 채 값을 코드로 바꾼 입력란은 새로 만들기 전까지 실행 취소를 막는다.
function rewrite(field: HTMLTextAreaElement, value: string) {
	if (field.value === value) return;
	field.value = value;
	field.dataset.rewritten = 'true';
}

function syncHeight(field: HTMLTextAreaElement) {
	if (field.parentElement != null) field.parentElement.dataset.value = field.value;
}

// 항목은 한 줄의 글이다. 화면에서만 여러 줄로 보인다.
function onBeforeInput(ev: Event) {
	const { inputType } = ev as InputEvent;
	const rewritten = (ev.target as HTMLElement).dataset.rewritten != null;
	if (inputType === 'insertLineBreak' || inputType === 'insertParagraph' || (rewritten && (inputType === 'historyUndo' || inputType === 'historyRedo'))) ev.preventDefault();
}

// 편집 명령으로 넣으면 실행 취소 기록이 입력란의 값과 어긋나지 않는다.
function onItemPaste(ev: ClipboardEvent) {
	const pasted = ev.clipboardData?.getData('text/plain') ?? '';
	if (!/[\r\n]/.test(pasted)) return;
	if (window.document.execCommand('insertText', false, pasted.replace(/\r\n|[\r\n]/g, ' '))) ev.preventDefault();
}

function onItemInput(ev: Event) {
	const field = ev.target as HTMLTextAreaElement;
	markEdited(ev);
	if (field.value.includes('\n')) {
		// 끌어다 놓기 등으로 들어온 줄바꿈은 공백으로 바꾼다. 글자 수가 같으므로 커서는 그 자리에 둔다.
		const { selectionStart, selectionEnd } = field;
		rewrite(field, field.value.replaceAll('\n', ' '));
		field.setSelectionRange(selectionStart, selectionEnd);
	}
	syncHeight(field);
}

function onItemEnter(item: ChecklistItem, ev: KeyboardEvent) {
	// 글자를 조합하는 중의 Enter는 입력기가 처리한다.
	if (ev.isComposing || ev.keyCode === 229) return;
	ev.preventDefault();
	onEdit(item, ev);
	// 휴대폰의 화면 키보드가 내려가도록 포커스를 뺀다.
	(ev.target as HTMLTextAreaElement).blur();
}

function onEdit(item: ChecklistItem, ev: Event) {
	const field = ev.target as HTMLTextAreaElement;
	// 비운 채로 두면 원래 내용으로 되돌린다. 삭제는 삭제 버튼으로 한다.
	// Enter로 저장한 뒤 change가 다시 올 수 있으므로 지금 저장된 내용과 비교한다.
	const current = items.value.find(x => x.id === item.id)?.text ?? item.text;
	const text = field.value.trim() || current;
	rewrite(field, text);
	syncHeight(field);
	if (text !== current) update(setItemText(items.value, item.id, text));
}

function move(id: string, delta: number, handle: HTMLElement) {
	update(moveItem(items.value, id, delta));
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
