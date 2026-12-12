/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, fireEvent, render, waitFor } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import { computed, ref } from 'vue';
import type { DirectiveBinding } from 'vue';
import type * as Misskey from 'cherrypick-js';
import type { MisskeyEntity } from '@/utility/paginator.js';
import MkPagination from '@/components/MkPagination.vue';
import { misskeyApi } from '@/utility/misskey-api.js';
import { Paginator } from '@/utility/paginator.js';

vi.mock('@/utility/misskey-api.js', () => ({ misskeyApi: vi.fn() }));
vi.mock('@/preferences.js', () => ({ prefer: { s: {}, r: { enableInfiniteScroll: { value: true } } } }));
vi.mock('@/os.js', () => ({}));
vi.mock('@/components/MkPaginationControl.vue', () => ({ default: {} }));
vi.mock('@/components/MkPullToRefresh.vue', () => ({ default: {} }));
vi.mock('@/components/MkButton.vue', async () => {
	const { defineComponent, h } = await import('vue');
	return {
		default: defineComponent({
			setup: (_, { slots }) => () => h('button', slots.default?.()),
		}),
	};
});

const api = vi.mocked(misskeyApi);
const rateLimitError = { status: 429, code: 'RATE_LIMIT_EXCEEDED' };

afterEach(() => {
	cleanup();
	api.mockReset();
});

function notes(ids: string[]): Misskey.entities.Note[] {
	return ids.map(id => ({ id, createdAt: '2026-11-01T00:00:00.000Z' }) as Misskey.entities.Note);
}

test.each([false, true])('preserves out-of-order streamed notes across reload (shallow: %s)', async (useShallowRef) => {
	vi.mocked(misskeyApi).mockResolvedValueOnce(notes(['100', '090', '080']));
	const paginator = new Paginator('notes/timeline', { insertByIdOrder: true, useShallowRef });
	await paginator.init();

	let respond!: (value: Misskey.entities.Note[]) => void;
	vi.mocked(misskeyApi).mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
	const reloading = paginator.reload();
	for (const note of notes(['120', '119', '095', '070'])) paginator.prepend(note);
	respond(notes(['100', '090', '080']));
	await reloading;

	// 070 is outside the response's loaded range; 119 and 095 must survive.
	expect(paginator.items.value.map(note => note.id)).toEqual(['120', '119', '100', '095', '090', '080']);
});

test('merges queued notes released during reload without duplicates', async () => {
	vi.mocked(misskeyApi).mockResolvedValueOnce(notes(['100', '090', '080']));
	const paginator = new Paginator('notes/timeline', { insertByIdOrder: true, useShallowRef: true });
	await paginator.init();

	let respond!: (value: Misskey.entities.Note[]) => void;
	vi.mocked(misskeyApi).mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
	const reloading = paginator.reload();
	paginator.prepend(notes(['120'])[0]);
	for (const note of notes(['119', '095', '070'])) paginator.enqueue(note);
	paginator.releaseQueue();
	respond(notes(['120', '119', '100', '090', '080']));
	await reloading;

	expect(paginator.items.value.map(note => note.id)).toEqual(['120', '119', '100', '095', '090', '080']);
	expect(paginator.queuedAheadItemsCount.value).toBe(0);
});

test.each([
	{ useShallowRef: false, queued: false },
	{ useShallowRef: true, queued: false },
	{ useShallowRef: false, queued: true },
	{ useShallowRef: true, queued: true },
])('preserves delayed notes while fetching older notes ($useShallowRef, $queued)', async ({ useShallowRef, queued }) => {
	vi.mocked(misskeyApi).mockResolvedValueOnce(notes(['100', '090', '080']));
	const paginator = new Paginator('notes/timeline', { insertByIdOrder: true, useShallowRef });
	await paginator.init();

	let respond!: (value: Misskey.entities.Note[]) => void;
	vi.mocked(misskeyApi).mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
	const loadingOlder = paginator.fetchOlder();
	for (const note of notes(['075', '065', '040'])) {
		if (queued) paginator.enqueue(note);
		else paginator.prepend(note);
	}
	if (queued) paginator.releaseQueue();

	// Do not advance the pagination cursor until the response fills the older range.
	expect(paginator.items.value.map(note => note.id)).toEqual(['100', '090', '080']);
	respond(notes(['070', '065', '060', '050']));
	await loadingOlder;

	// Keep 075, deduplicate 065, and leave 040 for the next page.
	expect(paginator.items.value.map(note => note.id)).toEqual(['100', '090', '080', '075', '070', '065', '060', '050']);
	expect(paginator.queuedAheadItemsCount.value).toBe(0);
});

