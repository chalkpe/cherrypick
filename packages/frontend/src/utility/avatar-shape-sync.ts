/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type * as Misskey from 'cherrypick-js';

/**
 * 이 기기의 프로필 아이콘 모양 설정을 서버에 맞추려면 `i/update`로 보내야 하는 값을 돌려준다.
 * 보낼 필요가 없으면 null. `i/update`는 사용 한도를 쓰고 원격 팔로워에게 프로필 Update를 보내므로 값이 다를 때만 보낸다
 */
export function getAvatarShapeSyncParams(
	server: Pick<Misskey.entities.MeDetailed, 'setFederationAvatarShape' | 'isSquareAvatars'>,
	device: { setFederationAvatarShape: boolean; squareAvatars: boolean },
	canSetFederationAvatarShape: boolean,
): { setFederationAvatarShape: boolean; isSquareAvatars: boolean } | null {
	if (!device.setFederationAvatarShape) return null;

	const params = {
		setFederationAvatarShape: canSetFederationAvatarShape,
		isSquareAvatars: device.squareAvatars,
	};

	if (server.setFederationAvatarShape === params.setFederationAvatarShape && server.isSquareAvatars === params.isSquareAvatars) return null;

	return params;
}
