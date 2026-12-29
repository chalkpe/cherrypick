/*
 * SPDX-FileCopyrightText: hazelnoot and other Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Misskey } from 'megalodon';
import { Inject, Injectable } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import type { Config } from '@/config.js';
import { MiLocalUser } from '@/models/User.js';
import { UserService } from '@/core/UserService.js';
import { AuthenticateService, AuthenticationError } from '@/server/api/AuthenticateService.js';
import { ApiError } from '@/server/api/error.js';
import type { FastifyRequest } from 'fastify';

/**
 * Same interval as the streaming API uses to record the activity of a connected user.
 */
const ACTIVITY_INTERVAL = 1000 * 60 * 5;

@Injectable()
export class MastodonClientService {
	/**
	 * When the activity of each user was last recorded.
	 */
	private readonly lastActivity = new Map<string, number>();

	constructor(
		@Inject(DI.config)
		private readonly config: Config,

		private readonly authenticateService: AuthenticateService,
		private readonly userService: UserService,
	) {}

	/**
	 * Mastodon clients do not connect to the Misskey streaming API, which is what keeps users from hibernating.
	 * Without this, the home timeline of a user who only uses Mastodon clients stops receiving notes after 50 days.
	 * Writes at most once per interval for each user, without making the request wait, and retries on the next request when the write fails.
	 */
	private recordActivity(me: MiLocalUser | null): void {
		if (me == null || me.isSuspended) return;

		const now = Date.now();
		const last = this.lastActivity.get(me.id);
		if (last != null && now - last < ACTIVITY_INTERVAL) return;

		// Forget users who have not been seen for an interval, so the map does not grow forever
		for (const [id, time] of this.lastActivity) {
			if (now - time >= ACTIVITY_INTERVAL) this.lastActivity.delete(id);
		}

		this.lastActivity.set(me.id, now);
		this.userService.updateLastActiveDate(me).catch(() => {
			if (this.lastActivity.get(me.id) === now) this.lastActivity.delete(me.id);
		});
	}

	/**
	 * Gets the authenticated user and API client for a request.
	 */
	public async getAuthClient(request: FastifyRequest, accessToken?: string | null): Promise<{ client: Misskey, me: MiLocalUser | null }> {
		accessToken = accessToken !== undefined ? accessToken : getAccessToken(request);

		const me = await this.getAuth(request, accessToken);
		const client = this.getClient(request, accessToken);

		return { client, me };
	}

	/**
	 * Gets the authenticated client user for a request.
	 */
	public async getAuth(request: FastifyRequest, accessToken?: string | null): Promise<MiLocalUser | null> {
		accessToken = accessToken !== undefined ? accessToken : getAccessToken(request);
		const [me] = await this.authenticateService.authenticate(accessToken);
		this.recordActivity(me);
		return me;
	}

	/**
	 * Gets the authenticated user of a request, for routes that read or write data directly instead of through the Misskey API.
	 * Fails with 401 when there is none, and with 403 when the access token lacks the permission the Misskey API would ask for.
	 */
	public async requireAuth(request: FastifyRequest, permission?: string): Promise<MiLocalUser> {
		const [me, token, flashToken] = await this.authenticateService.authenticate(getAccessToken(request));
		if (me == null) throw new AuthenticationError('Credential required.');
		if (me.isSuspended) {
			throw new ApiError({
				message: 'Your account has been suspended.',
				code: 'YOUR_ACCOUNT_SUSPENDED',
				kind: 'permission',
				id: 'a8c724b3-6e9c-4b46-b1a8-bc3ed6258370',
				httpStatusCode: 403,
			});
		}

		// Same error as the Misskey API gives until the deletion job removes the account
		if (me.isDeleted) {
			throw new ApiError({
				message: 'User is deleted.',
				code: 'USER_IS_DELETED',
				kind: 'permission',
				id: 'e5b3b9f0-2b8f-4b9f-9c1f-8c5c1b2e1b1a',
				httpStatusCode: 403,
			});
		}

		// Native user tokens carry no permission list and may do anything
		const permissions = token?.permission ?? flashToken?.permissions;
		if (permission != null && permissions != null && !permissions.includes(permission)) {
			throw new ApiError({
				message: 'Your app does not have the necessary permissions to use this endpoint.',
				code: 'PERMISSION_DENIED',
				id: '1370e5b7-d4eb-4566-bb1d-7748ee6a1838',
				kind: 'permission',
				httpStatusCode: 403,
			});
		}

		this.recordActivity(me);
		return me;
	}

	/**
	 * Creates an authenticated API client for a request.
	 */
	public getClient(request: FastifyRequest, accessToken?: string | null): Misskey {
		accessToken = accessToken !== undefined ? accessToken : getAccessToken(request);

		const userAgent = request.headers['user-agent'];
		return new Misskey(this.getPublicBaseUrl(), accessToken, userAgent, {
			// Call back into this process directly rather than through the public URL.
			// The public URL may be unreachable from the server itself, and the request's Host header is client-controlled.
			apiUrl: this.config.socket ? 'http://localhost' : `http://127.0.0.1:${this.config.port}`,
			socketPath: this.config.socket,
			headers: {
				// Loopback is a trusted proxy by default, so rate limits keep applying per client
				'X-Forwarded-For': request.ip,
			},
			// The request carries the user's access token, so it must not leave the host through an HTTP(S)_PROXY
			proxy: false,
		});
	}

	/**
	 * Base URL used to build URLs in API responses.
	 */
	public getPublicBaseUrl(): string {
		return this.config.url.replace(/\/$/, '');
	}

	/**
	 * Calls a Misskey API endpoint that megalodon does not wrap, on behalf of the requesting user.
	 */
	public async callApi<T>(request: FastifyRequest, endpoint: string, body: Record<string, unknown>): Promise<T> {
		const res = await this.getClient(request).callApi<T>(`/api/${endpoint}`, body);
		return res.data;
	}
}

/**
 * Gets the base URL (origin) of the incoming request
 */
export function getBaseUrl(request: FastifyRequest): string {
	return `${request.protocol}://${request.host}`;
}

/**
 * Extracts the access token from an "Authorization: Bearer" header.
 * The HTTP API never reads the access_token query parameter, so tokens do not leak into access logs or caches.
 * The streaming API has its own handling below, because browser WebSocket clients cannot set this header.
 * Returns null if no valid token was found.
 */
export function getAccessToken(request: FastifyRequest): string | null {
	const authorization = request.headers.authorization;
	if (authorization == null || !authorization.startsWith('Bearer ')) return null;
	return authorization.slice('Bearer '.length) || null;
}
