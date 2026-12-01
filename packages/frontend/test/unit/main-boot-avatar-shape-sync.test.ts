/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { beforeEach, expect, test, vi } from 'vitest';
import { createFakePrefer } from './fake-prefer.js';

const mocks = vi.hoisted(() => ({
	streamHandlers: new Map<string, (...args: any[]) => void>(),
	channelHandlers: new Map<string, (...args: any[]) => void>(),
	updateCurrentAccount: vi.fn(),
	playMisskeySfx: vi.fn(),
	misskeyApi: vi.fn(),
	confirm: vi.fn(async () => ({ canceled: true })),
	prefer: null as any,
	accountRefreshed: Promise.resolve(true) as Promise<boolean | undefined>,
	me: null as any,
	initChatUnreadSubscription: vi.fn(),
	resolveChatUnreadGap: vi.fn(),
	store: { realtimeMode: true, accountSetupWizard: -1, darkMode: false },
}));

vi.mock('@/boot/common.js', () => ({ common: vi.fn(async () => ({ isClientUpdated: false, isClientMigrated: false, lastVersion: '2026.11.0', accountRefreshed: mocks.accountRefreshed })) }));
vi.mock('@@/js/config.js', () => ({ ui: 'default' }));
vi.mock('@/os.js', () => ({
	alert: vi.fn(),
	confirm: mocks.confirm,
	popup: vi.fn(() => ({ dispose: vi.fn() })),
	post: vi.fn(),
	toast: vi.fn(),
}));
vi.mock('@/stream.js', () => ({
	useStream: () => ({
		on: (event: string, handler: (...args: any[]) => void) => mocks.streamHandlers.set(event, handler),
		useChannel: () => ({
			on: (event: string, handler: (...args: any[]) => void) => mocks.channelHandlers.set(event, handler),
		}),
	}),
}));
vi.mock('@/utility/sound.js', () => ({ playMisskeySfx: mocks.playMisskeySfx }));
vi.mock('@/i.js', () => {
	mocks.me = { id: 'viewer', token: 'viewer-token', isDeleted: false, loggedInDays: 0, notesCount: 0, followersCount: 0, createdAt: '2026-01-01T00:00:00.000Z', policies: { canSetFederationAvatarShape: true } };
	return { $i: mocks.me };
});
vi.mock('@/instance.js', () => ({ instance: { repositoryUrl: 'https://github.com/chalkpe/cherrypick' } }));
vi.mock('@/store.js', () => ({ store: { loaded: Promise.resolve(), s: mocks.store, set: vi.fn() } }));
vi.mock('@/chat-unread-subscription.js', () => ({
	initChatUnreadSubscription: mocks.initChatUnreadSubscription,
	resolveChatUnreadGap: mocks.resolveChatUnreadGap,
}));
vi.mock('@/utility/reaction-picker.js', () => ({ reactionPicker: { init: vi.fn() } }));
vi.mock('@/local-storage.js', () => ({ miLocalStorage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }));
vi.mock('@/utility/achievements.js', () => ({ claimAchievement: vi.fn(), claimedAchievements: ['client30min', 'client60min', 'justPlainLucky'] }));
vi.mock('@/utility/initialize-sw.js', () => ({ initializeSw: vi.fn() }));
vi.mock('@/utility/emoji-picker.js', () => ({ emojiPicker: { init: vi.fn() } }));
vi.mock('@/router.js', () => ({ mainRouter: { push: vi.fn() } }));
vi.mock('@/utility/hotkey.js', () => ({ makeHotkey: vi.fn(() => () => {}) }));
vi.mock('@/custom-emojis.js', () => ({ addCustomEmoji: vi.fn(), removeCustomEmojis: vi.fn(), updateCustomEmojis: vi.fn() }));
vi.mock('@/preferences.js', () => {
	mocks.prefer = createFakePrefer({
		menu: [],
		serverDisconnectedBehavior: 'quiet',
		enableSeasonalScreenEffect: false,
		welcomeBackToast: false,
		setFederationAvatarShape: true,
		squareAvatars: true,
		syncDeviceDarkMode: false,
		'deck.useSimpleUiForNonRootPages': false,
	});
	return { prefer: mocks.prefer };
});
vi.mock('@/accounts.js', () => ({ updateCurrentAccount: mocks.updateCurrentAccount }));
vi.mock('@/utility/unison-reload.js', () => ({ unisonReload: vi.fn() }));
vi.mock('@/utility/is-birthday.js', () => ({ isBirthday: () => false }));
vi.mock('@/filters/user.js', () => ({ userName: () => 'Viewer' }));
vi.mock('@/utility/misskey-api.js', () => ({ misskeyApi: mocks.misskeyApi }));
vi.mock('@/utility/snow-effect-watcher.js', () => ({ watchSnowEffect: vi.fn() }));

