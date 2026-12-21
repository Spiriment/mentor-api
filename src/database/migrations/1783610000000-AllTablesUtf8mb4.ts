import { MigrationInterface, QueryRunner } from 'typeorm';
import { DEFAULT_NAME_FALLBACK, personalize } from '@/common/pushBroadcast';

/**
 * Emojis showed as "?" (e.g. "Tester, ? Day 7 is open" in the in-app Notifications list).
 *
 * The older tables were created without a charset, so on production they took the database
 * default, which isn't utf8mb4: MySQL saves any emoji (🎄, 🙏, 🔥) in them as "?". That hit
 * app_notifications, and it would hit chat messages, reviews, bios and anything else people type.
 * email_campaigns was fixed on its own (1783600000000); this converts every remaining text column.
 *
 * Foreign key columns (users.id, sessions.mentorId, ...) are left as they are: production refuses
 * to change them, even with FOREIGN_KEY_CHECKS = 0. They only hold ids, which never have emojis.
 *
 * Collation: tables created later with "DEFAULT CHARSET=utf8mb4" took the server's default
 * utf8mb4 collation. CHARACTER SET utf8mb4 with no COLLATE gives the same one, so
 * old and new tables still compare cleanly in joins (users ↔ push_broadcast_opens etc.). Naming
 * a different collation here would break those joins with "Illegal mix of collations".
 *
 * Then the in-app copies of admin pushes that already lost their emoji are rebuilt from the
 * push itself (push_broadcasts kept them), only where the result matches what was saved.
 *
 * Safe to run more than once: columns already on utf8mb4 are skipped.
 */
export class AllTablesUtf8mb41783610000000 implements MigrationInterface {
  name = 'AllTablesUtf8mb41783610000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const columns: TextColumn[] = await queryRunner.query(`
      SELECT c.TABLE_NAME AS tableName, c.COLUMN_NAME AS columnName,
             c.CHARACTER_SET_NAME AS charset, c.COLLATION_NAME AS collation
        FROM information_schema.COLUMNS c
        JOIN information_schema.TABLES t
          ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
       WHERE c.TABLE_SCHEMA = DATABASE()
         AND t.TABLE_TYPE = 'BASE TABLE'
         AND c.CHARACTER_SET_NAME IS NOT NULL
         AND c.CHARACTER_SET_NAME <> 'utf8mb4'
         AND c.TABLE_NAME <> 'migrations'
       ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION
    `);
    const keys: Array<{ t: string; c: string; rt: string; rc: string }> = await queryRunner.query(`
      SELECT TABLE_NAME AS t, COLUMN_NAME AS c, REFERENCED_TABLE_NAME AS rt, REFERENCED_COLUMN_NAME AS rc
        FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
    `);
    const linked = new Set(keys.flatMap((k) => [`${k.t}.${k.c}`, `${k.rt}.${k.rc}`]));

    const byTable = new Map<string, TextColumn[]>();
    for (const col of columns) {
      if (linked.has(`${col.tableName}.${col.columnName}`)) continue;
      byTable.set(col.tableName, [...(byTable.get(col.tableName) ?? []), col]);
    }

    const failed: string[] = [];
    for (const [table, cols] of byTable) {
      try {
        const [created] = await queryRunner.query(`SHOW CREATE TABLE \`${table}\``);
        const changes = cols.map((col) => `MODIFY ${utf8mb4Definition(created['Create Table'], col)}`);
        await queryRunner.query(`ALTER TABLE \`${table}\` ${changes.join(', ')}`);
      } catch (error) {
        failed.push(`${table}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // New tables made without a charset should get utf8mb4 too (needs rights on the database)
    try {
      await queryRunner.query('ALTER DATABASE CHARACTER SET utf8mb4');
    } catch {
      // No ALTER DATABASE rights on this host
    }

    if (failed.length > 0) {
      // The rest are converted; running the migration again retries only these
      throw new Error(`Couldn't convert ${failed.length} table(s) to utf8mb4:\n${failed.join('\n')}`);
    }

    await this.restoreBroadcastEmojis(queryRunner);
  }

  /** In-app copies of admin pushes: put back the emoji that was saved as "?" */
  private async restoreBroadcastEmojis(queryRunner: QueryRunner) {
    const rows: Array<{
      id: string;
      title: string;
      message: string;
      firstName: string | null;
      pushTitle: string;
      pushBody: string;
    }> = await queryRunner.query(`
      SELECT n.id, n.title, n.message, u.firstName, b.title AS pushTitle, b.body AS pushBody
        FROM app_notifications n
        JOIN push_broadcasts b ON b.id = JSON_UNQUOTE(JSON_EXTRACT(n.data, '$.broadcastId'))
        LEFT JOIN users u ON u.id = n.userId
       WHERE n.title LIKE '%?%' OR n.message LIKE '%?%'
    `);

    for (const r of rows) {
      const title = restored(r.title, personalize(r.pushTitle, r.firstName, DEFAULT_NAME_FALLBACK).slice(0, 255));
      const message = restored(r.message, personalize(r.pushBody, r.firstName, DEFAULT_NAME_FALLBACK));
      if (title !== r.title || message !== r.message) {
        await queryRunner.query('UPDATE app_notifications SET title = ?, message = ? WHERE id = ?', [
          title,
          message,
          r.id,
        ]);
      }
    }
  }

  public async down(): Promise<void> {
    // No down: going back would turn emojis into "?" again.
  }
}

/**
 * The rebuilt text, if it is what was saved apart from the characters the old charset turned
 * into "?" (anything beyond 3-byte utf8, or beyond latin1). Otherwise the saved text, untouched:
 * a name fallback chosen at send time can't be known now, and guessing could change wording.
 */
function restored(saved: string, rebuilt: string): string {
  if (!saved || saved === rebuilt) return saved;
  const mask = (limit: number) => Array.from(rebuilt, (ch) => ((ch.codePointAt(0) ?? 0) > limit ? '?' : ch)).join('');
  return mask(0xffff) === saved || mask(0xff) === saved ? rebuilt : saved;
}

type TextColumn = { tableName: string; columnName: string; charset: string; collation: string };

/**
 * The column's own definition from SHOW CREATE TABLE (type, NOT NULL, default, comment), with only
 * the charset swapped: MODIFY drops anything that isn't repeated.
 */
function utf8mb4Definition(createTable: string, col: TextColumn): string {
  const prefix = `\`${col.columnName}\` `;
  const line = createTable
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith(prefix));
  const parts = line
    ?.slice(prefix.length)
    .replace(/,$/, '')
    .match(/^((?:var)?char\(\d+\)|(?:tiny|medium|long)?text|(?:enum|set)\((?:'(?:[^']|'')*',?)+\))(?: CHARACTER SET \w+)?(?: COLLATE \w+)?(.*)$/i);
  if (!parts) throw new Error(`can't read the definition of ${col.columnName}`);

  let type = parts[1];
  // utf8 text is the same size in utf8mb4; other charsets (latin1) can grow, so give them room
  if (!/^utf8/i.test(col.charset)) {
    if (/^tinytext$/i.test(type)) type = 'text';
    else if (/^text$/i.test(type)) type = 'mediumtext';
  }
  const collate = /_bin$/i.test(col.collation) ? ' COLLATE utf8mb4_bin' : '';
  return `${prefix}${type} CHARACTER SET utf8mb4${collate}${parts[2]}`;
}
