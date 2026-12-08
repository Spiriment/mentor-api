import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * Real time on the video call per session, read from Stream after the session closes, so
 * "completed" can be told apart from a one-minute call:
 * - sessions.callTogetherSeconds / callMentorSeconds / callMenteeSeconds
 * - sessions.callTimeCheckedAt: when it was read (null: not yet)
 */
export class SessionCallTime1783580000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    const add = async (column: TableColumn) => {
      if (!(await queryRunner.hasColumn('sessions', column.name))) await queryRunner.addColumn('sessions', column);
    };
    await add(new TableColumn({ name: 'callTogetherSeconds', type: 'int', isNullable: true }));
    await add(new TableColumn({ name: 'callMentorSeconds', type: 'int', isNullable: true }));
    await add(new TableColumn({ name: 'callMenteeSeconds', type: 'int', isNullable: true }));
    await add(new TableColumn({ name: 'callTimeCheckedAt', type: 'datetime', isNullable: true }));
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const name of ['callTimeCheckedAt', 'callMenteeSeconds', 'callMentorSeconds', 'callTogetherSeconds']) {
      if (await queryRunner.hasColumn('sessions', name)) await queryRunner.dropColumn('sessions', name);
    }
  }
}
