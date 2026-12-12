/*
 * SPDX-FileCopyrightText: noridev and cherrypick-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { expect, test } from './fixtures.js';
import { api, registerUser } from './shared.js';
import type { Page } from 'playwright';

test.use({ serviceWorkers: 'block' });

async function signInAsNewUser(page: Page, baseURL: string) {
	const user = await registerUser(baseURL, 'recap' + Date.now(), 'recap-test');
	await api(baseURL, 'i/registry/set', { i: user.token, scope: ['client', 'base'], key: 'accountSetupWizard', value: -1 });
	const account = { ...await api(baseURL, 'i', { i: user.token }), token: user.token };
	const draft = JSON.stringify({ ['note:' + user.id]: { updatedAt: Date.now(), data: { text: 'Saved draft', files: [] } } });
	await page.addInitScript(({ account, draft }) => {
		localStorage.setItem('account', JSON.stringify(account));
		localStorage.setItem(`pizzax::base::cache::${account.id}`, JSON.stringify({ accountSetupWizard: -1 }));
		localStorage.setItem('drafts', draft);
		localStorage.setItem('lang', 'en-US');
	}, { account, draft });
	return { user, draft };
}

async function stubRecapWithStats(page: Page, baseURL: string, token: string) {
	const createNote = async (text: string) => (await api(baseURL, 'notes/create', { i: token, text })).createdNote;
	const renoted = { ...await createNote('garden '.repeat(90)), renoteCount: 17 };
	const reacted = { ...await createNote('flowers'), cw: 'Garden warning', reactions: { '👍': 23 }, reactionCount: 23 };
	// The UI can be exercised throughout the year. The endpoint tests exercise the server clock.
	await page.route('**/api/i/annual-recap', route => route.fulfill({ json: {
		asOf: '2024-12-10T00:00:00Z', available: true,
		stats: route.request().postDataJSON().statusOnly ? null : {
			notesCount: 2, activeDays: 2, longestStreak: 2, months: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
			mostRenoted: renoted, mostReacted: reacted, tag: { name: 'garden', count: 2 }, reactions: [{ name: '👍', count: 1 }, { name: ':' + 'garden'.repeat(28) + '@invalid.test:', count: 1 }],
		},
	} }));
	return { renoted };
}

test('shares the preview PNG with its caption and preserves the existing draft', async ({ page, baseURL }) => {
	// Two real captures (the first preview and the one after going back) took 11s and 19s on CI.
	test.setTimeout(90_000);
	const { user, draft } = await signInAsNewUser(page, baseURL!);
	const { renoted } = await stubRecapWithStats(page, baseURL!, user.token);
	await page.goto('/settings');
	const link = page.getByRole('link', { name: 'My year in review' });
	await expect(link).toBeVisible();
	await expect(link.locator('.ti-gift')).toBeVisible();
	await link.click();
	const preview = page.locator('img[src^="blob:"]');
	await expect(preview).toBeVisible({ timeout: 30000 });
	expect(await preview.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1080);
	await page.setViewportSize({ width: 1280, height: 900 });
	const firstUrl = await preview.getAttribute('src');
	await expect(preview).toHaveAttribute('alt', /Garden warning flowers/);
	const save = page.getByRole('link', { name: 'Save image' });
	await expect(save).toHaveAttribute('href', firstUrl!);
	const downloading = page.waitForEvent('download');
	await save.click();
	expect((await downloading).suggestedFilename()).toBe('CherryPick-2024.png');
	await expect(page.getByTestId('post-form-text')).toHaveCount(0);
	let release!: () => void;
	const hold = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/api/drive/files/create', async route => {
		const response = await route.fetch();
		await hold;
		await route.fulfill({ response });
	}, { times: 1 });
	const pending = page.waitForRequest(r => r.url().endsWith('/api/drive/files/create'));
	await preview.click();
	await pending;
	await page.getByRole('link', { name: 'Most renoted note' }).click();
	await expect(page).toHaveURL(new RegExp('/notes/' + renoted.id));
	release();
	await expect(page.getByTestId('post-form-text')).toHaveCount(0);
	await page.goBack();
	await expect(preview).toBeVisible({ timeout: 30000 });
	await expect(preview).not.toHaveAttribute('src', firstUrl!);
	await expect(page.getByTestId('post-form-text')).toHaveCount(0);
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
	expect(file.comment).toMatch(/Most renoted note[^\n]*?17.*Most reacted note[^\n]*?23/);
	expect(file.comment.length).toBeLessThanOrEqual(512);
	await expect(page.locator(`[data-id="${file.id}"]`)).toBeVisible();
	await expect(page.getByTestId('post-form-text')).toHaveValue('#연말결산2024\n');
	await expect(page.getByTestId('post-form-text')).toBeFocused();
	await page.keyboard.type('My year in review');
	await expect(page.getByTestId('post-form-text')).toHaveValue('#연말결산2024\nMy year in review');
	expect(await page.evaluate(() => localStorage.getItem('drafts'))).toBe(draft);
});

