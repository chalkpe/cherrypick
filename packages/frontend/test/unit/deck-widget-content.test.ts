/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test } from 'vitest';
import { applyStoredWidgetContent } from '@/utility/deck-widget-content.js';

function columns(name: string, data: Record<string, unknown>) {
	return [{ id: 'c1', width: 300, widgets: [{ id: 'w1', name, data }] }];
}

test('저장된 위젯 내용이 다르면 화면의 칼럼에 반영하고 다른 칼럼 값은 유지한다', () => {
	const current = columns('memo', { text: '이전' });
	current[0].width = 500;

	const result = applyStoredWidgetContent(current, [{ columns: columns('memo', { text: '최신' }) }]);

	expect(result).toEqual([{ id: 'c1', width: 500, widgets: [{ id: 'w1', name: 'memo', data: { text: '최신' } }] }]);
});

test('내용 위젯이 아니면 바꾸지 않는다', () => {
	const result = applyStoredWidgetContent(columns('clock', { size: 'small' }), [{ columns: columns('clock', { size: 'large' }) }]);

	expect(result).toBeNull();
});

test('저장된 내용이 같거나 해당 위젯이 없으면 바꾸지 않는다', () => {
	const current = columns('checklist', { items: [] });

	expect(applyStoredWidgetContent(current, [{ columns: columns('checklist', { items: [] }) }])).toBeNull();
	expect(applyStoredWidgetContent(current, [{ columns: [] }])).toBeNull();
});
