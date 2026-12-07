/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class SwSubscriptionMutedNotificationTypes1796645848354 {
    name = 'SwSubscriptionMutedNotificationTypes1796645848354';

    /**
     * @param {QueryRunner} queryRunner
     */
    async up(queryRunner) {
        await queryRunner.query('ALTER TABLE "sw_subscription" ADD "mutedNotificationTypes" character varying(64) array');
    }

    /**
     * @param {QueryRunner} queryRunner
     */
    async down(queryRunner) {
        await queryRunner.query('ALTER TABLE "sw_subscription" DROP COLUMN "mutedNotificationTypes"');
    }
};
