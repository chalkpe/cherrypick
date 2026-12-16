<!--
SPDX-FileCopyrightText: noridev and cherrypick-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div ref="root" class="_gaps">
	<h1 :class="$style.heading"><i class="ti ti-gift"></i> {{ labels.title }}</h1>
	<MkSwitch v-model="includeFollowers" accessible>
		<template #label>{{ labels.includeFollowers }}</template>
	</MkSwitch>
	<MkInfo v-if="includeFollowers" warn>{{ labels.includeFollowersWarning }}</MkInfo>
	<MkLoading v-if="busy" compositor/>
	<MkButton v-if="failed" @click="load">{{ i18n.ts.retry }}</MkButton>
	<p v-if="result && !result.available">{{ labels.unavailable }}</p>
	<p v-else-if="stats && !hasActivity">{{ labels.empty }}</p>
	<template v-if="image">
		<button class="_button" :disabled="sharing" :aria-label="i18n.ts.shareWithNote" @click="share"><img :src="image" :alt="description" :class="$style.preview"/></button>
		<div class="_buttons">
			<MkButton primary :disabled="sharing" @click="share">{{ i18n.ts.shareWithNote }}</MkButton>
			<MkButton type="a" :href="image" :download="fileName">{{ labels.saveImage }}</MkButton>
		</div>
		<MkA v-for="item in featured" :key="item.note.id" :to="`/notes/${item.note.id}`">{{ item.title }}</MkA>
	</template>
	<div v-if="stats && hasActivity && !image" :class="$style.stage" inert aria-hidden="true">
		<div ref="card" :class="$style.card">
			<header :class="$style.cover">
				<div><h1>{{ labels.title }}</h1><span>{{ account }}</span></div>
				<strong>{{ year }}</strong>
			</header>
			<section v-for="item in featured" :key="item.note.id">
				<h2>{{ item.title }} <span v-if="item.reacted">{{ item.note.reactionCount }}</span></h2>
				<MkNote :note="item.note" recap mock/>
			</section>
			<section :class="$style.activity">
				<h2>{{ labels.activity }}</h2>
				<div :class="$style.metrics">
					<div v-for="[label, value] in metrics" :key="label"><b>{{ value }}</b>{{ label }}</div>
				</div>
				<div :class="$style.chart">
					<div v-for="(count, index) in stats.months" :key="index">
						<small>{{ count && index === peak ? count : '' }}</small>
						<div :class="$style.barArea">
							<i :class="{ [$style.peak]: index === peak }" :style="{ height: (count / maxMonth * 55) + 'px' }"></i>
						</div>
						<small>{{ index + 1 }}</small>
					</div>
				</div>
			</section>
			<div :class="$style.bottom">
				<section v-if="stats.tag" :class="$style.tag"><h2>{{ labels.tag }}</h2><b ref="tag">#{{ stats.tag.name }}</b><p>{{ i18n.ts.notesCount }} · {{ stats.tag.count }}</p></section>
				<section v-if="stats.reactions.length"><h2>{{ labels.reactions }}</h2>
					<div v-for="(reaction, index) in stats.reactions" :key="reaction.name" :class="$style.rank">
						<span>{{ index + 1 }}</span><MkReactionIcon :reaction="reaction.name"/><b>{{ reaction.count }}</b>
					</div>
				</section>
			</div>
		</div>
	</div>
</div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, useTemplateRef, watch } from 'vue';
import type { entities } from 'cherrypick-js';
import { host, lang } from '@@/js/config.js';
import { DI } from '@/di.js';
import MkButton from '@/components/MkButton.vue';
import MkInfo from '@/components/MkInfo.vue';
import MkNote from '@/components/MkNote.vue';
import MkReactionIcon from '@/components/MkReactionIcon.vue';
import MkSwitch from '@/components/MkSwitch.vue';
import { $i } from '@/i.js';
import { i18n } from '@/i18n.js';
import { miLocalStorage } from '@/local-storage.js';
import * as os from '@/os.js';
import { useRouter } from '@/router.js';
import { definePage } from '@/page.js';
import { misskeyApi } from '@/utility/misskey-api.js';
import { uploadFile } from '@/utility/drive.js';
import { themeManager } from '@/theme.js';
import { prefer } from '@/preferences.js';
import { captureRecap } from '@/utility/capture-recap.js';

