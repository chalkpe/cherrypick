/*
 * SPDX-FileCopyrightText: noridev and cherrypick-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { expect, test } from './fixtures.js';
import { api, registerUser } from './shared.js';

test('shares the preview PNG with its caption and preserves the existing draft', async ({ page, baseURL }) => {
	const user = await registerUser(baseURL!, 'recap' + Date.now(), 'recap-test');
	await api(baseURL!, 'i/registry/set', { i: user.token, scope: ['client', 'base'], key: 'accountSetupWizard', value: -1 });
	const account = { ...await api(baseURL!, 'i', { i: user.token }), token: user.token };
	const draft = JSON.stringify({ ['note:' + user.id]: { updatedAt: Date.now(), data: { text: 'Saved draft', files: [] } } });
	await page.addInitScript(({ account, draft }) => {
		localStorage.setItem('account', JSON.stringify(account));
		localStorage.setItem(`pizzax::base::cache::${account.id}`, JSON.stringify({ accountSetupWizard: -1 }));
		localStorage.setItem('drafts', draft);
		localStorage.setItem('lang', 'en-US');
	}, { account, draft });
	// The UI can be exercised throughout the year. The endpoint tests exercise the server clock.
	await page.route('**/api/i/annual-recap', route => route.fulfill({ json: {
		asOf: '2024-12-10T00:00:00Z', available: true,
		stats: route.request().postDataJSON().statusOnly ? null : {
			notesCount: 2, activeDays: 2, longestStreak: 2, months: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
			mostRenoted: null, mostReacted: null, tag: { name: 'garden', count: 2 }, reactions: [{ name: '👍', count: 1 }, { name: ':' + 'garden'.repeat(28) + '@invalid.test:', count: 1 }],
		},
	} }));
	await page.goto('/settings');
	const link = page.getByRole('link', { name: 'My year in review' });
	await expect(link).toBeVisible();
	await expect(link.locator('.ti-gift')).toBeVisible();
	await link.click();
	const preview = page.locator('img[src^="blob:"]');
	await expect(preview).toBeVisible({ timeout: 30000 });
	expect(await preview.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1080);
	const bytes = await preview.evaluate(async el => Array.from(new Uint8Array(await (await fetch((el as HTMLImageElement).src)).arrayBuffer())));
	await page.route('**/api/drive/files/create', route => route.abort(), { times: 1 });
	await preview.click();
	await page.getByTestId('modal-dialog-ok').click();
	const uploaded = page.waitForResponse(r => r.url().endsWith('/api/drive/files/create'));
	await preview.click();
	const response = await uploaded;
	expect(response.status()).toBe(200);
	const file = await response.json();
	expect(file.md5).toBe(createHash('md5').update(Buffer.from(bytes)).digest('hex'));
	expect(file.comment).toContain('#garden');
	await expect(page.locator(`[data-id="${file.id}"]`)).toBeVisible();
	await expect(page.getByTestId('post-form-text')).toHaveValue('');
	expect(await page.evaluate(() => localStorage.getItem('drafts'))).toBe(draft);

	await page.route('**/api/i/annual-recap', route => route.fulfill({ json: {
		available: false, asOf: '2025-01-01T00:00:00Z', stats: null,
	} }));
	const status = page.waitForResponse(r => r.url().endsWith('/api/i/annual-recap') && r.request().postDataJSON().statusOnly);
	await page.goto('/settings');
	await status;
	await expect(link).toHaveCount(0);
	await page.goto('/settings/annual-recap');
	await expect(page.getByText('Available December 10–31 (UTC).')).toBeVisible();
	await expect(preview).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Share with note' })).toHaveCount(0);
});
