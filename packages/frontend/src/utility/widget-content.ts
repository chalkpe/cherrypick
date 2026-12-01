/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// 사용자가 위젯 화면에서 쓴 내용을 위젯 데이터에 담는 위젯과 그 필드
export const WIDGET_CONTENT_KEYS = {
	memo: 'text',
	raffle: 'text',
	checklist: 'items',
} as const;

// 위젯 내용은 설정 프로필에 담겨 localStorage(약 500만 자)를 다른 키와 나눠 쓴다.
// 위젯 하나가 2만 자 안팎이면 열 개를 채워도 한도의 5% 정도다.
export const WIDGET_TEXT_MAX_LENGTH = 20000;
export const CHECKLIST_MAX_ITEMS = 100;
export const CHECKLIST_ITEM_MAX_LENGTH = 200;

const PROBE_KEY = 'widgetContentProbe';
const PROBE_MARGIN = 1024;

/**
 * 내용이 늘어나는 만큼의 저장 공간이 남아 있는지 써 보고 확인한다.
 * 설정 저장은 실패해도 메모리의 값을 먼저 바꾸고, 위젯 이벤트로는 예외가 돌아오지 않으므로 저장 전에 확인한다.
 */
export function hasRoomForWidgetContent(previous: unknown, next: unknown): boolean {
	const growth = JSON.stringify(next).length - (JSON.stringify(previous)?.length ?? 0);
	if (growth <= 0) return true;

	try {
		window.localStorage.setItem(PROBE_KEY, 'x'.repeat(growth + PROBE_MARGIN));
		window.localStorage.removeItem(PROBE_KEY);
		return true;
	} catch {
		return false;
	}
}