provide(DI.annualRecapCapture, true);
const labels = i18n.ts._annualRecap;
const includeFollowersKey = 'annualRecapIncludeFollowers' as const;
const includeFollowers = ref(miLocalStorage.getItem(includeFollowersKey) === 'true');
const account = `@${$i?.username}@${host}`;
const result = shallowRef<entities.IAnnualRecapResponse>();
const stats = computed(() => result.value?.stats);
const year = computed(() => result.value?.asOf.slice(0, 4));
const fileName = computed(() => `CherryPick-${year.value}.png`);
const hasActivity = computed(() => stats.value && (stats.value.notesCount || stats.value.reactions.length));
const metrics = computed<[string, number][]>(() => stats.value ? [
	[i18n.ts.notesCount, stats.value.notesCount], [labels.days, stats.value.activeDays], [labels.streak, stats.value.longestStreak],
] : []);
const maxMonth = computed(() => Math.max(1, ...(stats.value?.months ?? [])));
const peak = computed(() => stats.value?.months.indexOf(maxMonth.value));
const featured = computed(() => {
	const { mostRenoted, mostReacted } = stats.value ?? {};
	const same = mostRenoted && mostRenoted.id === mostReacted?.id;
	const items = [];
	if (mostRenoted) items.push({ note: mostRenoted, title: same ? labels.renoted + ' · ' + labels.reacted : labels.renoted, reacted: !!same });
	if (mostReacted && !same) items.push({ note: mostReacted, title: labels.reacted, reacted: true });
	return items;
});

function describeNote({ note, title }: typeof featured.value[number]) {
	const counts = Object.entries(note.reactions).filter(([, count]) => count > 0)
		.map(([name, count]) => name + ' ×' + count).join(' ');
	const content = [note.cw, note.text, note.event?.title, note.event?.start, note.event?.end, note.poll?.choices.map(c => c.text).join(', '), ...(note.files ?? []).map(file => file.isSensitive ? i18n.ts.sensitive : file.comment ?? file.name)].filter(Boolean).join(' ');
	return [title, new Date(note.createdAt).toLocaleDateString(lang), i18n.ts.renotes + ' ' + note.renoteCount, counts, content].filter(Boolean).join(' · ');
}

const description = computed(() => [
	`${year.value} ${labels.title} · ${account}`,
	metrics.value.map(([k, v]) => k + ' ' + v).join(' · '),
	stats.value?.months.map((n, i) => (i + 1) + ': ' + n).join(', '),
	stats.value?.tag && '#' + stats.value.tag.name + ' ×' + stats.value.tag.count,
	stats.value?.reactions.map(r => r.name + ' ×' + r.count).join(' · '),
	...featured.value.map(describeNote),
].filter(Boolean).join('\n'));
// Multipart uploads normalize line breaks to CRLF. Keep the Drive caption within its 512-character limit.
const caption = computed(() => {
	const highlights = featured.value.map(({ note, title, reacted }) => [
		title,
		stats.value?.mostRenoted?.id === note.id && i18n.ts.renotes + ' ' + note.renoteCount,
		reacted && i18n.ts.reactions + ' ' + note.reactionCount,
	].filter(Boolean).join(' · '));
	const text = [...highlights, description.value].join('\n').replace(/\s+/g, ' ').trim();
	return text.length <= 512 ? text : text.slice(0, 511).replace(/[\uD800-\uDBFF]$/u, '') + '…';
});
const root = useTemplateRef('root');
const card = useTemplateRef('card');
const tag = useTemplateRef('tag');
const image = ref('');
const busy = ref(true);
const failed = ref(false);
const sharing = ref(false);
let blob: Blob | null = null;
let generation = 0;
let upload: ReturnType<typeof uploadFile> | undefined;
const active = ref(false);
const router = useRouter();

