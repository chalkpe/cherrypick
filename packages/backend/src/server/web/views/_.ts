/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Config } from '@/config.js';

export const comment = `<!--
   _____ _                          _____ _      _
  / ____| |                        |  __ (_)    | |
 | |    | |__   ___ _ __ _ __ _   _| |__) |  ___| | __
 | |    | '_ \\ / _ \\ '__| '__| | | |  ___/ |/ __| |/ /
 | |____| | | |  __/ |  | |  | |_| | |   | | (__|   <
  \\_____|_| |_|\\___|_|  |_|   \\__, |_|   |_|\\___|_|\\_\\
                               __/ |
                              |___/

 Thank you for using CherryPick!
 If you are reading this message... how about joining the development?
 https://github.com/chalkpe/cherrypick

-->`;

export const defaultDescription = '✨🌎✨ A interplanetary communication platform ✨🚀✨';

export type MinimumCommonData = {
	version: string;
	basedMisskeyVersion: string;
	config: Config;
};

export type ViteFiles = {
	entryJs: string | null;
	css: string[];
	modulePreloads: string[];
};

export type CommonData = MinimumCommonData & {
	langs: string[];
	instanceName: string;
	icon: string | null;
	appleTouchIcon: string | null;
	themeColor: string | null;
	serverErrorImageUrl: string;
	infoImageUrl: string;
	notFoundImageUrl: string;
	youBlockedImageUrl: string;
	instanceUrl: string;
	now: number;
	federationEnabled: boolean;
	frontendViteFiles: ViteFiles | null;
	frontendBootloaderJs: string | null;
	frontendBootloaderCss: string | null;
	frontendEmbedViteFiles: ViteFiles | null;
	frontendEmbedBootloaderJs: string | null;
	frontendEmbedBootloaderCss: string | null;
	/** Content hash of .config/custom.css, null when the server has none */
	customCssHash?: string | null;
	metaJson?: string;
	clientCtxJson?: string;
	customSplashText: string[] | null;
};

export type CommonPropsMinimum<T = Record<string, any>> = MinimumCommonData & T;

export type CommonProps<T = Record<string, any>> = CommonData & T;
