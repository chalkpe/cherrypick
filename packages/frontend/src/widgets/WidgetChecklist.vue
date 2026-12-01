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
			@update:modelValue="v => update(v)"
		>
			<template #default="{ item, dragStart }">
				<div :class="[$style.item, { [$style.done]: item.done }]" data-testid="checklist-item">
					<span
						:class="$style.handle"
						draggable="true"
						:title="i18n.ts._widgets._checklist.reorder"
						@dragstart.stop="dragStart"
						@contextmenu.stop.prevent
					><i class="ti ti-grip-vertical"></i></span>
					<button
						class="_button"
						role="checkbox"
						:class="$style.check"
						:aria-checked="item.done"
						:aria-label="item.text"
						@click="update(setItemDone(items, item.id, !item.done))"
					><i :class="item.done ? 'ti ti-square-check' : 'ti ti-square'"></i></button>
					<input :class="$style.text" type="text" :value="item.text" :aria-label="i18n.ts.edit" @change="onEdit(item, $event)" @dragstart.stop.prevent>
					<button class="_button" :class="$style.remove" :aria-label="i18n.ts.remove" @click="update(removeItem(items, item.id))"><i class="ti ti-x"></i></button>
				</div>
			</template>
		</MkDraggable>
		<form :class="$style.adder" @submit.prevent="add">
			<input v-model="newText" :class="$style.text" type="text" :placeholder="i18n.ts._widgets._checklist.addItem" :aria-label="i18n.ts._widgets._checklist.addItem">
			<MkButton small primary type="submit" :disabled="newText.trim() === ''" :aria-label="i18n.ts.add"><i class="ti ti-plus"></i></MkButton>
		</form>
	</div>
</MkContainer>
</template>

<script lang="ts" setup>
import { ref } from 'vue';
import { useWidgetPropsManager } from './widget.js';
import { useWidgetContent } from './use-widget-content.js';
import type { WidgetComponentEmits, WidgetComponentExpose, WidgetComponentProps } from './widget.js';
import type { FormWithDefault, GetFormResultType } from '@/utility/form.js';
import MkContainer from '@/components/MkContainer.vue';
import { i18n } from '@/i18n.js';
import MkButton from '@/components/MkButton.vue';
import MkDraggable from '@/components/MkDraggable.vue';
import { addItem, removeItem, setItemDone, setItemText } from '@/utility/checklist.js';
import type { ChecklistItem } from '@/utility/checklist.js';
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
	{ contentKeys: ['items'] },
);

const { value: items, set } = useWidgetContent('items', widgetProps, props.widget?.id, emit, () => []);
const newText = ref('');

function update(newItems: ChecklistItem[]) {
	set(newItems, 0);
}

function add() {
	if (newText.value.trim() === '') return;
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
