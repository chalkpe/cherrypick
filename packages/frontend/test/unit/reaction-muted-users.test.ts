/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render } from '@testing-library/vue';
import { ref } from 'vue';
import { preferReactive, preferState } from '../setup.unit.js';

const mocks = vi.hoisted(() => ({
	misskeyApi: vi.fn(),
	popup: vi.fn(),
	tooltips: [] as ((showing: unknown) => Promise<void>)[],
}));

vi.mock('@/os.js', () => ({ popup: mocks.popup, popupMenu: vi.fn(), confirm: vi.fn(), apiWithDialog: vi.fn() }));
vi.mock('@/utility/misskey-api.js', () => ({ misskeyApi: mocks.misskeyApi, misskeyApiGet: vi.fn() }));
vi.mock('@/composables/use-tooltip.js', () => ({ useTooltip: (_el: unknown, onShow: (showing: unknown) => Promise<void>) => mocks.tooltips.push(onShow) }));

import MkDetails from '@/components/MkReactionsViewer.details.vue';
import MkReactedUsersDialog from '@/components/MkReactedUsersDialog.vue';
import MkSubNoteContent from '@/components/MkSubNoteContent.vue';

const alice = { id: 'alice', username: 'alice', host: null };
const muted = { id: 'muted', username: 'muted', host: null, isMuted: true };

function setHidden(value: boolean) {
	preferState.hideMutedUsersFromReactions = value;
	preferReactive.hideMutedUsersFromReactions.value = value;
}

const stubs = {
	MkTooltip: { template: '<div><slot/></div>' },
	MkReactionIcon: true,
	MkAvatar: { props: ['user'], template: '<i :data-user="user.id"/>' },
	MkUserName: true,
};

function renderDetails(users: object[], count: number) {
	return render(MkDetails, {
		props: { showing: true, reaction: ':party:', users, count, anchorElement: window.document.body } as any,
		global: { stubs },
	});
}

const shownUsers = (container: Element) => [...container.querySelectorAll('[data-user]')].map(el => el.getAttribute('data-user'));
const moreText = (container: Element) => container.textContent?.match(/\+\d+/)?.[0] ?? null;

afterEach(() => {
	cleanup();
	setHidden(false);
});

describe('反応ツールチップ', () => {
	test.each([
		[false, ['alice', 'muted']],
		[true, ['alice']],
	])('숨김 설정이 %s일 때의 반응자 목록', (hidden, expected) => {
		setHidden(hidden);
		expect(shownUsers(renderDetails([alice, muted], 2).container)).toEqual(expected);
	});

	test.each([false, true])('숨김 설정이 %s여도 +N은 전체 개수 기준', (hidden) => {
		setHidden(hidden);
		expect(moreText(renderDetails([alice, muted], 15).container)).toBe('+5');
		cleanup();
		expect(moreText(renderDetails([alice, muted], 10).container)).toBeNull();
	});
});

describe('반응한 사용자 대화상자', () => {
	test.each([
		[false, ['alice', 'muted']],
		[true, ['alice']],
	])('숨김 설정이 %s일 때의 목록', async (hidden, expected) => {
		setHidden(hidden);
		mocks.misskeyApi.mockReset().mockImplementation(async (endpoint: string) => endpoint === 'notes/show'
			? { reactions: { '👍': 2 } }
			: [{ user: alice }, { user: muted }]);
		const { container } = render(MkReactedUsersDialog, {
			props: { noteId: 'note' },
			global: { stubs: {
				MkModalWindow: { template: '<div><slot/></div>' },
				MkReactionIcon: true,
				MkA: { template: '<a><slot/></a>' },
				MkUserCardMini: stubs.MkAvatar,
			} },
		});
		await vi.waitFor(() => expect(shownUsers(container)).toEqual(expected));
		expect(container.querySelector('button')?.textContent).toContain('2');
	});
});

describe('좋아요 전용 툴팁', () => {
	beforeEach(() => {
		mocks.tooltips.length = 0;
		mocks.popup.mockReset().mockReturnValue({ dispose: vi.fn() });
	});

	async function showLikeTooltip(users: object[], reactionCount: number) {
		mocks.misskeyApi.mockReset().mockResolvedValue(users.map(user => ({ user })));
		const note = {
			id: 'note', text: 'text', cw: null, files: [], emojis: {}, reactions: {}, reactionEmojis: {},
			reactionCount, renoteCount: 0, repliesCount: 0, reactionAcceptance: 'likeOnly', visibility: 'public',
			createdAt: new Date(0).toISOString(), userId: 'alice', user: alice,
		};
		const view = render(MkSubNoteContent, {
			props: { note } as any,
			shallow: true,
			global: { directives: { 'tooltip': {}, 'user-preview': {}, 'on-appear': {} } },
		} as any);
		// renote, reaction の順に登録される
		await mocks.tooltips.at(-1)!(ref(true));
		view.unmount();
	}

	test('숨김 설정이 꺼져 있으면 뮤트한 반응자만 있어도 열린다', async () => {
		await showLikeTooltip([muted], 1);
		expect(mocks.popup).toHaveBeenCalledOnce();
		expect(mocks.popup.mock.calls[0][1].users).toEqual([muted]);
	});

	test('숨김 설정이 켜져 있고 보일 사람이 없으면 열리지 않는다', async () => {
		setHidden(true);
		await showLikeTooltip([muted], 1);
		expect(mocks.popup).not.toHaveBeenCalled();
	});

	test('숨김 설정이 켜져 있어도 +N이 있으면 열린다', async () => {
		setHidden(true);
		await showLikeTooltip([muted], 11);
		expect(mocks.popup).toHaveBeenCalledOnce();
	});
});
