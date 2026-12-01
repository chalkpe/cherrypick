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
	// 저장 중에 입력칸을 고쳤는지 알 수 있도록 보낼 때의 내용을 기억해 둔다.
	const sent = instanceMutes.value;
	const mutes = sent
		.trim().split('\n')
		.map(el => el.trim())
		.filter(el => el);

	saving.value = true;
	try {
		const res = await os.apiWithDialog('i/update', {
			mutedInstances: mutes,
		});
		updateCurrentAccount({ mutedInstances: res.mutedInstances });
		// 그 사이 고친 초안은 덮어쓰지 않고 다시 저장할 수 있게 둔다.
		if (instanceMutes.value === sent) {
			instanceMutes.value = res.mutedInstances.join('\n');
			changed.value = false;
		}
	} catch {
		// 요청 실패는 apiWithDialog가 대화상자로 알리므로, 입력칸을 그대로 두기만 한다.
		// 응답을 받은 뒤에 난 예외는 안내 없이 여기서 끝난다.
	} finally {
		saving.value = false;
	}
}

// 저장 후 입력칸을 다시 채운 뒤에 changed를 되돌릴 수 있도록 동기로 감시한다.
watch(instanceMutes, () => {
	changed.value = true;
}, { flush: 'sync' });
</script>