test('fills the bottom of the canvas when a card is painted short', async ({ page, baseURL }) => {
	const { user } = await signInAsNewUser(page, baseURL!);
	await stubRecapWithStats(page, baseURL!, user.token);
	await page.setViewportSize({ width: 1280, height: 900 });
	// Reproduce WebKit painting a complete, shorter card at the top of the canvas.
	await page.addInitScript(() => {
		CanvasRenderingContext2D.prototype.drawImage = new Proxy(CanvasRenderingContext2D.prototype.drawImage, {
			apply(draw, ctx, args) {
				const [image] = args;
				if (ctx.canvas.width === 1080 && args.length === 5 && image instanceof HTMLImageElement && image.src.startsWith('data:image/svg+xml')) {
					args[4] -= 199;
				}
				return Reflect.apply(draw, ctx, args);
			},
		});
	});
	await page.goto('/settings/annual-recap');
	const preview = page.locator('img[src^="blob:"]');
	await expect(preview).toBeVisible({ timeout: 30000 });
	const { bottomPixels, themePixel } = await preview.evaluate(el => {
		const image = el as HTMLImageElement;
		const canvas = document.createElement('canvas');
		canvas.width = 1;
		canvas.height = 8;
		const ctx = canvas.getContext('2d')!;
		ctx.drawImage(image, 10, image.naturalHeight - 8, 1, 8, 0, 0, 1, 8);
		const bottomPixels = [...ctx.getImageData(0, 0, 1, 8).data];
		ctx.clearRect(0, 0, 1, 1);
		ctx.fillStyle = getComputedStyle(document.documentElement).backgroundColor;
		ctx.fillRect(0, 0, 1, 1);
		return { bottomPixels, themePixel: [...ctx.getImageData(0, 0, 1, 1).data] };
	});
	expect(bottomPixels.slice(0, 4)).toEqual(themePixel);
	expect(bottomPixels[3]).toBeGreaterThan(0);
	expect(bottomPixels[31]).toBeGreaterThan(0);
});

test('closes the entry points outside the recap season', async ({ page, baseURL }) => {
	await signInAsNewUser(page, baseURL!);
	const link = page.getByRole('link', { name: 'My year in review' });
	const preview = page.locator('img[src^="blob:"]');
	const save = page.getByRole('link', { name: 'Save image' });
	await page.route('**/api/i/annual-recap', route => route.fulfill({ json: {
		available: false, asOf: '2025-01-01T00:00:00Z', stats: null,
	} }));
	await page.setViewportSize({ width: 320, height: 800 });
	const status = page.waitForResponse(r => r.url().endsWith('/api/i/annual-recap') && r.request().postDataJSON().statusOnly);
	await page.goto('/settings');
	await status;
	await expect(link).toHaveCount(0);
	await page.goto('/settings/annual-recap');
	await expect(page.getByText('Available December 10–31 (UTC).')).toBeVisible();
	await expect(preview).toHaveCount(0);
	await expect(save).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Share with note' })).toHaveCount(0);

	await page.route('**/api/i/annual-recap', route => route.fulfill({ json: {
		available: true, asOf: '2024-12-31T23:59:58Z', stats: null,
	} }));
	await page.goto('/settings');
	await expect(link).toBeVisible();
	await expect(link).toHaveCount(0);
});
