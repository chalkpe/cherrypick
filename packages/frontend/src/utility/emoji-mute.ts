/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { computed, toValue } from 'vue';
import type { MaybeRefOrGetter } from 'vue';
import * as mfm from 'mfm-js';
import { getUnicodeEmojiOrNull } from '@@/js/emojilist.js';
import { normalizeCustomEmojiName } from '@@/js/emoji-name.js';
import { prefer } from '@/preferences.js';

// custom絵文字の情報からキーを作成する
export function makeEmojiMuteKey(props: { name: string; host?: string | null }) {
	return props.name.startsWith(':') ? props.name : `:${props.name}${props.host ? `@${props.host}` : ''}:`;
}

export function extractCustomEmojiName (name:string) {
	return normalizeCustomEmojiName(name).split('@')[0];
}

export function extractCustomEmojiHost (name:string) {
	// nameは:emojiName@host:の形式
	// 取り出したい部分はhostなので、@以降を取り出す
	const index = name.indexOf('@');
	if (index === -1) {
		return null;
	}
	const host = name.substring(index + 1, name.length - 1);
	if (host === '' || host === '.') {
		return null;
	}
	return host;
}

// `:name:` または `:name@host:` 形式 (sticky なので lastIndex の位置からのみ一致する)
const customEmojiKeyRegex = /:[\w+-]+(?:@[\w.-]+)?:/y;
const graphemeSegmenter = new Intl.Segmenter();

function matchCustomEmojiAt(text: string, index: number): string | null {
	customEmojiKeyRegex.lastIndex = index;
	return customEmojiKeyRegex.exec(text)?.[0] ?? null;
}

function normalizeCustomEmojiMuteKey(emoji: string): string | null {
	if (matchCustomEmojiAt(emoji, 0) !== emoji) return null;
	return makeEmojiMuteKey({ name: extractCustomEmojiName(emoji), host: extractCustomEmojiHost(emoji) });
}

function toUnicodeEmojiMuteKey(char: string): string | null {
	// MFMが1つの絵文字と解釈する文字列は、MkEmojiがそのまま受け取るので表記を変えない
	const nodes = mfm.parseSimple(char);
	if (nodes.length === 1 && nodes[0].type === 'unicodeEmoji' && nodes[0].props.emoji === char) return char;
	return getUnicodeEmojiOrNull(char)?.char ?? null;
}

export function normalizeEmojiMuteKey(emoji: string): string | null {
	const trimmed = emoji.trim();
	return normalizeCustomEmojiMuteKey(trimmed) ?? toUnicodeEmojiMuteKey(trimmed);
}

export function parseBulkEmojiMuteKeys(input: string, existing: readonly string[] = []): { toAdd: string[]; unrecognized: string[] } {
	const seen = new Set(existing.map(key => normalizeCustomEmojiMuteKey(key) ?? key));
	const toAdd: string[] = [];
	const unrecognized: string[] = [];

	for (const token of input.split(/\s+/)) {
		let fragment = '';
		let index = 0;
		while (index < token.length) {
			const part = matchCustomEmojiAt(token, index) ?? graphemeSegmenter.segment(token).containing(index)!.segment;
			index += part.length;

			const key = normalizeEmojiMuteKey(part);
			if (key == null) {
				fragment += part;
				continue;
			}
			if (fragment !== '') {
				unrecognized.push(fragment);
				fragment = '';
			}
			if (seen.has(key)) continue;
			seen.add(key);
			toAdd.push(key);
		}
		if (fragment !== '') unrecognized.push(fragment);
	}

	return { toAdd, unrecognized };
}

export function mute(emoji: string) {
	const isCustomEmoji = emoji.startsWith(':') && emoji.endsWith(':');
	const emojiMuteKey = isCustomEmoji ?
		makeEmojiMuteKey({ name: extractCustomEmojiName(emoji), host: extractCustomEmojiHost(emoji) }) :
		emoji;
	const mutedEmojis = prefer.r.mutingEmojis.value;
	if (!mutedEmojis.includes(emojiMuteKey)) {
		return prefer.commit('mutingEmojis', [...mutedEmojis, emojiMuteKey]);
	}
	throw new Error('Emoji is already muted', { cause: `${emojiMuteKey} is Already Muted` });
}

export function unmute(emoji:string) {
	const isCustomEmoji = emoji.startsWith(':') && emoji.endsWith(':');
	const emojiMuteKey = isCustomEmoji ?
		makeEmojiMuteKey({ name: extractCustomEmojiName(emoji), host: extractCustomEmojiHost(emoji) }) :
		emoji;
	const mutedEmojis = prefer.r.mutingEmojis.value;
	console.log('unmute', emoji, emojiMuteKey);
	console.log('mutedEmojis', mutedEmojis);
	prefer.commit('mutingEmojis', mutedEmojis.filter((e) => e !== emojiMuteKey));
}

// 絵文字が変化しうる呼び出し元 (MFM のプレビュー等) のために ref / getter も受け付ける
export function checkMuted(emoji: MaybeRefOrGetter<string>) {
	return computed(() => {
		const target = toValue(emoji);
		const isCustomEmoji = target.startsWith(':') && target.endsWith(':');
		const emojiMuteKey = isCustomEmoji ?
			makeEmojiMuteKey({ name: extractCustomEmojiName(target), host: extractCustomEmojiHost(target) }) :
			target;
		return prefer.r.mutingEmojis.value.includes(emojiMuteKey);
	});
}
