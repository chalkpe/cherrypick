/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/vue';
import { preferState } from '../setup.unit.js';
import MkButton from '@/components/MkButton.vue';

const { haptic } = vi.hoisted(() => ({ haptic: vi.fn() }));
vi.mock('@/utility/haptic.js', () => ({ haptic }));

beforeEach(() => {
	haptic.mockReset();
	// happy-dom에는 Element.animate가 없다. 물결 요소가 끝나서 사라지지 않도록 finished는 해결하지 않는다
	Element.prototype.animate = vi.fn(() => ({ finished: new Promise(() => {}) })) as unknown as typeof Element.prototype.animate;
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

test.each([true, false])('pressing a button vibrates once and ripples only with animations (animation: %s)', async (animation) => {
	preferState.animation = animation;
	const { getByRole, container } = render(MkButton, { slots: { default: 'Press' } });

	await fireEvent.mouseDown(getByRole('button'));

	expect(haptic).toHaveBeenCalledTimes(1);
	const ripples = container.querySelector('[data-children-class]')!;
	expect(ripples.children.length).toBe(animation ? 1 : 0);
});
