<!--
SPDX-FileCopyrightText: noridev and cherrypick-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div v-if="year !== null && hiddenYear !== String(year)" class="_panel" :class="$style.banner">
	<h2 :class="$style.title"><i class="ti ti-gift" aria-hidden="true"></i> {{ i18n.ts._annualRecap.bannerTitle }}</h2>
	<MkButton type="routerLink" to="/settings/annual-recap" primary small short>{{ i18n.ts._annualRecap.viewRecap }}</MkButton>
	<MkButton small short transparent @click="dismiss">{{ i18n.ts.hide }}</MkButton>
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
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 8px;
	padding: 12px 16px;
	margin-bottom: var(--MI-margin);
}

.banner :focus-visible {
	outline-color: var(--MI_THEME-accent);
}

.title {
	margin: 0;
	margin-inline-end: auto;
	font-size: 1em;
}
</style>
