<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<MkContainer :showHeader="widgetProps.showHeader" data-testid="mkw-memo" class="mkw-memo">
	<template #icon><i class="ti ti-note"></i></template>
	<template #header>{{ i18n.ts._widgets.memo }}</template>

	<div :class="$style.root">
		<textarea :value="text" :style="`height: ${widgetProps.height}px;`" :class="$style.textarea" :placeholder="i18n.ts.memo" :maxlength="WIDGET_TEXT_MAX_LENGTH" @input="onInput" @blur="save"></textarea>
		<MkInfo v-if="warning != null" warn>{{ warning }}</MkInfo>
		<button :class="$style.save" :disabled="!changed || warning != null" class="_buttonPrimary" @click="save">{{ i18n.ts.save }}</button>
	</div>
</MkContainer>
</template>

<script lang="ts" setup>
import { useWidgetPropsManager } from './widget.js';
import { useWidgetContent } from './use-widget-content.js';
import type { WidgetComponentEmits, WidgetComponentExpose, WidgetComponentProps } from './widget.js';
import type { FormWithDefault, GetFormResultType } from '@/utility/form.js';
import MkContainer from '@/components/MkContainer.vue';
import MkInfo from '@/components/MkInfo.vue';
import { WIDGET_CONTENT_KEYS, WIDGET_TEXT_MAX_LENGTH } from '@/utility/widget-content.js';
import { store } from '@/store.js';
import { i18n } from '@/i18n.js';

const name = 'memo';

const widgetPropsDef = {
	showHeader: {
		type: 'boolean',
		label: i18n.ts._widgetOptions.showHeader,
		default: true,
	},
	height: {
		type: 'number',
		label: i18n.ts.height,
		default: 100,
	},
	text: {
		type: 'string',
		default: null as string | null,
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
	{ contentKeys: [WIDGET_CONTENT_KEYS.memo] },
);

// 내용이 저장된 적 없는 위젯은 위젯별 저장 이전의 공용 메모를 보여 준다. 새로 추가한 위젯은 빈 문자열로 시작한다.
const { value: text, changed, warning, set, save } = useWidgetContent(WIDGET_CONTENT_KEYS.memo, widgetProps, props.widget?.id, emit, {
	fallback: () => store.r.memo.value ?? '',
	validate: value => value.length <= WIDGET_TEXT_MAX_LENGTH ? null : i18n.tsx._widgets.contentTooLong({ max: WIDGET_TEXT_MAX_LENGTH, n: value.length }),
});

function onInput(ev: Event) {
	set((ev.target as HTMLTextAreaElement).value);
}

defineExpose<WidgetComponentExpose>({
	name,
	configure,
	id: props.widget ? props.widget.id : null,
});
</script>

<style lang="scss" module>
.root {
	padding-bottom: 28px + 16px;
}

.textarea {
	display: block;
	width: 100%;
	max-width: 100%;
	min-width: 100%;
	padding: 16px;
	color: var(--MI_THEME-fg);
	background: transparent;
	border: none;
	border-bottom: solid 0.5px var(--MI_THEME-divider);
	border-radius: 0;
	box-sizing: border-box;
	font: inherit;
	font-size: 0.9em;

	&:focus-visible {
		outline: none;
	}
}

.save {
	display: block;
	position: absolute;
	bottom: 8px;
	right: 8px;
	margin: 0;
	padding: 0 10px;
	height: 28px;
	outline: none;
	border-radius: 4px;

	&:disabled {
		opacity: 0.7;
		cursor: default;
	}
}
</style>
