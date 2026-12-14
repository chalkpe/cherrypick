/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import Fastify from 'fastify';
import { ClientServerService } from '@/server/web/ClientServerService.js';
import { HtmlTemplateService } from '@/server/web/HtmlTemplateService.js';
import type { Config } from '@/config.js';
import type { MiMeta } from '@/models/_.js';
import type { ClientLoggerService } from '@/server/web/ClientLoggerService.js';
import type { MetaEntityService } from '@/core/entities/MetaEntityService.js';

describe('HtmlTemplateService custom.css', () => {
	const body = 'body { color: red; }\n';
	let rootDir: string;
	let customCssPath: string;

	beforeEach(async () => {
		rootDir = await mkdtemp(join(tmpdir(), 'custom-css-'));
		await mkdir(resolve(rootDir, '.config'));
		customCssPath = resolve(rootDir, '.config/custom.css');
	});

	afterEach(async () => {
		await rm(rootDir, { recursive: true, force: true });
	});

	function createServices() {
		const clientLoggerService = mockDeep<ClientLoggerService>();
		const htmlTemplateService = new HtmlTemplateService(
			{ rootDir } as Config,
			{} as MiMeta,
			mockDeep<MetaEntityService>(),
			clientLoggerService,
		);
		return { htmlTemplateService, clientLoggerService };
	}

	async function requestCustomCss(htmlTemplateService: HtmlTemplateService) {
		const service = new ClientServerService(
			{ url: 'https://example.test', rootDir: process.cwd() } as Config,
			{} as MiMeta,
			mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
			mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
			mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
			mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
			htmlTemplateService,
			mockDeep<ClientLoggerService>(),
		);
		const server = Fastify();
		try {
			server.register(service.createServer);
			return await server.inject({ method: 'GET', url: '/custom.css' });
		} finally {
			await server.close();
		}
	}

	it('loads and serves the stylesheet', async () => {
		await writeFile(customCssPath, body);
		const { htmlTemplateService, clientLoggerService } = createServices();

		expect(htmlTemplateService.customCss).toEqual({
			body,
			hash: createHash('sha256').update(body).digest('hex').slice(0, 12),
		});
		expect(clientLoggerService.logger.warn).not.toHaveBeenCalled();

		const response = await requestCustomCss(htmlTemplateService);
		expect(response.statusCode).toBe(200);
		expect(response.headers['content-type']).toBe('text/css; charset=utf-8');
		expect(response.body).toBe(body);
	});

	it('ignores a missing file without warning', async () => {
		const { htmlTemplateService, clientLoggerService } = createServices();

		expect(htmlTemplateService.customCss).toBeNull();
		expect(clientLoggerService.logger.warn).not.toHaveBeenCalled();
		expect((await requestCustomCss(htmlTemplateService)).statusCode).toBe(404);
	});

	it('warns and continues when the path is a directory', async () => {
		await mkdir(customCssPath);
		const { htmlTemplateService, clientLoggerService } = createServices();

		expect(htmlTemplateService.customCss).toBeNull();
		expect(clientLoggerService.logger.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(customCssPath));
		expect((await requestCustomCss(htmlTemplateService)).statusCode).toBe(404);
	});

	// root は権限に関係なく読めるため対象外
	it.skipIf(process.getuid?.() === 0)('warns and continues when the file is not readable', async () => {
		await writeFile(customCssPath, body);
		await chmod(customCssPath, 0o000);
		const { htmlTemplateService, clientLoggerService } = createServices();

		expect(htmlTemplateService.customCss).toBeNull();
		expect(clientLoggerService.logger.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('EACCES'));
		expect((await requestCustomCss(htmlTemplateService)).statusCode).toBe(404);
	});
});
