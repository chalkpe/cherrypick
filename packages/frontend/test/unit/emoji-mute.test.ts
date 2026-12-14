/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/vue';
import * as mfm from 'mfm-js';
import type { Ref } from 'vue';
import MkEmoji from '@/components/global/MkEmoji.vue';
import MkCustomEmoji from '@/components/global/MkCustomEmoji.vue';
import MkReactionIcon from '@/components/MkReactionIcon.vue';
import MuteBlockEmojiMute from '@/pages/settings/mute-block.emoji-mute.vue';
import { parseBulkEmojiMuteKeys } from '@/utility/emoji-mute.js';

const mocks = vi.hoisted(() => ({
	popupMenu: vi.fn(),
	alert: vi.fn(),
	confirm: vi.fn(),
	pickEmoji: vi.fn(),
	popup: vi.fn(() => ({ dispose: vi.fn() })),
	toast: vi.fn(),
	commit: vi.fn(),
	isSyncEnabled: vi.fn(() => false),
	enableSync: vi.fn(),
	disableSync: vi.fn(),
	mutingEmojis: null as unknown as Ref<string[]>,
}));

vi.mock('@/preferences.js', async () => {
	const { ref: vueRef } = await import('vue');
	const mutingEmojis = vueRef<string[]>([]);
	mocks.mutingEmojis = mutingEmojis;
	const state = {
		emojiStyle: 'twemoji',
		disableShowingAnimatedImages: false,
		showingAnimatedImages: 'always',
		reactionsDisplaySize: 'medium',
		limitWidthOfReaction: false,
		animation: false,
		confirmOnReact: false,
	};
	return {
		prefer: {
			s: state,
			r: {
				mutingEmojis,
			},
			model: (key: string) => {
				if (key === 'mutingEmojis') return mutingEmojis;
				return vueRef(null);
			},
			commit: (key: string, value: string[]) => {
				mocks.commit(key, value);
				if (key === 'mutingEmojis') {
					mutingEmojis.value = value;
				}
			},
			isSyncEnabled: mocks.isSyncEnabled,
			enableSync: mocks.enableSync,
			disableSync: mocks.disableSync,
		},
	};
});

vi.mock('@/os.js', () => ({
	popupMenu: mocks.popupMenu,
	alert: mocks.alert,
	confirm: mocks.confirm,
	pickEmoji: mocks.pickEmoji,
	popup: mocks.popup,
	toast: mocks.toast,
}));

vi.mock('@/i18n.js', () => ({
	i18n: {
		ts: {
			add: 'Add',
			copy: 'Copy',
			doReaction: 'React',
			info: 'Info',
			emojiMute: 'Mute emoji',
			emojiUnmute: 'Unmute emoji',
			addToEmojiPalette: 'Add to emoji palette',
			edit: 'Edit',
			syncBetweenDevices: 'Sync between devices',
			_emojiMute: {
				addMultiple: 'Add multiple',
				addMultipleDescription: 'Enter emoji keys separated by spaces or line breaks.',
				addMultiplePlaceholder: ':emoji: :emoji@example.com: 😀',
				unrecognizedItems: 'Some items were not recognized.',
			},
		},
		tsx: {
			muteX: ({ x }: { x: string }) => `Mute ${x}`,
			unmuteX: ({ x }: { x: string }) => `Unmute ${x}`,
		},
	},
}));

vi.mock('@/custom-emojis.js', async () => {
	const { shallowRef } = await import('vue');
	return {
		customEmojis: shallowRef([]),
		customEmojisMap: new Map(),
	};
});

vi.mock('@/utility/media-proxy.js', () => ({
	getProxiedImageUrl: (url: string) => url,
	getStaticImageUrl: (url: string) => url,
}));

vi.mock('@/utility/misskey-api.js', () => ({
	misskeyApi: vi.fn(),
	misskeyApiGet: vi.fn(),
}));

vi.mock('@/utility/emoji-palette.js', () => ({
	addToEmojiPalette: vi.fn(),
}));

vi.mock('@/composables/use-tooltip.js', () => ({
	useTooltip: vi.fn(),
}));

vi.mock('@/i.js', () => ({
	$i: null,
}));

vi.mock('@/components/MkCustomEmojiDetailedDialog.vue', () => ({
	default: { template: '<div />' },
}));

