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

// 위젯을 지우면 함께 사라지는 내용이 있는지. 내용이 저장된 적 없는 메모가 보여 주는 공용 메모는 남으므로 해당하지 않는다.
export function hasWidgetContent(widget: { name: string; data: Record<string, unknown> }): boolean {
	if (!Object.hasOwn(WIDGET_CONTENT_KEYS, widget.name)) return false;
	const content = widget.data[WIDGET_CONTENT_KEYS[widget.name as keyof typeof WIDGET_CONTENT_KEYS]];
	if (typeof content === 'string') return content.trim() !== '';
	return Array.isArray(content) && content.length > 0;
}
