/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { isRef } from 'vue';

const mocks = vi.hoisted(() => ({
	me: { id: 'me', alwaysMarkNsfw: false, policies: { alwaysMarkNsfw: false, watermarkAvailable: false } },
	uploadFile: vi.fn(),
}));

vi.mock('@/os.js', () => ({}));
vi.mock('@/i.js', () => ({ $i: mocks.me, ensureSignin: () => mocks.me }));
vi.mock('@/preferences.js', async () => ({ prefer: (await import('./fake-prefer.js')).createFakePrefer({ keepOriginalFilename: true, uploadFolder: null, defaultImageCompressionLevel: 0, defaultVideoCompressionLevel: 0, watermarkPresets: [] }) }));
vi.mock('@/utility/drive.js', () => ({ uploadFile: mocks.uploadFile, UploadAbortedError: class extends Error {} }));

import { useUploader, isAlwaysMarkNsfw } from '@/composables/use-uploader.js';
import type { MenuItem } from '@/types/menu.js';
import { i18n } from '@/i18n.js';

const driveFile = { id: 'file' };

function setup(options: Parameters<typeof useUploader>[0] = {}) {
	const uploader = useUploader(options);
	uploader.addFiles([new File(['x'], 'a.txt', { type: 'text/plain' })]);
	const item = uploader.items.value[0];
	return { uploader, item };
}

// 메뉴의 민감 스위치 (ref 로 값을 읽고 쓰는 항목)
function sensitiveSwitch(menu: MenuItem[]) {
	const found = menu.find(m => m != null && 'text' in m && m.text === i18n.ts.sensitive);
	if (found == null || !('ref' in found) || !isRef(found.ref)) throw new Error('sensitive switch not found');
	return found as typeof found & { disabled?: boolean };
}

function lastUploadParams() {
	return mocks.uploadFile.mock.lastCall![1] as { isSensitive: boolean; token?: string };
}

describe('업로드 계정 기준의 민감 표시 강제', () => {
	beforeEach(() => {
		mocks.me.alwaysMarkNsfw = false;
		mocks.me.policies.alwaysMarkNsfw = false;
		mocks.uploadFile.mockReset();
		mocks.uploadFile.mockReturnValue({ filePromise: Promise.resolve(driveFile), abort: vi.fn() });
	});

	afterEach(() => vi.restoreAllMocks());

	test('로그인 계정만 강제이고 다른 계정으로 게시하면 스위치를 끌 수 있고 요청도 isSensitive: false', async () => {
		mocks.me.alwaysMarkNsfw = true;
		const other = { id: 'other', token: 'other-token', maxFileSizeMb: 10, alwaysMarkNsfw: false };
		const { uploader, item } = setup({ getSensitiveAccount: () => other });

		const sw = sensitiveSwitch(uploader.getMenu(item, () => other));
		expect(sw.disabled).toBe(false);
		expect(sw.ref!.value).toBe(false);
		expect(uploader.isItemSensitive(item)).toBe(false);

		await uploader.upload(other);
		expect(lastUploadParams()).toMatchObject({ isSensitive: false, token: 'other-token' });
	});

	test('게시 계정만 강제이면 업로드 전 표시가 켜지고 요청도 isSensitive: true', async () => {
		const other = { id: 'other', token: 'other-token', maxFileSizeMb: 10, alwaysMarkNsfw: true };
		const { uploader, item } = setup({ getSensitiveAccount: () => other });

		const sw = sensitiveSwitch(uploader.getMenu(item, () => other));
		expect(sw.disabled).toBe(true);
		expect(sw.ref!.value).toBe(true);
		expect(uploader.isItemSensitive(item)).toBe(true);

		await uploader.upload(other);
		expect(lastUploadParams()).toMatchObject({ isSensitive: true, token: 'other-token' });
	});

	test('게시 계정을 바꾸면 이미 첨부한 항목의 표시와 요청도 바뀐 계정을 따른다', async () => {
		let forced = true;
		const account = () => ({ id: 'other', token: 't', maxFileSizeMb: 10, alwaysMarkNsfw: forced });
		const { uploader, item } = setup({ getSensitiveAccount: account });
		expect(uploader.isItemSensitive(item)).toBe(true);

		forced = false;
		expect(uploader.isItemSensitive(item)).toBe(false);
		expect(sensitiveSwitch(uploader.getMenu(item, account)).disabled).toBe(false);
		await uploader.upload(account());
		expect(lastUploadParams().isSensitive).toBe(false);
	});

	test('계정을 지정하지 않으면 로그인 계정 기준 (설정 또는 역할 정책)', async () => {
		for (const [setting, policy] of [[true, false], [false, true]] as const) {
			mocks.me.alwaysMarkNsfw = setting;
			mocks.me.policies.alwaysMarkNsfw = policy;
			const { uploader, item } = setup();

			const sw = sensitiveSwitch(uploader.getMenu(item));
			expect(sw.disabled).toBe(true);
			expect(sw.ref!.value).toBe(true);
			expect(uploader.isItemSensitive(item)).toBe(true);

			await uploader.upload();
			expect(lastUploadParams().isSensitive).toBe(true);
		}

		mocks.me.alwaysMarkNsfw = false;
		mocks.me.policies.alwaysMarkNsfw = false;
		const { uploader, item } = setup();
		expect(sensitiveSwitch(uploader.getMenu(item)).disabled).toBe(false);
		await uploader.upload();
		expect(lastUploadParams().isSensitive).toBe(false);
	});

	test('isAlwaysMarkNsfw 는 계정 설정과 역할 정책 중 하나만 켜져도 참', () => {
		expect(isAlwaysMarkNsfw({ alwaysMarkNsfw: true, policies: {} })).toBe(true);
		expect(isAlwaysMarkNsfw({ alwaysMarkNsfw: false, policies: { alwaysMarkNsfw: true } })).toBe(true);
		expect(isAlwaysMarkNsfw({ policies: {} })).toBe(false);
	});
});
