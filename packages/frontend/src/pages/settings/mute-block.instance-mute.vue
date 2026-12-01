<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div class="_gaps_m">
	<MkInfo>{{ i18n.ts._instanceMute.title }}</MkInfo>
	<MkTextarea v-model="instanceMutes">
		<template #label>{{ i18n.ts._instanceMute.heading }}</template>
		<template #caption>{{ i18n.ts._instanceMute.instanceMuteDescription }}<br>{{ i18n.ts._instanceMute.instanceMuteDescription2 }}</template>
	</MkTextarea>
	<MkButton primary :disabled="!changed || saving" @click="save()"><i class="ti ti-device-floppy"></i> {{ i18n.ts.save }}</MkButton>
</div>
</template>

<script lang="ts" setup>
import { ref, watch } from 'vue';
import MkTextarea from '@/components/MkTextarea.vue';
import MkInfo from '@/components/MkInfo.vue';
import MkButton from '@/components/MkButton.vue';
import { ensureSignin } from '@/i.js';
import * as os from '@/os.js';
import { updateCurrentAccount } from '@/accounts.js';
import { i18n } from '@/i18n.js';

const $i = ensureSignin();

const instanceMutes = ref($i.mutedInstances.join('\n'));
const changed = ref(false);
const saving = ref(false);

async function save() {
	const mutes = instanceMutes.value
		.trim().split('\n')
		.map(el => el.trim())
		.filter(el => el);

	saving.value = true;
	try {
		const res = await os.apiWithDialog('i/update', {
			mutedInstances: mutes,
		});
		updateCurrentAccount({ mutedInstances: res.mutedInstances });
		instanceMutes.value = res.mutedInstances.join('\n');
		changed.value = false;
	} catch {
		// 오류 대화상자는 apiWithDialog에서 이미 띄운다.
	} finally {
		saving.value = false;
	}
}

// 저장 후 입력칸을 다시 채운 뒤에 changed를 되돌릴 수 있도록 동기로 감시한다.
watch(instanceMutes, () => {
	changed.value = true;
}, { flush: 'sync' });
</script>