function clear() {
	generation++;
	upload?.abort();
	upload = undefined;
	if (image.value) URL.revokeObjectURL(image.value);
	image.value = '';
	result.value = undefined;
	blob = null;
	sharing.value = false;
}

// WebKit can use a wider Hangul fallback when painting the SVG foreignObject.
// Give each SVG text row the measured page width so it cannot wrap or clip.
function fitRecapTag(tag: HTMLElement) {
	const { width, height } = tag.getBoundingClientRect();
	// Measure the browser's line box, including when line-height is normal.
	tag.style.webkitLineClamp = '1';
	const lineHeight = tag.getBoundingClientRect().height;
	tag.style.removeProperty('-webkit-line-clamp');
	tag.style.display = 'block';
	const singleLine = height === lineHeight;

	const truncated = tag.getBoundingClientRect().height > height;
	const segments = Array.from(new Intl.Segmenter(lang, { granularity: 'grapheme' }).segment(tag.textContent ?? ''), part => part.segment);
	const ns = 'http://www.w3.org/2000/svg';
	const svg = window.document.createElementNS(ns, 'svg');
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	svg.style.display = 'block';
	svg.style.fill = 'currentColor';
	tag.replaceChildren(svg);

	function addRow(y: number, fit: boolean, ellipsize = false) {
		const row = window.document.createElementNS(ns, 'text');
		row.setAttribute('y', String(y));
		row.setAttribute('dominant-baseline', 'central');
		if (window.getComputedStyle(tag).direction === 'rtl') row.setAttribute('x', String(width));
		svg.appendChild(row);
		let count = segments.length;
		row.textContent = segments.join('');
		let suffix = '';
		if (fit && row.getComputedTextLength() > width) {
			if (ellipsize) suffix = '…';
			let low = 0;
			while (low < count) {
				const mid = Math.ceil((low + count) / 2);
				row.textContent = segments.slice(0, mid).join('') + suffix;
				if (row.getComputedTextLength() <= width) low = mid;
				else count = mid - 1;
			}
		}
		row.textContent = segments.splice(0, count).join('') + suffix;
		row.setAttribute('textLength', String(Math.min(width, row.getComputedTextLength())));
		row.setAttribute('lengthAdjust', 'spacingAndGlyphs');
	}

	addRow(lineHeight / 2, !singleLine);
	if (!singleLine && segments.length > 0) addRow(height / 2 + lineHeight / 2, truncated, true);
}

function load() {
	return renderRecap();
}

function refreshTheme() {
	if (result.value && hasActivity.value) void renderRecap(result.value);
}

async function renderRecap(cached?: entities.IAnnualRecapResponse) {
	clear();
	const current = generation;
	busy.value = true;
	failed.value = false;
	try {
		// Remount the capture stage because captureRecap modifies its DOM.
		await nextTick();
		if (current !== generation) return;
		const fresh = cached ?? await misskeyApi('i/annual-recap', { includeFollowers: includeFollowers.value });
		if (current !== generation) return;
		result.value = fresh;
		await nextTick();
		await window.document.fonts.ready;
		if (!card.value || current !== generation) return;
		if (tag.value) fitRecapTag(tag.value);
		const captured = await captureRecap(card.value);
		if (current !== generation) return;
		blob = captured;
		image.value = URL.createObjectURL(blob);
	} catch (err) {
		// The page may be detached before the resize observer reports it.
		if (current !== generation || !root.value?.isConnected) return;
		failed.value = true;
		os.alert({ type: 'error', title: i18n.ts.somethingHappened, text: err instanceof Error ? err.message : undefined });
	} finally {
		if (current === generation) busy.value = false;
	}
}

