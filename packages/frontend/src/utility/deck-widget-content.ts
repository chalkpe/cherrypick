/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { deepClone } from '@/utility/clone.js';
import { deepEqual } from '@/utility/deep-equal.js';
import { WIDGET_CONTENT_KEYS } from '@/utility/widget-content.js';

type Widget = { id: string; name: string; data: Record<string, any> };
type Column = { id: string; widgets?: Widget[] };

/**
 * 저장된 덱 프로필의 위젯 내용을 화면의 칼럼에 반영한다. 바뀐 것이 없으면 null.
 * 덱은 칼럼을 따로 들고 있어, 반영하지 않으면 다른 탭에서 저장한 내용을 다음 저장 때 덮어쓴다.
 */
export function applyStoredWidgetContent<C extends Column>(columns: C[], profiles: { columns: Column[] }[]): C[] | null {
	const stored = new Map<string, Widget>();
	for (const column of profiles.flatMap(profile => profile.columns)) {
		for (const widget of column.widgets ?? []) {
			stored.set(`${column.id}/${widget.id}`, widget);
		}
	}

	let changed = false;
	// 바뀌지 않은 칼럼은 같은 객체로 두어야 그 칼럼이 다시 불러오지 않는다.
	const result = columns.map(column => {
		let columnChanged = false;
		const widgets = column.widgets?.map(widget => {
			const latest = stored.get(`${column.id}/${widget.id}`);
			if (!Object.hasOwn(WIDGET_CONTENT_KEYS, widget.name) || latest == null || deepEqual(widget.data, latest.data)) return widget;
			columnChanged = true;
			return { ...widget, data: deepClone(latest.data) };
		});
		if (!columnChanged) return column;
		changed = true;
		return { ...column, widgets };
	});

	return changed ? result : null;
}
