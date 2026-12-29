/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dump, load } from 'js-yaml';

const config = load(await readFile(new URL('../.github/cherrypick/test.yml', import.meta.url), 'utf8'));
config.url = 'http://localhost:61812';
// CI ではサービスコンテナに割り当てられたポートを configure-test.mjs が環境変数で渡す
if (process.env.MK_TEST_POSTGRES_PORT) config.db.port = Number(process.env.MK_TEST_POSTGRES_PORT);
if (process.env.MK_TEST_REDIS_PORT) config.redis.port = Number(process.env.MK_TEST_REDIS_PORT);
await writeFile(new URL('../.config/frontend-e2e.yml', import.meta.url), dump(config));