import { mainBoot } from '@/boot/main-boot.js';
import { initializeSw } from '@/utility/initialize-sw.js';

beforeEach(() => {
	vi.clearAllMocks();
	mocks.misskeyApi.mockResolvedValue({});
	mocks.accountRefreshed = Promise.resolve(true);
	mocks.prefer.reset({
		menu: [],
		serverDisconnectedBehavior: 'quiet',
		enableSeasonalScreenEffect: false,
		welcomeBackToast: false,
		setFederationAvatarShape: true,
		squareAvatars: true,
		syncDeviceDarkMode: false,
		'deck.useSimpleUiForNonRootPages': false,
	});
	Object.assign(mocks.me, { setFederationAvatarShape: true, isSquareAvatars: true });
});

const flush = () => new Promise(resolve => window.setTimeout(resolve, 0));

test('boot does not save the avatar shape when the server already matches', async () => {
	await mainBoot();
	await flush();

	expect(mocks.misskeyApi).not.toHaveBeenCalled();
});

test('boot compares against the refreshed account, not the cached one', async () => {
	let refresh!: (value: boolean) => void;
	mocks.accountRefreshed = new Promise(resolve => { refresh = resolve; });
	mocks.me.isSquareAvatars = false;

	// 계정 갱신이 끝나지 않아도 부팅은 끝난다
	await mainBoot();
	expect(mocks.misskeyApi).not.toHaveBeenCalled();

	mocks.me.isSquareAvatars = true;
	refresh(true);
	await flush();

	expect(mocks.misskeyApi).not.toHaveBeenCalled();
});

test('boot saves the avatar shape once when the server differs', async () => {
	mocks.me.isSquareAvatars = false;
	await mainBoot();
	await flush();

	expect(mocks.misskeyApi).toHaveBeenCalledTimes(1);
	expect(mocks.misskeyApi).toHaveBeenCalledWith('i/update', { setFederationAvatarShape: true, isSquareAvatars: true });
});

test('boot saves nothing when the account could not be refreshed', async () => {
	mocks.accountRefreshed = Promise.resolve(undefined);
	mocks.me.isSquareAvatars = false;
	await mainBoot();
	await flush();

	expect(mocks.misskeyApi).not.toHaveBeenCalled();
});

test('boot completes when saving the avatar shape is rejected', async () => {
	const unhandled = vi.fn();
	process.on('unhandledRejection', unhandled);
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
	const error = { code: 'RATE_LIMIT_EXCEEDED' };
	mocks.misskeyApi.mockRejectedValueOnce(error);
	mocks.me.isSquareAvatars = false;

	try {
		await mainBoot();
		await flush();

		expect(mocks.misskeyApi).toHaveBeenCalledTimes(1);
		expect(initializeSw).toHaveBeenCalledTimes(1);
		expect(consoleError).toHaveBeenCalledWith(expect.any(String), error);
		expect(unhandled).not.toHaveBeenCalled();
	} finally {
		process.off('unhandledRejection', unhandled);
		consoleError.mockRestore();
	}
});
