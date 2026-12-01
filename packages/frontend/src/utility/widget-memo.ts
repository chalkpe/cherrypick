/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// 위젯별 저장 이전부터 있던 스티커 메모는 처음 편집하기 전까지 공용 메모를 보여 준다.
// 그 뒤에 추가한 위젯은 data.ownMemo 표시가 있어 빈 상태로 시작한다.
export function resolveMemo(
	memos: Partial<Record<string, string>>,
	widgetId: string,
	widgetData: Record<string, unknown> | undefined,
	legacyMemo: string | null,
): string {
	return memos[widgetId] ?? (widgetData?.ownMemo ? '' : legacyMemo ?? '');
}
