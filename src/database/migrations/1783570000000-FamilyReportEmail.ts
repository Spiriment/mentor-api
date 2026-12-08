import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * Monthly family reading report email (last day of the month, to the plan owner):
 * - family_plans.lastReportMonth: YYYY-MM last emailed, so each month goes out once
 * - family_plans.reportEmailOptOut: the owner turned the email off
 */
export class FamilyReportEmail1783570000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('family_plans', 'lastReportMonth'))) {
      await queryRunner.addColumn('family_plans', new TableColumn({ name: 'lastReportMonth', type: 'varchar', length: '7', isNullable: true }));
    }
    if (!(await queryRunner.hasColumn('family_plans', 'reportEmailOptOut'))) {
      await queryRunner.addColumn('family_plans', new TableColumn({ name: 'reportEmailOptOut', type: 'boolean', default: false, isNullable: false }));
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('family_plans', 'reportEmailOptOut')) await queryRunner.dropColumn('family_plans', 'reportEmailOptOut');
    if (await queryRunner.hasColumn('family_plans', 'lastReportMonth')) await queryRunner.dropColumn('family_plans', 'lastReportMonth');
  }
}
