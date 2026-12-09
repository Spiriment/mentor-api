import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * Broadcast sender + layout per campaign:
 * - email_campaigns.fromEmail: which spiriment.com mailbox sends it (null: SMTP_FROM, i.e. noreply@)
 * - email_campaigns.layout: 'branded' (logo/footer template) or 'plain' (simple letter, lands in Gmail Primary more often)
 */
export class BroadcastSenderLayout1783590000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('email_campaigns', 'fromEmail'))) {
      await queryRunner.addColumn(
        'email_campaigns',
        new TableColumn({ name: 'fromEmail', type: 'varchar', length: '255', isNullable: true })
      );
    }
    if (!(await queryRunner.hasColumn('email_campaigns', 'layout'))) {
      await queryRunner.addColumn(
        'email_campaigns',
        new TableColumn({ name: 'layout', type: 'varchar', length: '16', isNullable: false, default: "'branded'" })
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const name of ['layout', 'fromEmail']) {
      if (await queryRunner.hasColumn('email_campaigns', name)) await queryRunner.dropColumn('email_campaigns', name);
    }
  }
}
