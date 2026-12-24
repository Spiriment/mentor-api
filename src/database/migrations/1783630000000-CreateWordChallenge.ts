import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * "21 Days in the Word" with friends: progress on the server, invite codes, and partner pairs.
 * New tables only, no foreign keys (nothing existing is changed). Safe to run more than once.
 */
export class CreateWordChallenge1783630000000 implements MigrationInterface {
  name = 'CreateWordChallenge1783630000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('challenge_progress'))) {
      await queryRunner.query(`
        CREATE TABLE \`challenge_progress\` (
          \`id\` varchar(36) NOT NULL,
          \`userId\` varchar(36) NOT NULL,
          \`challengeId\` varchar(20) NOT NULL,
          \`days\` json NOT NULL,
          \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
          PRIMARY KEY (\`id\`),
          UNIQUE INDEX \`UQ_challenge_progress\` (\`userId\`, \`challengeId\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
    }
    if (!(await queryRunner.hasTable('challenge_codes'))) {
      await queryRunner.query(`
        CREATE TABLE \`challenge_codes\` (
          \`id\` varchar(36) NOT NULL,
          \`userId\` varchar(36) NOT NULL,
          \`challengeId\` varchar(20) NOT NULL,
          \`code\` varchar(12) NOT NULL,
          \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          PRIMARY KEY (\`id\`),
          UNIQUE INDEX \`UQ_challenge_codes_user\` (\`userId\`, \`challengeId\`),
          UNIQUE INDEX \`UQ_challenge_codes_code\` (\`code\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
    }
    if (!(await queryRunner.hasTable('challenge_partners'))) {
      await queryRunner.query(`
        CREATE TABLE \`challenge_partners\` (
          \`id\` varchar(36) NOT NULL,
          \`challengeId\` varchar(20) NOT NULL,
          \`userA\` varchar(36) NOT NULL,
          \`userB\` varchar(36) NOT NULL,
          \`aNudgedAt\` datetime NULL,
          \`bNudgedAt\` datetime NULL,
          \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          PRIMARY KEY (\`id\`),
          UNIQUE INDEX \`UQ_challenge_partners\` (\`challengeId\`, \`userA\`, \`userB\`),
          INDEX \`IDX_challenge_partners_b\` (\`challengeId\`, \`userB\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS `challenge_partners`');
    await queryRunner.query('DROP TABLE IF EXISTS `challenge_codes`');
    await queryRunner.query('DROP TABLE IF EXISTS `challenge_progress`');
  }
}