vi.mock('@/components/MkButton.vue', () => ({
	default: {
		props: ['disabled'],
		template: '<button type="button" :disabled="disabled"><slot /></button>',
	},
}));

vi.mock('@/components/MkSwitch.vue', () => ({
	default: {
		props: ['modelValue'],
		emits: ['update:modelValue'],
		template: '<label><input type="checkbox" :checked="modelValue" /><slot name="label" /></label>',
	},
}));

vi.mock('@/components/MkTextarea.vue', () => ({
	default: {
		props: ['modelValue', 'placeholder'],
		emits: ['update:modelValue'],
		template: '<div><slot name="label" /><textarea :value="modelValue" :placeholder="placeholder" @input="$emit(\'update:modelValue\', $event.target.value)"></textarea><slot name="caption" /></div>',
	},
}));

const globalConfig = {
	components: {
		MkEmoji,
		MkCustomEmoji,
		SearchMarker: { template: '<div><slot /></div>' },
		SearchLabel: { template: '<span><slot /></span>' },
	},
};

afterEach(cleanup);

beforeEach(() => {
	mocks.popupMenu.mockReset();
	mocks.alert.mockReset();
	mocks.confirm.mockReset();
	mocks.pickEmoji.mockReset();
	mocks.popup.mockReset().mockReturnValue({ dispose: vi.fn() });
	mocks.toast.mockReset();
	mocks.commit.mockReset();
	mocks.isSyncEnabled.mockReset().mockReturnValue(false);
	mocks.mutingEmojis.value = [];
});

describe('Muted emoji blank rendering', () => {
	test('MkEmoji renders an empty span instead of unknown.png when muted and keeps click menu', async () => {
		mocks.mutingEmojis.value = ['😀'];
		const view = render(MkEmoji, {
			props: { emoji: '😀', menu: true },
			global: globalConfig,
		});

		expect(view.container.querySelector('img')).toBeNull();
		const span = view.container.querySelector('span');
		expect(span).not.toBeNull();
		expect(span!.textContent).toBe('');

		await fireEvent.click(span!);
		expect(mocks.popupMenu).toHaveBeenCalledTimes(1);
	});

	test('MkEmoji renders img when ignoreMuted is true', () => {
		mocks.mutingEmojis.value = ['😀'];
		const view = render(MkEmoji, {
			props: { emoji: '😀', ignoreMuted: true },
			global: globalConfig,
		});

		const img = view.container.querySelector('img');
		expect(img).not.toBeNull();
		expect(img!.getAttribute('src')).not.toBe('/client-assets/unknown.png');
	});

	test('MkCustomEmoji renders an empty span instead of unknown.png when muted and keeps click menu', async () => {
		mocks.mutingEmojis.value = [':blobcat@example.com:'];
		const view = render(MkCustomEmoji, {
			props: { name: 'blobcat', host: 'example.com', menu: true },
			global: globalConfig,
		});

		expect(view.container.querySelector('img')).toBeNull();
		const span = view.container.querySelector('span');
		expect(span).not.toBeNull();
		expect(span!.textContent).toBe('');

		await fireEvent.click(span!);
		expect(mocks.popupMenu).toHaveBeenCalledTimes(1);
	});

	test('MkReactionIcon renders blank spans for muted unicode and custom reactions', () => {
		mocks.mutingEmojis.value = ['😀', ':blobcat@example.com:'];

		const unicodeView = render(MkReactionIcon, {
			props: { reaction: '😀' },
			global: globalConfig,
		});
		expect(unicodeView.container.querySelector('img')).toBeNull();
		expect(unicodeView.container.querySelector('span')?.textContent).toBe('');

		const customView = render(MkReactionIcon, {
			props: { reaction: ':blobcat@example.com:', emojiUrl: 'https://example.com/blobcat.png' },
			global: globalConfig,
		});
		expect(customView.container.querySelector('img')).toBeNull();
		expect(customView.container.querySelector('span')?.textContent).toBe('');
	});
});

