/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test, vi } from 'vitest';
import { ApInboxService } from '@/core/activitypub/ApInboxService.js';
import type { IUpdate } from '@/core/activitypub/type.js';
import type { MiRemoteUser } from '@/models/User.js';

const actorUri = 'https://remote.example/users/alice';

test('activity actor staleness is delegated to ApPersonService and Update reuses the resolver', async () => {
	const person = { type: 'Person', id: actorUri };
	const resolver = { resolve: vi.fn().mockResolvedValue(person) };
	const updatePerson = vi.fn().mockResolvedValue(undefined);
	const refreshPersonIfStale = vi.fn();
	const service: ApInboxService = Object.assign(Object.create(ApInboxService.prototype), {
		apResolverService: { createResolver: () => resolver },
		apPersonService: { updatePerson, refreshPersonIfStale },
		logger: { error: vi.fn(), debug: vi.fn() },
	});
	const actor = { uri: actorUri, lastFetchedAt: null } as MiRemoteUser;

	await service.performActivity(actor, { type: 'Unknown' });
	expect(refreshPersonIfStale).toHaveBeenCalledExactlyOnceWith(actor);
	expect(updatePerson).not.toHaveBeenCalled();

	const update: IUpdate = { type: 'Update', actor: actorUri, object: person };
	await expect(service.performActivity(actor, update)).resolves.toBe('ok: Person updated');
	expect(updatePerson).toHaveBeenLastCalledWith(actorUri, resolver, person);
});