async function share() {
	if (!blob || sharing.value) return;
	const current = generation;
	const initialText = `#연말결산${year.value}\n`;
	sharing.value = true;
	try {
		upload = uploadFile(blob, {
			name: fileName.value, folderId: prefer.s.uploadFolder,
			caption: caption.value,
		});
		const file = await upload.filePromise.catch(() => null);
		if (file && current === generation) await os.post({ initialText, initialFiles: [file], instant: true });
	} finally {
		if (current === generation) {
			upload = undefined;
			sharing.value = false;
		}
	}
}

const visible = computed(() => active.value && router.currentRef.value.child?.route.name === 'annual-recap');
watch(includeFollowers, (value) => {
	miLocalStorage.setItem(includeFollowersKey, String(value));
	if (visible.value) void load();
});
// A nested settings view can retain its last child when navigating to a childless route.
watch(visible, (isVisible, _, onCleanup) => {
	if (!isVisible) return;
	themeManager.on('themeChanged', refreshTheme);
	onCleanup(() => {
		themeManager.off('themeChanged', refreshTheme);
		clear();
	});
	void load();
}, { flush: 'sync' });
// A cached page does not reliably receive deactivated hooks and can follow the router
// while detached, where the card cannot be captured. Render only while it is on screen.
const observer = new ResizeObserver(() => { active.value = !!root.value?.clientWidth; });
onMounted(() => { observer.observe(root.value!); });
onBeforeUnmount(() => {
	observer.disconnect();
	active.value = false;
});
definePage(() => ({ title: labels.title, icon: 'ti ti-gift' }));
</script>

<style lang="scss" module>
.heading { margin: 0; font-size: 1.4em; }
.preview { display: block; width: 100%; max-width: 540px; margin: auto; }
.stage { position: fixed; left: -200vw; top: 0; pointer-events: none; }
.card {
	text-align: start; box-sizing: border-box; width: 540px; padding: 28px; background: var(--MI_THEME-bg); color: var(--MI_THEME-fg);
	display: grid; gap: 12px; font-size: 16px; font-variant-numeric: tabular-nums;
	* { animation-play-state: paused !important; transition: none !important; }
	> section, .bottom > section { background: var(--MI_THEME-panel); color: var(--MI_THEME-fg); border-radius: 12px; padding: 16px; min-width: 0; }
	h1, h2, .tag p { margin: 0; }
	h2 { font-size: 19px; margin-bottom: 12px; }
	h2 span { float: right; color: var(--MI_THEME-accent); }
	.bottom .tag { background: var(--MI_THEME-accentedBg); flex-grow: 55; }
}
.cover { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.cover div { min-width: 0; }
.cover span, .tag > b { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.cover h1 { font-size: 38px; line-height: 1.05; margin: 8px 0; }
.cover strong { font: bold italic 74px Georgia, serif; }
.metrics, .chart, .bottom { display: flex; gap: 12px; }
.metrics > div { flex: 1; }
.metrics b { display: block; font-size: 36px; line-height: 1.2; }
.chart { margin-top: 15px; height: 91px; gap: 4px; text-align: center; }
.chart > div { flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: 18px 55px 18px; }
.chart small { line-height: 18px; white-space: nowrap; }
.barArea { display: flex; flex-direction: column; justify-content: flex-end; }
.chart i { display: block; border-radius: 4px 4px 0 0; background: var(--MI_THEME-fg); opacity: 0.55; }
.chart .peak { background: var(--MI_THEME-accent); opacity: 1; }
.bottom > section { flex: 45 1 0; }
.bottom .tag { flex-grow: 55; }
.tag b { font-size: 26px; }
.rank :is(img, span) { max-width: 100%; object-fit: contain; }
.rank { display: grid; grid-template-columns: 2ch 1fr auto; align-items: center; gap: 10px; margin-top: 6px; }
</style>
