import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Pushes sent from the admin, and who opened them (tapped the push or the in-app copy),
 * so the admin can see open rates per send.
 */
export class CreatePushBroadcasts1783560000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('push_broadcasts'))) {
      await queryRunner.query(`
        CREATE TABLE \`push_broadcasts\` (
          \`id\` varchar(36) NOT NULL,
          \`title\` varchar(255) NOT NULL,
          \`body\` text NOT NULL,
          \`audience\` varchar(20) NOT NULL,
          \`destination\` varchar(20) NOT NULL,
          \`preferenceCategory\` varchar(50) NULL,
          \`sentBy\` varchar(36) NULL,
          \`recipientsCount\` int NOT NULL DEFAULT 0,
          \`mentors\` int NOT NULL DEFAULT 0,
          \`mentees\` int NOT NULL DEFAULT 0,
          \`devices\` int NOT NULL DEFAULT 0,
          \`delivered\` int NOT NULL DEFAULT 0,
          \`savedInApp\` int NOT NULL DEFAULT 0,
          \`completedAt\` datetime NULL,
          \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
          PRIMARY KEY (\`id\`),
          INDEX \`IDX_push_broadcasts_created\` (\`createdAt\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
    }
    if (!(await queryRunner.hasTable('push_broadcast_opens'))) {
      await queryRunner.query(`
        CREATE TABLE \`push_broadcast_opens\` (
          \`id\` varchar(36) NOT NULL,
          \`broadcastId\` varchar(36) NOT NULL,
          \`userId\` varchar(36) NOT NULL,
          \`source\` varchar(10) NOT NULL,
          \`openedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          PRIMARY KEY (\`id\`),
          UNIQUE INDEX \`UQ_push_broadcast_opens\` (\`broadcastId\`, \`userId\`, \`source\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS `push_broadcast_opens`');
    await queryRunner.query('DROP TABLE IF EXISTS `push_broadcasts`');
  }
}