test('keeps delayed notes when an older page is empty', async () => {
	vi.mocked(misskeyApi).mockResolvedValueOnce(notes(['100', '090', '080']));
	const paginator = new Paginator('notes/timeline', { insertByIdOrder: true, useShallowRef: true });
	await paginator.init();

	let respond!: (value: Misskey.entities.Note[]) => void;
	vi.mocked(misskeyApi).mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
	const loadingOlder = paginator.fetchOlder();
	paginator.prepend(notes(['075'])[0]);
	respond([]);
	await loadingOlder;

	expect(paginator.items.value.map(note => note.id)).toEqual(['100', '090', '080', '075']);
	expect(paginator.canFetchOlder.value).toBe(false);
});

test('preserves delayed notes across a failed older-page request and retry', async () => {
	vi.mocked(misskeyApi).mockResolvedValueOnce(notes(['100', '090', '080']));
	const paginator = new Paginator('notes/timeline', { insertByIdOrder: true, useShallowRef: true });
	await paginator.init();

	let reject!: (reason: Error) => void;
	vi.mocked(misskeyApi).mockImplementationOnce(() => new Promise((_resolve, rejectPromise) => { reject = rejectPromise; }));
	const loadingOlder = paginator.fetchOlder();
	paginator.prepend(notes(['075'])[0]);
	reject(new Error('Network error'));
	await loadingOlder;

	expect(paginator.items.value.map(note => note.id)).toEqual(['100', '090', '080']);
	vi.mocked(misskeyApi).mockResolvedValueOnce(notes(['070', '060', '050']));
	await paginator.fetchOlder();

	expect(paginator.items.value.map(note => note.id)).toEqual(['100', '090', '080', '075', '070', '060', '050']);
});

test('does not restore a delayed note deleted while an older page is loading', async () => {
	vi.mocked(misskeyApi).mockResolvedValueOnce(notes(['100', '090', '080']));
	const paginator = new Paginator('notes/timeline', { insertByIdOrder: true, useShallowRef: true });
	await paginator.init();

	let respond!: (value: Misskey.entities.Note[]) => void;
	vi.mocked(misskeyApi).mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
	const loadingOlder = paginator.fetchOlder();
	for (const note of notes(['075', '065'])) paginator.prepend(note);
	paginator.removeItem('075');
	respond(notes(['070', '060', '050']));
	await loadingOlder;

	expect(paginator.items.value.map(note => note.id)).toEqual(['100', '090', '080', '070', '065', '060', '050']);
});

function page(id: string): MisskeyEntity[] {
	return [{ id, createdAt: '2026-01-01T00:00:00Z' }];
}

test.each(['newest', 'oldest'] as const)('MkPagination ignores a queued appearance callback after 429 and resumes after a manual retry (%s first)', async (order) => {
	api.mockResolvedValueOnce(page('04')).mockRejectedValueOnce(rateLimitError).mockResolvedValueOnce(page('03')).mockResolvedValueOnce(page('02'));
	const paginator = new Paginator('notes/search-by-tag', { order, params: { tag: 'test' } });
	const appear = vi.fn<(_element: HTMLElement, binding: DirectiveBinding<(() => void) | null>) => void>();
	const view = render(MkPagination, {
		props: { paginator, direction: order === 'oldest' ? 'up' : 'down' },
		global: {
			directives: { appear: { mounted: appear } },
			stubs: { MkLoading: true, MkError: true, MkResult: true },
		},
	});

	await view.findByRole('button');
	const loadOnAppear = appear.mock.lastCall?.[1].value;
	expect(loadOnAppear).toBeTypeOf('function');
	loadOnAppear?.();

	await waitFor(() => {
		expect(paginator.fetchOlderFailed.value).toBe(true);
		expect(appear.mock.lastCall?.[1].value).toBeNull();
	});
	// The throttled directive can still invoke the callback from the unmounted button.
	loadOnAppear?.();
	expect(api).toHaveBeenCalledTimes(2);
	await fireEvent.click(view.getByRole('button'));

	await waitFor(() => {
		expect(paginator.fetchOlderFailed.value).toBe(false);
		expect(appear.mock.lastCall?.[1].value).toBeTypeOf('function');
	});
	expect(api).toHaveBeenNthCalledWith(3, 'notes/search-by-tag', expect.objectContaining({ untilId: '04' }));
	appear.mock.lastCall?.[1].value?.();
	await waitFor(() => expect(paginator.items.value.map(item => item.id)).toEqual(
		order === 'oldest' ? ['02', '03', '04'] : ['04', '03', '02'],
	));
	expect(api).toHaveBeenNthCalledWith(4, 'notes/search-by-tag', expect.objectContaining({ untilId: '03' }));
});

