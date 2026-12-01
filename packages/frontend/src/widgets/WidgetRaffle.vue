<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<MkContainer :showHeader="widgetProps.showHeader" data-testid="mkw-raffle" class="mkw-raffle">
	<template #icon><i class="ti ti-arrows-shuffle"></i></template>
	<template #header>{{ i18n.ts._widgets.raffle }}</template>

	<div class="_gaps_s" :class="$style.root">
		<MkTextarea :modelValue="text" :placeholder="i18n.ts._widgets._raffle.placeholder" :maxlength="WIDGET_TEXT_MAX_LENGTH" @update:modelValue="onInput" @focusout="save">
			<template #label>{{ i18n.ts._widgets._raffle.candidates }}</template>
		</MkTextarea>
		<MkInfo v-if="warning != null" warn>{{ warning }}</MkInfo>
		<MkButton primary full :disabled="candidates.length === 0" data-testid="raffle-draw" @click="draw"><i class="ti ti-arrows-shuffle"></i> {{ i18n.ts._widgets._raffle.draw }}</MkButton>
		<div aria-live="polite" aria-atomic="true">
			<div v-if="result != null" :class="$style.result" data-testid="raffle-result">
				🎉 {{ result }}
				<div :class="$style.count">{{ i18n.tsx._widgets._raffle.drawCount({ n: drawCount }) }}</div>
			</div>
		</div>
	</div>
</MkContainer>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue';
import { useWidgetPropsManager } from './widget.js';
import { useWidgetContent } from './use-widget-content.js';
import type { WidgetComponentEmits, WidgetComponentExpose, WidgetComponentProps } from './widget.js';
import type { FormWithDefault, GetFormResultType } from '@/utility/form.js';
import MkContainer from '@/components/MkContainer.vue';
import MkInfo from '@/components/MkInfo.vue';
import { WIDGET_CONTENT_KEYS, WIDGET_TEXT_MAX_LENGTH } from '@/utility/widget-content.js';
import { i18n } from '@/i18n.js';
import MkTextarea from '@/components/MkTextarea.vue';
import MkButton from '@/components/MkButton.vue';
import { confetti } from '@/utility/confetti.js';
import { parseCandidates, randomIndex } from '@/utility/raffle.js';

const name = 'raffle';

const widgetPropsDef = {
	showHeader: {
		type: 'boolean',
		label: i18n.ts._widgetOptions.showHeader,
		default: true,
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
	{ contentKeys: [WIDGET_CONTENT_KEYS.raffle] },
);

const { value: text, warning, set, save } = useWidgetContent(WIDGET_CONTENT_KEYS.raffle, widgetProps, props.widget?.id, emit, {
	fallback: () => '',
	validate: value => value.length <= WIDGET_TEXT_MAX_LENGTH ? null : i18n.tsx._widgets.contentTooLong({ max: WIDGET_TEXT_MAX_LENGTH, n: value.length }),
});
const candidates = computed(() => parseCandidates(text.value));
const result = ref<string | null>(null);
// 같은 후보가 다시 뽑혀도 결과가 바뀌도록 회차를 함께 보여 준다.
const drawCount = ref(0);
const CONFETTI_DURATION = 1000 * 3;
let confettiEndsAt = 0;

watch(text, () => {
	result.value = null;
	drawCount.value = 0;
});

function onInput(value: string) {
	// MkTextarea는 밖에서 받은 값도 다시 알려 주므로 바뀐 경우만 저장한다.
	if (value !== text.value) set(value);
}

function draw() {
	if (candidates.value.length === 0) return;
	result.value = candidates.value[randomIndex(candidates.value.length)];
	drawCount.value++;
	if (Date.now() < confettiEndsAt) return;
	confettiEndsAt = Date.now() + CONFETTI_DURATION;
	confetti({
		duration: CONFETTI_DURATION,
	});
}

defineExpose<WidgetComponentExpose>({
	name,
	configure,
	id: props.widget ? props.widget.id : null,
});
</script>

<style lang="scss" module>
.root {
	padding: 12px;
}

.count {
	font-size: 0.65em;
	font-weight: normal;
	opacity: 0.7;
}

.result {
	padding: 8px;
	text-align: center;
	font-size: 1.2em;
	font-weight: bold;
	overflow-wrap: anywhere;
}
</style>
