<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<MkContainer :showHeader="widgetProps.showHeader" data-testid="mkw-raffle" class="mkw-raffle">
	<template #icon><i class="ti ti-arrows-shuffle"></i></template>
	<template #header>{{ i18n.ts._widgets.raffle }}</template>

	<div class="_gaps_s" :class="$style.root">
		<MkTextarea :modelValue="text" :placeholder="i18n.ts._widgets._raffle.placeholder" @update:modelValue="onInput">
			<template #label>{{ i18n.ts._widgets._raffle.candidates }}</template>
		</MkTextarea>
		<MkButton primary full :disabled="candidates.length === 0" data-testid="raffle-draw" @click="draw"><i class="ti ti-arrows-shuffle"></i> {{ i18n.ts._widgets._raffle.draw }}</MkButton>
		<div aria-live="polite">
			<div v-if="result != null" :class="$style.result" data-testid="raffle-result">🎉 {{ result }}</div>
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
	{ contentKeys: ['text'] },
);

const { value: text, set } = useWidgetContent('text', widgetProps, props.widget?.id, emit, () => '');
const candidates = computed(() => parseCandidates(text.value));
const result = ref<string | null>(null);

watch(text, () => {
	result.value = null;
});

function onInput(value: string) {
	// MkTextarea는 밖에서 받은 값도 다시 알려 주므로 바뀐 경우만 저장한다.
	if (value !== text.value) set(value);
}

function draw() {
	if (candidates.value.length === 0) return;
	result.value = candidates.value[randomIndex(candidates.value.length)];
	confetti({
		duration: 1000 * 3,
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

.result {
	padding: 8px;
	text-align: center;
	font-size: 1.2em;
	font-weight: bold;
	overflow-wrap: anywhere;
}
</style>
