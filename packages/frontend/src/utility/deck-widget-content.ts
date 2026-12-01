/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { deepEqual } from '@/utility/deep-equal.js';

// 사용자가 쓴 내용을 위젯 데이터에 담는 위젯
const CONTENT_WIDGETS = ['memo', 'raffle', 'checklist'];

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
	const result = columns.map(column => column.widgets == null ? column : {
		...column,
		widgets: column.widgets.map(widget => {
			const latest = stored.get(`${column.id}/${widget.id}`);
			if (!CONTENT_WIDGETS.includes(widget.name) || latest == null || deepEqual(widget.data, latest.data)) return widget;
			changed = true;
			return { ...widget, data: latest.data };
		}),
	});

	return changed ? result : null;
}
