/**
 * One-off: clear what self-deleted accounts left behind before account deletion covered it.
 *
 * Deleting an account scrubbed the users row, but older deletions kept a mentor's photo,
 * intro video, story, church and signature (and the profile could stay approved), every
 * mentee's photo, church and signature, and the phones in user_push_tokens.
 *
 *   npm run cleanup:deleted-accounts          → dry run: lists what would be cleared
 *   npm run cleanup:deleted-accounts:apply    → clears it
 *
 * Only accounts people deleted themselves (email deleted_<id>@deleted.local) are touched.
 * Accounts an admin marked "deleted" can be restored, so they keep their profile.
 * Prints user ids and field names only, never the data. Safe to run more than once.
 */
import 'reflect-metadata';
import { AppDataSource } from '@/config/data-source';
import { scrubDeletedAccountData } from '@/services/accountScrub';

const APPLY = process.argv.includes('--apply');

const set = (col: string) => `(${col} IS NOT NULL AND ${col} <> '')`;

type Row = { id: string; role: string; leftovers: string };

async function main() {
  await AppDataSource.initialize();
  console.log(`${APPLY ? 'APPLYING' : 'DRY RUN (nothing will be changed)'}: data left by self-deleted accounts\n`);

  const rows: Row[] = await AppDataSource.query(
    `SELECT u.id, u.role, CONCAT_WS(', ',
        IF(mp.isApproved = 1, 'mentor: still approved', NULL),
        IF(${set('mp.profileImage')}, 'mentor: photo', NULL),
        IF(${set('mp.videoIntroduction')}, 'mentor: intro video', NULL),
        IF(${set('mp.christianJourney')} OR ${set('mp.maturityDefinition')}, 'mentor: story', NULL),
        IF(${set('mp.churchAffiliation')} OR ${set('mp.leadershipRoles')}, 'mentor: church', NULL),
        IF(${set('mp.eSignature')}, 'mentor: signature', NULL),
        IF(${set('me.profileImage')}, 'mentee: photo', NULL),
        IF(${set('me.churchName')}, 'mentee: church', NULL),
        IF(${set('me.eSignature')}, 'mentee: signature', NULL),
        IF(pt.n > 0, CONCAT(pt.n, ' phone(s)'), NULL)
      ) AS leftovers
     FROM users u
     LEFT JOIN mentor_profiles mp ON mp.userId = u.id
     LEFT JOIN mentee_profiles me ON me.userId = u.id
     LEFT JOIN (SELECT userId, COUNT(*) AS n FROM user_push_tokens GROUP BY userId) pt ON pt.userId = u.id
     WHERE u.accountStatus = 'deleted' AND u.email = CONCAT('deleted_', u.id, '@deleted.local')
     ORDER BY u.updatedAt`,
  );

  const affected = rows.filter((r) => r.leftovers);
  for (const r of affected) {
    console.log(`${r.id}  ${r.role}  ${r.leftovers}`);
    if (APPLY) await scrubDeletedAccountData(r.id);
  }

  console.log(
    `\n${rows.length} self-deleted account(s), ${affected.length} with data left` +
      (APPLY ? `, ${affected.length} cleared.` : '.'),
  );
  if (!APPLY && affected.length > 0) console.log('Run `npm run cleanup:deleted-accounts:apply` to clear it.');
}

main()
  .catch((err) => {
    console.error('Deleted account cleanup failed:', err);
    process.exitCode = 1;
  })
  .finally(() => AppDataSource.isInitialized && AppDataSource.destroy());
