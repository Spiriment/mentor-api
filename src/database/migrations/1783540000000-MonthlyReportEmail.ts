import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * Monthly report email redesign:
 * - users.monthlyReportEmailOptOut: the member turned the email off (link or app setting)
 * - monthly_summaries.report: the report as built (email and app show the same numbers)
 * - monthly_summaries.emailedAt: when it was emailed, so each month goes out once
 */
export class MonthlyReportEmail1783540000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('users', 'monthlyReportEmailOptOut'))) {
      await queryRunner.addColumn(
        'users',
        new TableColumn({ name: 'monthlyReportEmailOptOut', type: 'boolean', default: false, isNullable: false }),
      );
    }
    if (await queryRunner.hasTable('monthly_summaries')) {
      if (!(await queryRunner.hasColumn('monthly_summaries', 'report'))) {
        await queryRunner.addColumn('monthly_summaries', new TableColumn({ name: 'report', type: 'json', isNullable: true }));
      }
      if (!(await queryRunner.hasColumn('monthly_summaries', 'emailedAt'))) {
        await queryRunner.addColumn('monthly_summaries', new TableColumn({ name: 'emailedAt', type: 'datetime', isNullable: true }));
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('monthly_summaries', 'emailedAt')) await queryRunner.dropColumn('monthly_summaries', 'emailedAt');
    if (await queryRunner.hasColumn('monthly_summaries', 'report')) await queryRunner.dropColumn('monthly_summaries', 'report');
    if (await queryRunner.hasColumn('users', 'monthlyReportEmailOptOut')) await queryRunner.dropColumn('users', 'monthlyReportEmailOptOut');
  }
}
