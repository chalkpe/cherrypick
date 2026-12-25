/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import type { AccessTokensRepository, AppsRepository, UsersRepository } from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import type { MiAccessToken } from '@/models/AccessToken.js';
import { MemoryKVCache } from '@/misc/cache.js';
import type { MiApp } from '@/models/App.js';
import { CacheService } from '@/core/CacheService.js';
import { isNativeUserToken } from '@/misc/token.js';
import { MASTODON_OAUTH_PREFIX } from '@/misc/mastodon-oauth.js';
import { bindThis } from '@/decorators.js';
import type { FlashToken } from '@/misc/flash-token.js';

export class AuthenticationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AuthenticationError';
	}
}

@Injectable()
export class AuthenticateService implements OnApplicationShutdown {
	private appCache: MemoryKVCache<MiApp>;

	constructor(
		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.accessTokensRepository)
		private accessTokensRepository: AccessTokensRepository,

		@Inject(DI.appsRepository)
		private appsRepository: AppsRepository,

		private cacheService: CacheService,
	) {
		this.appCache = new MemoryKVCache<MiApp>(1000 * 60 * 60 * 24 * 7); // 1w
	}

	@bindThis
	public async authenticate(token: string | null | undefined): Promise<[MiLocalUser | null, MiAccessToken | null, FlashToken | null]> {
		if (token == null) {
			return [null, null, null];
		}

		if (isNativeUserToken(token)) {
			const user = await this.cacheService.localUserByNativeTokenCache.fetch(token,
				() => this.usersRepository.findOneBy({ token }) as Promise<MiLocalUser | null>);

			if (user == null) {
				throw new AuthenticationError('user not found');
			}

			return [user, null, null];
		} else {
			const accessToken = await this.accessTokensRepository.findOne({
				where: [{
					hash: token.toLowerCase(), // app
				}, {
					token: token, // miauth
				}],
			});

			if (accessToken == null) {
				const flashToken = await this.cacheService.flashAccessTokensCache.get(token);
				if (flashToken !== null && typeof flashToken !== 'undefined') {
					// 以前はユーザーオブジェクトごと保存していたため、その形式の値も読めるようにする
					const stored = flashToken as Partial<FlashToken> & { user?: { id?: string } };
					const userId = stored.userId ?? stored.user?.id;
					if (typeof userId !== 'string') {
						throw new AuthenticationError('invalid signature');
					}

					// 保存時点のスナップショットではなく、現在のユーザーを読み直す
					const user = await this.cacheService.localUserByIdCache.fetch(userId,
						() => this.usersRepository.findOneBy({ id: userId }) as Promise<MiLocalUser>);

					if (user == null || user.isDeleted) {
						throw new AuthenticationError('user not found');
					}

					return [user, null, {
						userId,
						permissions: Array.isArray(stored.permissions) ? stored.permissions : [],
					}];
				} else {
					throw new AuthenticationError('invalid signature');
				}
			}

			this.accessTokensRepository.update(accessToken.id, {
				lastUsedAt: new Date(),
			});

			const user = await this.cacheService.localUserByIdCache.fetch(accessToken.userId,
				() => this.usersRepository.findOneBy({
					id: accessToken.userId,
				}) as Promise<MiLocalUser>);

			if (accessToken.appId) {
				const app = await this.appCache.fetch(accessToken.appId,
					() => this.appsRepository.findOneByOrFail({ id: accessToken.appId! }));

				return [user, {
					id: accessToken.id,
					permission: accessToken.session?.startsWith(MASTODON_OAUTH_PREFIX) ? accessToken.permission : app.permission,
				} as MiAccessToken, null];
			} else {
				return [user, accessToken, null];
			}
		}
	}

	/**
	 * authenticate で得た資格情報が、いまも有効かを確かめる。
	 * 通常の API リクエストの認証と同じくキャッシュを参照するため、失効の反映には同程度の遅延がありうる
	 * @param token authenticate に渡したトークン
	 */
	@bindThis
	public async isCredentialValid(token: string, userId: MiLocalUser['id'], accessToken: MiAccessToken | null): Promise<boolean> {
		let latest: MiLocalUser | null;
		if (accessToken == null) {
			// トークンの再発行も反映されるよう、authenticate と同じくトークンから引き直す
			latest = await this.cacheService.localUserByNativeTokenCache.fetch(token,
				() => this.usersRepository.findOneBy({ token }) as Promise<MiLocalUser | null>);
		} else {
			if (!await this.accessTokensRepository.existsBy({ id: accessToken.id })) return false;
			latest = await this.cacheService.localUserByIdCache.fetch(userId,
				() => this.usersRepository.findOneBy({ id: userId }) as Promise<MiLocalUser>);
		}
		return latest != null && latest.id === userId && !latest.isSuspended && !latest.isDeleted;
	}

	@bindThis
	public dispose(): void {
		this.appCache.dispose();
	}

	@bindThis
	public onApplicationShutdown(signal?: string | undefined): void {
		this.dispose();
	}
}
