/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Config } from '@/config.js';

// バージョンと公開URLはビルド時点では確定していないため、配信側で組み立てる
export function getOpenApiMetadata(config: Pick<Config, 'version' | 'basedMisskeyVersion' | 'apiUrl'>) {
	return {
		openapi: '3.1.0',
		info: {
			version: `${config.version} (${config.basedMisskeyVersion})`,
			title: 'CherryPick API',
		},
		externalDocs: {
			description: 'Repository',
			url: 'https://github.com/chalkpe/cherrypick',
		},
		servers: [{
			url: config.apiUrl,
		}],
	};
}
