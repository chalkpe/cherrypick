/*
 * SPDX-FileCopyrightText: noridev and cherrypick-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, fireEvent, render } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import { nextTick } from 'vue';
import Banner from '@/components/MkAnnualRecapBanner.vue';

const status = vi.hoisted(() => vi.fn());
vi.mock('@/utility/misskey-api.js', () => ({ misskeyApi: status }));

function show(accountId: string) {
	return render(Banner, { props: { accountId }, global: { stubs: { MkButton: {
		template: '<button><slot/></button>',
	} } } });
}

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.useRealTimers();
});

test('dismissal persists only for the same account and server year', async () => {
	status.mockResolvedValue({ available: true, asOf: '2025-12-10T00:00:00Z' });
	let view = show('alice');
	await fireEvent.click(await view.findByRole('button', { name: 'Hide' }));
	view.unmount();
	view = show('alice');
	await Promise.resolve();
	await nextTick();
	expect(view.queryByRole('button')).toBeNull();
	view.unmount();
	view = show('bob');
	expect(await view.findByRole('button', { name: 'Hide' })).toBeTruthy();
	view.unmount();
	status.mockResolvedValue({ available: true, asOf: '2026-12-10T00:00:00Z' });
	expect(await show('alice').findByRole('button', { name: 'Hide' })).toBeTruthy();
});

test('expires at midnight UTC according to the status response', async () => {
	vi.useFakeTimers();
	status.mockResolvedValue({ available: true, asOf: '2025-12-31T23:59:59Z' });
	const view = show('alice');
	await Promise.resolve();
	await nextTick();
	expect(status).toHaveBeenCalledWith('i/annual-recap', { statusOnly: true }, undefined, expect.any(AbortSignal));
	expect(view.getByRole('button', { name: 'Hide' })).toBeTruthy();
	await vi.advanceTimersByTimeAsync(1000);
	expect(view.queryByRole('button')).toBeNull();
});
