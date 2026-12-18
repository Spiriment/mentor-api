import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * email_campaigns was created without a charset, so on production it took the database default
 * (not utf8mb4): every emoji and symbol (🎄, ★) in a broadcast's subject or content was saved as "?".
 * Switch the text columns to utf8mb4, like push_broadcasts. Re-running it is harmless.
 */
export class EmailCampaignsUtf8mb41783600000000 implements MigrationInterface {
  name = 'EmailCampaignsUtf8mb41783600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE \`email_campaigns\`
        MODIFY \`name\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        MODIFY \`subject\` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        MODIFY \`htmlContent\` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
        MODIFY \`templateName\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL
    `);
  }

  public async down(): Promise<void> {
    // No down: going back would turn emojis into "?" again.
  }
}
