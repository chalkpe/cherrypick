/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export type ChecklistItem = {
	id: string;
	text: string;
	done: boolean;
};

export function addItem(items: ChecklistItem[], text: string, id: string): ChecklistItem[] {
	const trimmed = text.trim();
	if (trimmed === '') return items;
	return [...items, { id, text: trimmed, done: false }];
}

export function setItemText(items: ChecklistItem[], id: string, text: string): ChecklistItem[] {
	const trimmed = text.trim();
	if (trimmed === '') return items;
	return items.map(item => item.id === id ? { ...item, text: trimmed } : item);
}

export function setItemDone(items: ChecklistItem[], id: string, done: boolean): ChecklistItem[] {
	return items.map(item => item.id === id ? { ...item, done } : item);
}

export function removeItem(items: ChecklistItem[], id: string): ChecklistItem[] {
	return items.filter(item => item.id !== id);
}
