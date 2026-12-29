/*
 * SPDX-FileCopyrightText: hazelnoot and other Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import querystring from 'node:querystring';
import multipart from '@fastify/multipart';
import { Inject, Injectable } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import { MAX_NOTE_TEXT_LENGTH } from '@/const.js';
import { createTemp } from '@/misc/create-temp.js';
import { bindThis } from '@/decorators.js';
import { ApiError } from '@/server/api/error.js';
import { MAX_KEYWORDS_PER_FILTER } from './MastodonFilterService.js';
import { MastodonClientService } from './MastodonClientService.js';
import type { Config } from '@/config.js';
import type { FastifyMultipartOptions } from '@fastify/multipart';
import type { FastifyInstance, FastifyRequest } from 'fastify';

declare module 'fastify' {
	interface FastifyContextConfig {
		/**
		 * Set on the routes that take files. The permissions the access token needs to send them.
		 * Files sent to any other route are discarded.
		 */
		mastodonUploadPermissions?: readonly string[];
	}
}

/**
 * Route options of a route that takes files. The token is checked before the first file is written to disk.
 */
export function uploadRouteOptions(...permissions: string[]): { config: { mastodonUploadPermissions: readonly string[] } } {
	return { config: { mastodonUploadPermissions: permissions } };
}

export type SavedRequestFile = NonNullable<FastifyRequest['savedRequestFiles']>[number];

/**
 * Reads a file saved by the multipart hook below, for uploading it through the Misskey API.
 * Its stream has already been written to the temporary file, so the data has to come from there.
 */
export async function readSavedRequestFile(file: SavedRequestFile): Promise<File> {
	const buffer = await fs.promises.readFile(file.filepath);
	return new File([new Uint8Array(buffer)], file.filename || file.fieldname, {
		type: file.mimetype,
	});
}

// Profile updates carry an avatar and a header, and media uploads a thumbnail along with the file
const MAX_FILES = 4;

// 필드 수의 상한은 가장 많은 필드를 보내는 정상 요청에 맞춘다.
// 필터 수정은 키워드 하나당 id, keyword, whole_word, _destroy 네 필드를 보내므로 키워드 상한의 네 배에
// title, filter_action, expires_in, context[] 등을 위한 여유를 더한다 (글 작성은 미디어 16 + 투표 선택지 10 + 십수 개, 프로필 수정은 필드 16쌍 + 십수 개).
const MAX_FIELDS = MAX_KEYWORDS_PER_FILTER * 4 + 64;

// 필드 하나의 크기(바이트) 상한은 가장 긴 값인 글 본문에 맞춘다.
// 글자 수는 코드 포인트로 세므로 한 글자가 UTF-8로 최대 4바이트이고, 유효한 글 본문은 최대 12,000바이트다.
// 18,000은 이 값에 여유를 둔 것이다.
const MAX_FIELD_SIZE = MAX_NOTE_TEXT_LENGTH * 6;

// 파트 헤더 하나의 크기(바이트) 상한. busboy는 multipart 필드 이름을 따로 자르지 않아 이름은 이 상한으로만 묶인다 (기본값 81,920).
// RFC 5987 형식 파일 이름을 넣어도 정상 파트의 헤더는 수 KB 안이므로 그보다 넉넉하게 잡는다.
// 넘친 헤더는 오류 없이 잘린다.
const MAX_PART_HEADER_SIZE = 8 * 1024;

const MULTIPART_LIMIT_ERROR_CODES = new Set(['FST_PARTS_LIMIT', 'FST_FIELDS_LIMIT', 'FST_FILES_LIMIT']);

function multipartTooLarge(message: string, code: string, id: string): ApiError {
	return new ApiError({ message, code, id, kind: 'client', httpStatusCode: 413 });
}

