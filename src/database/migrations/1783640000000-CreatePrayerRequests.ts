import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Prayer requests between a mentor and their mentee.
 * One new table, no foreign keys (nothing existing is changed). Safe to run more than once.
 */
export class CreatePrayerRequests1783640000000 implements MigrationInterface {
  name = 'CreatePrayerRequests1783640000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('prayer_requests'))) {
      await queryRunner.query(`
        CREATE TABLE \`prayer_requests\` (
          \`id\` varchar(36) NOT NULL,
          \`authorId\` varchar(36) NOT NULL,
          \`partnerId\` varchar(36) NOT NULL,
          \`text\` varchar(500) NOT NULL,
          \`status\` varchar(12) NOT NULL DEFAULT 'open',
          \`prayingAt\` datetime NULL,
          \`answeredAt\` datetime NULL,
          \`answerNote\` varchar(500) NULL,
          \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
          PRIMARY KEY (\`id\`),
          INDEX \`IDX_prayer_requests_pair\` (\`authorId\`, \`partnerId\`),
          INDEX \`IDX_prayer_requests_partner\` (\`partnerId\`, \`authorId\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS `prayer_requests`');
  }
}