describe('Bulk emoji mute', () => {
	test.each([
		['空白・改行区切り', ' :foo:  :bar@example.com:\n\t😀\r\n', [':foo:', ':bar@example.com:', '😀'], []],
		['続けて書いたUnicode絵文字', '😀😺🎉', ['😀', '😺', '🎉'], []],
		['続けて書いたカスタム絵文字', ':foo::bar:', [':foo:', ':bar:'], []],
		['混在', ':foo:😀:bar@example.com:😺', [':foo:', '😀', ':bar@example.com:', '😺'], []],
		['ローカル指定と重複', ':foo@.: :foo: 😀😀', [':foo:', '😀'], []],
		['肌の色', '👍🏽🧑🏻‍💻', ['👍🏽', '🧑🏻‍💻'], []],
		['ZWJ', '👨‍👩‍👧🏳️‍🌈', ['👨‍👩‍👧', '🏳️‍🌈'], []],
		['異体字セレクタは入力のまま', '❤ ☎️', ['❤', '☎️'], []],
		['本文で絵文字にならない表記', '©', ['©️'], []],
		['コロン1文字', ':', [], [':']],
		['解釈できない断片', 'abc foo, :: :@example.com: 1 #', [], ['abc', 'foo,', '::', ':@example.com:', '1', '#']],
		['解釈できる部分と断片', 'abc:foo:,😀xyz', [':foo:', '😀'], ['abc', ',', 'xyz']],
		['キー直後の肌の色修飾子', ':foo:🏽x', [':foo:'], ['🏽x']],
		['キー直後の異体字セレクタ', ':foo:\uFE0Fx', [':foo:'], ['\uFE0Fx']],
	])('parseBulkEmojiMuteKeys: %s', (_, input, toAdd, unrecognized) => {
		expect(parseBulkEmojiMuteKeys(input)).toEqual({ toAdd, unrecognized });
	});

	test('parseBulkEmojiMuteKeys skips already muted keys', () => {
		expect(parseBulkEmojiMuteKeys(':baz: :baz@.: 🎉:qux:', [':baz@.:', '🎉'])).toEqual({ toAdd: [':qux:'], unrecognized: [] });
	});

	test.each(['👍🏽', '👨‍👩‍👧', '❤'])('bulk added %s mutes the emoji rendered from a note body', (input) => {
		const [node] = mfm.parseSimple(input);
		if (node.type !== 'unicodeEmoji') throw new Error('not an emoji');
		mocks.mutingEmojis.value = parseBulkEmojiMuteKeys(input).toAdd;
		expect(mocks.mutingEmojis.value).toEqual([node.props.emoji]);

		const view = render(MkEmoji, { props: { emoji: node.props.emoji }, global: globalConfig });

		expect(view.container.querySelector('img')).toBeNull();
	});

	async function submitBulk(input: string) {
		const view = render(MuteBlockEmojiMute, { global: globalConfig });
		const textarea = view.container.querySelector('textarea')!;
		const button = view.getByRole<HTMLButtonElement>('button', { name: 'Add multiple' });
		await fireEvent.update(textarea, input);
		await fireEvent.click(button);
		return { textarea, button };
	}

	test('mute-block.emoji-mute.vue disables the bulk button while empty', () => {
		const view = render(MuteBlockEmojiMute, { global: globalConfig });

		expect(view.getByRole<HTMLButtonElement>('button', { name: 'Add multiple' }).disabled).toBe(true);
	});

	test('mute-block.emoji-mute.vue appends new keys and clears the input', async () => {
		mocks.mutingEmojis.value = [':existing:'];

		const { textarea } = await submitBulk(':existing::foo: :bar@example.com:\n:foo@.: 😀😀');

		expect(mocks.commit).toHaveBeenCalledTimes(1);
		expect(mocks.commit).toHaveBeenCalledWith('mutingEmojis', [':existing:', ':foo:', ':bar@example.com:', '😀']);
		expect(textarea.value).toBe('');
		expect(mocks.alert).not.toHaveBeenCalled();
	});

	test('mute-block.emoji-mute.vue keeps only unrecognized fragments and alerts', async () => {
		const { textarea } = await submitBulk('abc :foo:😀 :');

		expect(mocks.commit).toHaveBeenCalledWith('mutingEmojis', [':foo:', '😀']);
		expect(textarea.value).toBe('abc :');
		expect(mocks.alert).toHaveBeenCalledWith({ type: 'warning', text: 'Some items were not recognized.' });
	});

	test('mute-block.emoji-mute.vue does not commit when all entered keys are already muted', async () => {
		mocks.mutingEmojis.value = [':existing:', '😀'];

		const { textarea } = await submitBulk(':existing@.: 😀');

		expect(mocks.commit).not.toHaveBeenCalled();
		expect(textarea.value).toBe('');
		expect(mocks.alert).not.toHaveBeenCalled();
	});
});
