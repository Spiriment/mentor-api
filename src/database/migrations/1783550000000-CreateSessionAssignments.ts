import { MigrationInterface, QueryRunner } from 'typeorm';

/** varchar(36) with the same character set and collation as the given id column */
async function idColumnType(queryRunner: QueryRunner, table: string): Promise<string> {
  const rows = await queryRunner.query(
    `SELECT CHARACTER_SET_NAME AS cs, COLLATION_NAME AS co
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'id'`,
    [table],
  );
  const cs = rows?.[0]?.cs;
  const co = rows?.[0]?.co;
  const safe = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_]+$/.test(v);
  return safe(cs) && safe(co) ? `varchar(36) CHARACTER SET ${cs} COLLATE ${co}` : 'varchar(36)';
}

/**
 * Assignments mentees can check off. The mentor's list stays on sessions.assignments (older
 * app versions read and write it); these rows follow it and are filled in as sessions with
 * assignments are opened or edited, so there's nothing to copy over here.
 */
export class CreateSessionAssignments1783550000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('session_assignments')) return;
    // Joined with sessions.id and users.id: use exactly their collation (see CreateUserBlocks)
    const sessionId = await idColumnType(queryRunner, 'sessions');
    const userId = await idColumnType(queryRunner, 'users');
    await queryRunner.query(`
      CREATE TABLE \`session_assignments\` (
        \`id\` varchar(36) NOT NULL,
        \`sessionId\` ${sessionId} NOT NULL,
        \`menteeId\` ${userId} NOT NULL,
        \`mentorId\` ${userId} NOT NULL,
        \`position\` int NOT NULL DEFAULT 0,
        \`text\` text NOT NULL,
        \`completedAt\` datetime NULL,
        \`reflection\` text NULL,
        \`mentorNotifiedAt\` datetime NULL,
        \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
        PRIMARY KEY (\`id\`),
        INDEX \`IDX_session_assignments_session\` (\`sessionId\`),
        INDEX \`IDX_session_assignments_mentee\` (\`menteeId\`, \`completedAt\`),
        INDEX \`IDX_session_assignments_mentor\` (\`mentorId\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS `session_assignments`');
  }
}
