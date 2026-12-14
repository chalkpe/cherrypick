/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type * as Misskey from 'cherrypick-js';
import { prefer } from '@/preferences.js';

export function isVisibleReactionUser(user: Misskey.entities.UserLite): boolean {
	return !(prefer.r.hideMutedUsersFromReactions.value && 'isMuted' in user && user.isMuted === true);
}

/** 좋아요 전용 툴팁을 열지 여부. 뮤트한 사용자를 숨길 때는 보일 사용자나 +N이 있어야 연다. */
export function hasReactionUsersToShow(users: Misskey.entities.UserLite[], count: number): boolean {
	if (!prefer.r.hideMutedUsersFromReactions.value) return users.length > 0;
	return users.some(isVisibleReactionUser) || count > 10;
}