test.each([
	{ method: 'fetchOlder', direction: 'older', loading: 'fetchingOlder', canFetch: 'canFetchOlder' },
	{ method: 'fetchNewer', direction: 'newer', loading: 'fetchingNewer', canFetch: 'canFetchNewer' },
] as const)('ignores a previous tab’s late 429 from $method', async ({ method, direction, loading, canFetch }) => {
	const tag = ref('old');
	const paginator = new Paginator('notes/search-by-tag', {
		computedParams: computed(() => ({ tag: tag.value })),
		initialDirection: direction,
	});
	const previousPage = Promise.withResolvers<MisskeyEntity[]>();
	const currentPage = Promise.withResolvers<MisskeyEntity[]>();
	api.mockResolvedValueOnce(page('02')).mockReturnValueOnce(previousPage.promise)
		.mockResolvedValueOnce(page('04')).mockReturnValueOnce(currentPage.promise);
	await paginator.init();
	const previousFetch = paginator[method]();

	tag.value = 'new';
	await paginator.reload();
	expect(paginator[loading].value).toBe(false);
	const currentFetch = paginator[method]();
	expect(api).toHaveBeenNthCalledWith(4, 'notes/search-by-tag', expect.objectContaining({ tag: 'new' }));

	previousPage.reject(rateLimitError);
	await previousFetch;
	expect(paginator.fetchOlderFailed.value).toBe(false);
	expect(paginator[loading].value).toBe(true);
	expect(paginator[canFetch].value).toBe(true);
	expect(paginator.items.value).toEqual(page('04'));

	currentPage.resolve(page(direction === 'older' ? '03' : '05'));
	await currentFetch;
	expect(paginator[loading].value).toBe(false);
	expect(paginator.items.value.map(item => item.id)).toEqual(direction === 'older' ? ['04', '03'] : ['05', '04']);
});

test.each(['fetchOlder', 'fetchNewer'] as const)('ignores a successful %s response from a previous tab', async (method) => {
	const paginator = new Paginator('notes/search-by-tag', { params: { tag: 'test' } });
	const previousPage = Promise.withResolvers<MisskeyEntity[]>();
	api.mockResolvedValueOnce(page('02')).mockReturnValueOnce(previousPage.promise).mockResolvedValueOnce(page('04'));
	await paginator.init();
	const previousFetch = method === 'fetchNewer' ? paginator.fetchNewer({ toQueue: true }) : paginator.fetchOlder();
	await paginator.reload();

	previousPage.resolve(page('03'));
	await previousFetch;
	expect(paginator.items.value).toEqual(page('04'));
	expect(paginator.queuedAheadItemsCount.value).toBe(0);
});

test.each(['resolve', 'reject'] as const)('ignores a stale init when the previous request completes with %s', async (settle) => {
	const paginator = new Paginator('notes/search-by-tag', { params: { tag: 'test' } });
	const previousPage = Promise.withResolvers<MisskeyEntity[]>();
	const currentPage = Promise.withResolvers<MisskeyEntity[]>();
	api.mockReturnValueOnce(previousPage.promise).mockReturnValueOnce(currentPage.promise);
	const previousInit = paginator.init();
	const currentInit = paginator.reload();

	if (settle === 'resolve') {
		previousPage.resolve(page('02'));
	} else {
		previousPage.reject(rateLimitError);
	}
	await previousInit;
	expect(paginator.fetching.value).toBe(true);
	expect(paginator.error.value).toBe(false);
	expect(paginator.items.value).toEqual([]);

	currentPage.resolve(page('04'));
	await currentInit;
	expect(paginator.fetching.value).toBe(false);
	expect(paginator.items.value).toEqual(page('04'));
});
