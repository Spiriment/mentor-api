import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Mentorships can now be ended by the mentor or the mentee, which frees a place under the
 * mentor's mentee limit. Adds 'ended' to mentorship_requests.status, plus endedAt and endedBy.
 *
 * Only `status` (not a key column) is modified, keeping its current character set and collation;
 * the two new columns are plain additions. Safe to re-run: each step checks first.
 */
export class MentorshipEnded1783620000000 implements MigrationInterface {
  name = 'MentorshipEnded1783620000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const [status] = await queryRunner.query(
      `SELECT COLUMN_TYPE AS type, CHARACTER_SET_NAME AS charset, COLLATION_NAME AS collation
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mentorship_requests' AND COLUMN_NAME = 'status'`,
    );
    if (!status) throw new Error('mentorship_requests.status not found');
    if (!/'ended'/.test(status.type)) {
      const charset = status.charset ? ` CHARACTER SET ${status.charset}` : '';
      const collation = status.collation ? ` COLLATE ${status.collation}` : '';
      await queryRunner.query(
        `ALTER TABLE \`mentorship_requests\`
           MODIFY \`status\` enum('pending','accepted','declined','cancelled','ended')${charset}${collation} NOT NULL DEFAULT 'pending'`,
      );
    }

    const existing: { name: string }[] = await queryRunner.query(
      `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mentorship_requests' AND COLUMN_NAME IN ('endedAt', 'endedBy')`,
    );
    const has = new Set(existing.map((c) => c.name));
    if (!has.has('endedAt')) {
      await queryRunner.query('ALTER TABLE `mentorship_requests` ADD `endedAt` datetime NULL');
    }
    if (!has.has('endedBy')) {
      await queryRunner.query('ALTER TABLE `mentorship_requests` ADD `endedBy` varchar(36) NULL');
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Ended mentorships go back to 'cancelled' (no longer active), so the old enum can be restored
    await queryRunner.query("UPDATE `mentorship_requests` SET `status` = 'cancelled' WHERE `status` = 'ended'");
    await queryRunner.query(
      "ALTER TABLE `mentorship_requests` MODIFY `status` enum('pending','accepted','declined','cancelled') NOT NULL DEFAULT 'pending'",
    );
    await queryRunner.query('ALTER TABLE `mentorship_requests` DROP COLUMN `endedBy`');
    await queryRunner.query('ALTER TABLE `mentorship_requests` DROP COLUMN `endedAt`');
  }
}
