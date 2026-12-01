/*
 * SPDX-FileCopyrightText: syuilo and misskey-project & noridev and cherrypick-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/vue';
import { defineComponent, h, nextTick, Suspense } from 'vue';
import MuteBlock from '@/pages/settings/mute-block.vue';

const mocks = vi.hoisted(async () => {
	const { reactive } = await import('vue');
	return {
		alert: vi.fn(),
		api: vi.fn(),
		errorDialog: vi.fn(),
		updateAccount: vi.fn(),
		me: reactive({ id: 'viewer', mutedWords: [] as (string | string[])[], hardMutedWords: [] as (string | string[])[], mutedInstances: [] as string[] }),
	};
});

vi.mock('@/os.js', async () => {
	const { alert, api, errorDialog } = await mocks;
	return {
		alert,
		popupMenu: vi.fn(),
		// 실제 함수처럼 요청 결과를 돌려주고, 실패하면 오류 대화상자를 띄운다.
		apiWithDialog: (endpoint: string, data: unknown) => {
			const promise = api(endpoint, data);
			promise.catch(errorDialog);
			return promise;
		},
	};
});
vi.mock('@/utility/misskey-api.js', async () => ({ misskeyApi: (await mocks).api }));
vi.mock('@/i.js', async () => {
	const { me } = await mocks;
	return { $i: me, ensureSignin: () => me };
});
vi.mock('@/accounts.js', async () => {
	const { updateAccount } = await mocks;
	return { updateCurrentAccount: updateAccount };
});
vi.mock('@/page.js', () => ({ definePage: vi.fn() }));
vi.mock('@/instance.js', () => ({ instance: {} }));
vi.mock('@/preferences.js', async () => {
	const { ref } = await import('vue');
	return { prefer: { model: () => ref(false) } };
});
vi.mock('@/utility/paginator.js', () => ({ Paginator: class {} }));
vi.mock('@/utility/reload-suggest.js', () => ({ suggestReload: vi.fn() }));
vi.mock('@/pages/settings/mute-block.emoji-mute.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/MkPagination.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/MkUserCardMini.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/MkFeatureBanner.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/MkInfo.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/MkSwitch.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/MkFolder.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('@/components/global/SearchMarker.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('@/components/MkButton.vue', () => ({ default: { props: ['disabled', 'wait'], template: '<button :disabled="disabled || wait"><slot /></button>' } }));
vi.mock('@/components/MkTextarea.vue', () => ({
	default: {
		props: ['modelValue'],
		emits: ['update:modelValue'],
		template: '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"></textarea>',
	},
}));

afterEach(cleanup);

beforeEach(async () => {
	const { alert, api, errorDialog, updateAccount, me } = await mocks;
	alert.mockReset();
	api.mockReset();
	errorDialog.mockReset();
	updateAccount.mockReset().mockImplementation((data: Record<string, unknown>) => { Object.assign(me, data); });
	me.mutedWords = [['기존']];
	me.hardMutedWords = [['기존']];
	me.mutedInstances = ['old.example'];
});

async function flush() {
	// 대기 중인 microtask가 몇 단계든 모두 끝난 뒤에 넘어간다.
	await new Promise(resolve => window.setTimeout(resolve));
	await nextTick();
}

function deferred() {
	let resolve!: (value: unknown) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

// 화면 순서: 단어 뮤트, 하드 단어 뮤트, 서버 뮤트
const targets = [
	{ name: '단어 뮤트', index: 0, key: 'mutedWords', before: '기존', draft: '기존\n새 단어', sent: [['기존'], ['새', '단어']], saved: [['기존'], ['응답']], shown: '기존\n응답' },
	{ name: '하드 단어 뮤트', index: 1, key: 'hardMutedWords', before: '기존', draft: '기존\n새 단어', sent: [['기존'], ['새', '단어']], saved: [['기존'], ['응답']], shown: '기존\n응답' },
	{ name: '서버 뮤트', index: 2, key: 'mutedInstances', before: 'old.example', draft: 'old.example\n new.example ', sent: ['old.example', 'new.example'], saved: ['old.example', 'saved.example'], shown: 'old.example\nsaved.example' },
] as const;

async function mountPage(index: number) {
	const Host = defineComponent({ render: () => h(Suspense, null, { default: () => h(MuteBlock) }) });
	const view = render(Host, { global: { stubs: { PageWithHeader: { template: '<div><slot /></div>' }, MkResult: true } } });
	await vi.waitFor(() => expect(view.container.querySelectorAll('textarea')).toHaveLength(3));
	const textarea = view.container.querySelectorAll('textarea')[index];
	let el: Element | null = textarea;
	while (el && !el.querySelector('button')) el = el.parentElement;
	const button = el!.querySelector('button')!;
	return { textarea, button };
}

describe.each(targets)('$name 저장', ({ index, key, before, draft, sent, saved, shown }) => {
	test('응답을 기다리는 동안 다시 누를 수 없고, 성공하면 응답의 목록을 계정 정보와 입력칸에 반영한다', async () => {
		const { api, updateAccount, me } = await mocks;
		const request = deferred();
		api.mockReturnValue(request.promise);
		const { textarea, button } = await mountPage(index);

		await fireEvent.update(textarea, draft);
		await fireEvent.click(button);
		await fireEvent.click(button);

		expect(api).toHaveBeenCalledTimes(1);
		expect(api).toHaveBeenCalledWith('i/update', { [key]: sent });
		expect(button.disabled).toBe(true);
		expect(updateAccount).not.toHaveBeenCalled();

		request.resolve({ ...me, [key]: saved });
		await flush();

		expect(updateAccount).toHaveBeenCalledWith({ [key]: saved });
		expect(textarea.value).toBe(shown);
		expect(button.disabled).toBe(true);
	});

	test('실패하면 오류를 알리고 입력칸을 그대로 둔 채 다시 저장할 수 있다', async () => {
		const { api, errorDialog, updateAccount } = await mocks;
		const request = deferred();
		api.mockReturnValue(request.promise);
		const { textarea, button } = await mountPage(index);

		await fireEvent.update(textarea, draft);
		await fireEvent.click(button);
		const error = { code: 'RATE_LIMIT_EXCEEDED' };
		request.reject(error);
		await flush();

		expect(errorDialog).toHaveBeenCalledWith(error);
		expect(updateAccount).not.toHaveBeenCalled();
		expect(textarea.value).toBe(draft);
		expect(button.disabled).toBe(false);
	});

	test('저장 중에 입력칸을 고치면 응답이 와도 그대로 두고, 계정 정보만 갱신한 뒤 다시 저장할 수 있다', async () => {
		const { api, updateAccount, me } = await mocks;
		const request = deferred();
		api.mockReturnValue(request.promise);
		const { textarea, button } = await mountPage(index);

		await fireEvent.update(textarea, draft);
		await fireEvent.click(button);
		await fireEvent.update(textarea, `${draft}\nmore.example`);
		expect(button.disabled).toBe(true);

		request.resolve({ ...me, [key]: saved });
		await flush();

		expect(updateAccount).toHaveBeenCalledWith({ [key]: saved });
		expect(textarea.value).toBe(`${draft}\nmore.example`);
		expect(button.disabled).toBe(false);
	});

	test('계정 정보가 바뀌어도 입력칸은 따라 바뀌지 않는다', async () => {
		const { me } = await mocks;
		const { textarea } = await mountPage(index);

		Object.assign(me, { [key]: saved });
		await flush();

		expect(textarea.value).toBe(before);
	});
});

describe.each(targets.filter(target => target.key !== 'mutedInstances'))('$name 정규 표현식 오류', ({ index }) => {
	test('안내 문구에 영어 탭 이름을 섞지 않고, 저장 요청을 보내지 않는다', async () => {
		const { alert, api } = await mocks;
		const { textarea, button } = await mountPage(index);

		await fireEvent.update(textarea, '기존\n/코인(/');
		await fireEvent.click(button);
		await flush();

		expect(alert).toHaveBeenCalledTimes(1);
		const { text } = alert.mock.calls[0][0] as { text: string };
		const [description, detail] = text.split('\n');
		expect(description).not.toMatch(/ {2}/);
		expect(description).toBe('An error occurred in the regular expression on line 2 of your word mutes:');
		expect(description).not.toMatch(/word mute(?!s)/);
		expect(detail).toMatch(/^SyntaxError: /);
		expect(api).not.toHaveBeenCalled();
	});
});