async function saveToTempFile(stream: NodeJS.ReadableStream & { truncated?: boolean }): Promise<string> {
	const [filepath, cleanup] = await createTemp();

	try {
		await pipeline(stream, fs.createWriteStream(filepath));
	} catch (e) {
		cleanup();
		throw e;
	}

	if (stream.truncated) {
		cleanup();
		throw new Error('Read failed: input stream truncated');
	}

	return filepath;
}

/**
 * Request parsing helpers shared by the Mastodon-compatible API routes
 */
@Injectable()
export class MastodonServerUtilityService {
	constructor(
		@Inject(DI.config)
		private readonly config: Config,

		private readonly clientService: MastodonClientService,
	) {}

	@bindThis
	public addMultipartFormDataContentType(fastify: FastifyInstance): void {
		// 파일 수는 busboy의 files 상한이 아니라 아래 훅에서 제한한다. busboy는 상한에 닿으면 그 파일을 읽다 멈추어 요청이 끝나지 않는다.
		// headerSize는 @fastify/multipart의 limits 타입에 없지만 busboy 설정으로 그대로 전달된다.
		const limits: NonNullable<FastifyMultipartOptions['limits']> & { headerSize: number } = {
			fileSize: this.config.maxFileSize,
			fields: MAX_FIELDS,
			fieldSize: MAX_FIELD_SIZE,
			parts: MAX_FIELDS + MAX_FILES,
			headerSize: MAX_PART_HEADER_SIZE,
		};
		fastify.register(multipart, { limits });

		// Default behavior saves files to memory - we don't want that!
		// Store to temporary file instead, and copy the body fields while we're at it.
		fastify.addHook<{ Body?: Record<string, string | string[] | undefined> }>('preValidation', async request => {
			if (request.isMultipart()) {
				// We can't use saveRequestFiles() because it erases all the data fields.
				// Instead, recreate it manually.
				// https://github.com/fastify/fastify-multipart/issues/549

				let tooManyFiles = false;
				let fileCount = 0;
				let authenticated = false;
				// Why the files are refused. The request is still read to its end, or the answer would never reach a client that is still sending
				let rejection: unknown = null;
				const uploadPermissions = request.routeOptions?.config?.mastodonUploadPermissions;
				let truncatedField = false;
				try {
					for await (const part of request.parts()) {
						if (part.type === 'field') {
							const k = part.fieldname;
							const v = part.value;
							// 값이 상한에서 잘렸다면 끝까지 읽은 뒤 거절한다. 이름의 길이는 파트 헤더 크기 상한이 묶는다
							if (part.valueTruncated) truncatedField = true;
							const body = request.body ??= {};

							// Value can be string, buffer, or undefined.
							// We only support the first one.
							if (typeof(v) !== 'string') continue;

							// This is just progressive conversion from undefined -> string -> string[]
							const existing = body[k];
							if (!existing) {
								body[k] = v;
							} else if (Array.isArray(existing)) {
								existing.push(v);
							} else {
								body[k] = [existing, v];
							}
						} else { // Otherwise it's a file
							if (fileCount >= MAX_FILES) {
								// Read the rest of the request, so that it can be answered once the parts are done
								part.file.resume();
								tooManyFiles = true;
								continue;
							}
							fileCount++;

							// Files are written to disk only for the routes that take them, and only for a token allowed to send them.
							// Other routes read the rest of the request without keeping the file.
							if (uploadPermissions == null) {
								part.file.resume();
								continue;
							}
							if (rejection == null && !authenticated) {
								try {
									// Fails with the error the route gives when the token is missing, wrong, suspended or lacks the permission
									for (const permission of uploadPermissions) {
										await this.clientService.requireAuth(request, permission);
									}
									authenticated = true;
								} catch (e) {
									rejection = e;
								}
							}
							if (rejection != null) {
								part.file.resume();
								continue;
							}

							const filepath = await saveToTempFile(part.file);

							const tmpUploads = (request.tmpUploads ??= []);
							tmpUploads.push(filepath);

							const requestSavedFiles = (request.savedRequestFiles ??= []);
							requestSavedFiles.push({
								...part,
								filepath,
							});
						}
					}
				} catch (e) {
					// 상한을 넘었거나 파일을 읽지 못했다. 이미 저장한 파일은 남기지 않는다
					await request.cleanRequestFiles();
					request.tmpUploads = null;
					request.savedRequestFiles = null;
					const code = typeof e === 'object' && e != null && 'code' in e ? e.code : null;
					if (typeof code === 'string' && MULTIPART_LIMIT_ERROR_CODES.has(code)) {
						throw multipartTooLarge('The request has too many fields or parts.', 'TOO_MANY_FIELDS', '5d1bbd7e-4b7c-4c0b-a0a1-2d1b6c2b3a10');
					}
					throw e;
				}

				if (rejection != null) {
					await request.cleanRequestFiles();
					request.tmpUploads = null;
					request.savedRequestFiles = null;
					throw rejection;
				}

				if (truncatedField) {
					await request.cleanRequestFiles();
					request.tmpUploads = null;
					request.savedRequestFiles = null;
					throw multipartTooLarge('A field of the request is too large.', 'FIELD_TOO_LARGE', 'a3c7f0a2-6a64-4a3e-9f4b-0f5f2f2a8b11');
				}

				if (tooManyFiles) {
					await request.cleanRequestFiles();
					request.tmpUploads = null;
					request.savedRequestFiles = null;
					throw new ApiError({
						message: `A request can carry at most ${MAX_FILES} files.`,
						code: 'TOO_MANY_FILES',
						id: '79856fc3-0032-47af-b64c-e979960fd1d9',
						kind: 'client',
						httpStatusCode: 413,
					});
				}
			}
		});
	}

