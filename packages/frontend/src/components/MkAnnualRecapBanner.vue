<!--
SPDX-FileCopyrightText: noridev and cherrypick-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div v-if="year !== null && hiddenYear !== String(year)" class="_panel" :class="$style.banner">
	<h2 :class="$style.title"><i class="ti ti-gift" aria-hidden="true"></i> {{ i18n.ts._annualRecap.bannerTitle }}</h2>
	<p :class="$style.description">{{ i18n.ts._annualRecap.bannerDescription }}</p>
	<MkButton type="routerLink" to="/settings/annual-recap" primary :class="$style.action">{{ i18n.ts._annualRecap.viewRecap }}</MkButton>
	<MkButton short transparent :class="$style.dismiss" @click="dismiss">{{ i18n.ts.hide }}</MkButton>
</div>
</template>

<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, ref } from 'vue';
import MkButton from '@/components/MkButton.vue';
import { useAnnualRecapYear } from '@/composables/use-annual-recap-year.js';
import { miLocalStorage } from '@/local-storage.js';
import { i18n } from '@/i18n.js';

const props = defineProps<{ accountId: string }>();
const storageKey = `annualRecapHiddenYear:${props.accountId}` as const;
const hiddenYear = ref(miLocalStorage.getItem(storageKey));
const active = ref(false);
const year = useAnnualRecapYear(() => active.value);
onMounted(() => { active.value = true; });
onActivated(() => {
	hiddenYear.value = miLocalStorage.getItem(storageKey);
	active.value = true;
});
onDeactivated(() => { active.value = false; });

function dismiss() {
	if (year.value === null) return;
	hiddenYear.value = String(year.value);
	miLocalStorage.setItem(storageKey, hiddenYear.value);
}
</script>

<style lang="scss" module>
.banner {
	--recap-top: color-mix(in srgb, var(--MI_THEME-accent) 54%, var(--MI_THEME-panel));
	--recap-bottom: color-mix(in srgb, var(--MI_THEME-link) 32%, var(--MI_THEME-panel));

	display: flex;
	flex-direction: column;
	align-items: center;
	box-sizing: border-box;
	min-height: 216px;
	padding: 26px 16px 8px;
	margin-bottom: var(--MI-margin);
	text-align: center;
	overflow-wrap: anywhere;
	background: linear-gradient(155deg, var(--recap-top), var(--MI_THEME-panel) 54%, var(--recap-bottom));
}

.banner :focus-visible {
	outline-color: var(--MI_THEME-accent);
}

.title {
	margin: auto 0 0;
	font-size: 1.8rem;
	line-height: 1.25;

	i {
		font-size: 0.6em;
		vertical-align: 0.12em;
	}
}

.description {
	margin: 6px 0 16px;
	line-height: 1.5;
}

.banner .action,
.banner .dismiss {
	max-width: 100%;
	min-width: 0;
}

.banner .action {
	padding-inline: 22px;
}

.dismiss {
	align-self: flex-end;
	margin-top: auto;
}
</style>
