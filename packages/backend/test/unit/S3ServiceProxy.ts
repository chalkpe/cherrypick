/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as http from 'node:http';
import * as https from 'node:https';
import { describe, test, expect, vi } from 'vitest';
import type { HttpRequestService } from '@/core/HttpRequestService.js';
import type { MiMeta } from '@/models/_.js';
import { createClient } from '@/misc/s3.js';

describe('createClient의 프록시 설정', () => {
	// 실제 에이전트를 돌려주는 대역으로 호출 인자(프록시 우회 여부)만 확인한다.
	function createService() {
		const getAgentByUrl = vi.fn((url: URL, _bypassProxy?: boolean, _isLocalAddressAllowed?: boolean) => url.protocol === 'http:' ? new http.Agent() : new https.Agent());
		const httpRequestService = { getAgentByUrl } as unknown as HttpRequestService;
		const service = { getS3Client: (meta: MiMeta, isRemote: boolean) => createClient(meta, httpRequestService, isRemote) };
		return { service, getAgentByUrl };
	}

	function createMeta(values: Partial<MiMeta>): MiMeta {
		return {
			useRemoteObjectStorage: false,
			objectStorageEndpoint: 'storage.example.com',
			objectStorageUseSSL: true,
			objectStorageUseProxy: false,
			objectStorageAccessKey: 'key',
			objectStorageSecretKey: 'secret',
			objectStorageRegion: 'us-east-1',
			objectStorageS3ForcePathStyle: true,
			remoteObjectStorageEndpoint: 'remote.example.com',
			remoteObjectStorageUseSSL: true,
			remoteObjectStorageUseProxy: false,
			remoteObjectStorageAccessKey: 'key',
			remoteObjectStorageSecretKey: 'secret',
			remoteObjectStorageRegion: 'us-east-1',
			remoteObjectStorageS3ForcePathStyle: true,
			...values,
		} as MiMeta;
	}

	const cases = [true, false].flatMap(ssl => [true, false].map(useProxy => ({ ssl, useProxy })));

	describe.each(cases)('로컬 저장소 (SSL: $ssl, 프록시 사용: $useProxy)', ({ ssl, useProxy }) => {
		test('프록시 사용 값대로 우회 여부를 정한다', () => {
			const { service, getAgentByUrl } = createService();
			service.getS3Client(createMeta({ objectStorageUseSSL: ssl, objectStorageUseProxy: useProxy }), false);

			expect(getAgentByUrl).toHaveBeenCalledTimes(1);
			expect(getAgentByUrl.mock.calls[0][1]).toBe(!useProxy);
		});

		test('원격 저장소를 켜 둬도 isRemote가 false면 로컬 값을 쓴다', () => {
			const { service, getAgentByUrl } = createService();
			service.getS3Client(createMeta({
				useRemoteObjectStorage: true,
				objectStorageUseSSL: ssl,
				objectStorageUseProxy: useProxy,
				remoteObjectStorageUseProxy: !useProxy,
			}), false);

			expect(getAgentByUrl.mock.calls[0][1]).toBe(!useProxy);
		});
	});

	describe.each(cases)('원격 저장소 (SSL: $ssl, 프록시 사용: $useProxy)', ({ ssl, useProxy }) => {
		test('원격용 프록시 사용 값대로 우회 여부를 정한다', () => {
			const { service, getAgentByUrl } = createService();
			service.getS3Client(createMeta({
				useRemoteObjectStorage: true,
				remoteObjectStorageUseSSL: ssl,
				remoteObjectStorageUseProxy: useProxy,
				objectStorageUseProxy: !useProxy,
			}), true);

			expect(getAgentByUrl.mock.calls[0][1]).toBe(!useProxy);
		});
	});

	test('원격 저장소를 쓰지 않으면 isRemote여도 로컬 값을 쓴다', () => {
		const { service, getAgentByUrl } = createService();
		service.getS3Client(createMeta({
			useRemoteObjectStorage: false,
			objectStorageUseProxy: true,
			remoteObjectStorageUseProxy: false,
		}), true);

		expect(getAgentByUrl.mock.calls[0][1]).toBe(false);
	});
});
