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
					<input :class="$style.text" type="text" :value="item.text" :maxlength="CHECKLIST_ITEM_MAX_LENGTH" :aria-label="`${i18n.ts.edit}: ${item.text}`" @change="onEdit(item, $event)" @dragstart.stop.prevent>
					<button class="_button" :class="$style.remove" :aria-label="`${i18n.ts.remove}: ${item.text}`" @click="update(removeItem(items, item.id))"><i class="ti ti-x"></i></button>
				</div>
			</template>
		</MkDraggable>
		<form :class="$style.adder" @submit.prevent="add">
			<input v-model="newText" :class="$style.text" type="text" :placeholder="i18n.ts._widgets._checklist.addItem" :maxlength="CHECKLIST_ITEM_MAX_LENGTH" :aria-label="i18n.ts._widgets._checklist.addItem">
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

function onEdit(item: ChecklistItem, ev: Event) {
	const input = ev.target as HTMLInputElement;
	if (input.value.trim() === '') {
		// 비운 채로 두면 원래 내용으로 되돌린다. 삭제는 삭제 버튼으로 한다.
		input.value = item.text;
		return;
	}
	update(setItemText(items.value, item.id, input.value));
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
	align-items: center;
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

.text {
	flex: 1;
	min-width: 0;
	padding: 6px 4px;
	color: var(--MI_THEME-fg);
	background: transparent;
	border: none;
	border-bottom: solid 1px transparent;
	font: inherit;
	font-size: 0.9em;
	outline: none;

	&:focus {
		border-bottom-color: var(--MI_THEME-accent);
	}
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

	> .text {
		border-bottom-color: var(--MI_THEME-divider);
	}
}
</style>