	@bindThis
	public addFormUrlEncodedContentType(fastify: FastifyInstance) {
		// Parsed as a string so that Fastify applies its body size limit, which it does not do for parsers reading the stream themselves
		fastify.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_, body, done) => {
			try {
				done(null, querystring.parse(body as string));
			} catch (e) {
				done(e as Error);
			}
		});
	}

	@bindThis
	public addCORS(fastify: FastifyInstance) {
		// onRequest, so that the errors raised while the body is read (a refused upload) carry the headers as well
		fastify.addHook('onRequest', (_, reply, done) => {
			// Allow web-based clients to connect from other origins.
			reply.header('Access-Control-Allow-Origin', '*');

			// Mastodon uses all types of request methods.
			reply.header('Access-Control-Allow-Methods', '*');

			// Allow web-based clients to access Link header - required for mastodon pagination.
			// https://docs.joinmastodon.org/api/guidelines/#pagination
			reply.header('Access-Control-Expose-Headers', 'Link');

			// Cache to avoid extra pre-flight requests
			reply.header('Access-Control-Max-Age', 60 * 60 * 24); // 1 day in seconds

			done();
		});
	}

	@bindThis
	public addFlattenedQueryType(fastify: FastifyInstance) {
		// Remove trailing "[]" from query params
		fastify.addHook<{ Querystring?: Record<string, string | string[] | undefined> }>('preValidation', (request, _reply, done) => {
			if (!request.query || typeof(request.query) !== 'object') {
				return done();
			}

			for (const key of Object.keys(request.query)) {
				if (!key.endsWith('[]')) {
					continue;
				}
				if (request.query[key] == null) {
					continue;
				}

				const newKey = key.substring(0, key.length - 2);
				const newValue = request.query[key];
				const oldValue = request.query[newKey];

				// Move the value to the correct key
				if (oldValue != null) {
					if (Array.isArray(oldValue)) {
						// Works for both array and single values
						request.query[newKey] = oldValue.concat(newValue);
					} else if (Array.isArray(newValue)) {
						// Preserve order
						request.query[newKey] = [oldValue, ...newValue];
					} else {
						// Preserve order
						request.query[newKey] = [oldValue, newValue];
					}
				} else {
					request.query[newKey] = newValue;
				}

				// Remove the invalid key
				delete request.query[key];
			}

			return done();
		});
	}
}
