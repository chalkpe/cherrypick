<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div class="_gaps_m">
	<div>
		<MkTextarea v-model="mutedWords">
			<span>{{ i18n.ts._wordMute.muteWords }}</span>
			<template #caption>{{ i18n.ts._wordMute.muteWordsDescription }}<br>{{ i18n.ts._wordMute.muteWordsDescription2 }}</template>
		</MkTextarea>
	</div>
	<MkButton primary inline :disabled="!changed || saving" @click="onSaveClick()"><i class="ti ti-device-floppy"></i> {{ i18n.ts.save }}</MkButton>
</div>
</template>

<script lang="ts" setup>
import { ref, watch } from 'vue';
import MkTextarea from '@/components/MkTextarea.vue';
import MkButton from '@/components/MkButton.vue';
import * as os from '@/os.js';
import { i18n } from '@/i18n.js';

const props = defineProps<{
	muted: (string[] | string)[];
	// 저장에 성공하면 서버가 응답한 목록을 돌려주고, 실패하면 거부한다.
	// 이 컴포넌트는 오류를 안내하지 않으므로, 실패를 사용자에게 알리는 것은 이 함수의 책임이다.
	save: (value: (string[] | string)[]) => Promise<(string[] | string)[]>;
}>();

const render = (mutedWords: (string | string[])[]) => mutedWords.map(x => {
	if (Array.isArray(x)) {
		return x.join(' ');
	} else {
		return x;
	}
}).join('\n');

const mutedWords = ref(render(props.muted));
const changed = ref(false);
const saving = ref(false);

// 저장 후 입력칸을 다시 채운 뒤에 changed를 되돌릴 수 있도록 동기로 감시한다.
watch(mutedWords, () => {
	changed.value = true;
}, { flush: 'sync' });

async function onSaveClick() {
	const parseMutes = (mutes: string) => {
		// split into lines, remove empty lines and unnecessary whitespace
		let lines = mutes.trim().split('\n').map(line => line.trim()).filter(line => line !== '') as (string | string[])[];

		// check each line if it is a RegExp or not
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i] as string;
			const regexp = line.match(/^\/(.+)\/(.*)$/);
			if (regexp) {
				// check that the RegExp is valid
				try {
					new RegExp(regexp[1], regexp[2]);
					// note that regex lines will not be split by spaces!
				} catch (err: any) {
					// invalid syntax: do not save, do not reset changed flag
					// 빈 tab 자리 양옆의 공백이 겹치는 언어가 있어 설명 부분의 연속 공백만 한 칸으로 줄인다.
					const description = i18n.tsx.regexpErrorDescription({ tab: '', line: i + 1 }).replace(/ {2,}/g, ' ');
					os.alert({
						type: 'error',
						title: i18n.ts.regexpError,
						// tab은 '단어 뮤트' 앞에 붙는 수식어 자리라서 비워 둔다.
						text: description + '\n' + err.toString(),
					});
					// re-throw error so these invalid settings are not saved
					throw err;
				}
			} else {
				lines[i] = line.split(' ');
			}
		}

		return lines;
	};

	// 저장 중에 입력칸을 고쳤는지 알 수 있도록 보낼 때의 내용을 기억해 둔다.
	const sent = mutedWords.value;

	let parsed;
	try {
		parsed = parseMutes(sent);
	} catch (err) {
		// already displayed error message in parseMutes
		return;
	}

	saving.value = true;
	try {
		const saved = await props.save(parsed);
		// 그 사이 고친 초안은 덮어쓰지 않고 다시 저장할 수 있게 둔다.
		if (mutedWords.value === sent) {
			mutedWords.value = render(saved);
			changed.value = false;
		}
	} catch {
		// 실패 안내는 save가 맡으므로, 여기서는 입력칸을 그대로 두기만 한다.
	} finally {
		saving.value = false;
	}
}
</script>
