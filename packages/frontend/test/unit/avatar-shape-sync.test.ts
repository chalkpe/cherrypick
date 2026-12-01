/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { getAvatarShapeSyncParams } from '@/utility/avatar-shape-sync.js';

const device = (setFederationAvatarShape: boolean, squareAvatars: boolean) => ({ setFederationAvatarShape, squareAvatars });
const server = (setFederationAvatarShape?: boolean, isSquareAvatars?: boolean) => ({ setFederationAvatarShape, isSquareAvatars });

describe('getAvatarShapeSyncParams', () => {
	test.each([true, false])('sends nothing when the server already matches (squareAvatars: %s)', square => {
		expect(getAvatarShapeSyncParams(server(true, square), device(true, square), true)).toBeNull();
		expect(getAvatarShapeSyncParams(server(false, square), device(true, square), false)).toBeNull();
	});

	test('sends nothing when the device setting is off', () => {
		expect(getAvatarShapeSyncParams(server(true, false), device(false, true), true)).toBeNull();
		expect(getAvatarShapeSyncParams(server(true, false), device(false, true), false)).toBeNull();
	});

	test.each([
		[server(false, true), true, true],
		[server(true, false), true, true],
		[server(undefined, undefined), true, true],
		[server(true, true), false, false],
		[server(undefined, true), false, false],
	])('sends the device values when the server is %o (policy: %s)', (current, canSet, expected) => {
		expect(getAvatarShapeSyncParams(current, device(true, true), canSet)).toEqual({ setFederationAvatarShape: expected, isSquareAvatars: true });
	});
});
