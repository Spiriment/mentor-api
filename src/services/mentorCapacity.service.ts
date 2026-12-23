import { EntityManager, In } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { MentorshipRequest, MENTORSHIP_REQUEST_STATUS } from '../database/entities/mentorshipRequest.entity';
import { MentorProfile } from '../database/entities/mentorProfile.entity';
import { ACCOUNT_STATUS } from '../common/constants/options';
import { isMentorFull } from '../common/mentorCapacity';

/**
 * Active mentees per mentor (user ids): accepted mentorships whose mentee account isn't deleted.
 * Mentors with none are returned as 0.
 */
export async function activeMenteeCounts(
  mentorUserIds: string[],
  manager: EntityManager = AppDataSource.manager,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>(mentorUserIds.map((id) => [id, 0]));
  if (!mentorUserIds.length) return counts;
  const rows: { mentorId: string; n: string | number }[] = await manager
    .getRepository(MentorshipRequest)
    .createQueryBuilder('mr')
    .innerJoin('mr.mentee', 'mentee')
    .select('mr.mentorId', 'mentorId')
    .addSelect('COUNT(*)', 'n')
    .where({ mentorId: In(mentorUserIds), status: MENTORSHIP_REQUEST_STATUS.ACCEPTED })
    .andWhere('(mentee.accountStatus IS NULL OR mentee.accountStatus <> :deleted)', { deleted: ACCOUNT_STATUS.DELETED })
    .groupBy('mr.mentorId')
    .getRawMany();
  for (const row of rows) counts.set(row.mentorId, Number(row.n));
  return counts;
}

export interface MentorCapacityState {
  capacity: number | null;
  activeMentees: number;
  isFull: boolean;
}

/**
 * A mentor's limit and how many mentees they have now.
 * Pass `lock` inside a transaction to hold the mentor's profile row, so two accepts at once
 * can't both take the last place.
 */
export async function mentorCapacityState(
  mentorUserId: string,
  manager: EntityManager = AppDataSource.manager,
  lock = false,
): Promise<MentorCapacityState> {
  const profileQuery = manager
    .getRepository(MentorProfile)
    .createQueryBuilder('profile')
    .select(['profile.id', 'profile.menteeCapacity'])
    .where('profile.userId = :userId', { userId: mentorUserId });
  if (lock) profileQuery.setLock('pessimistic_write');
  const profile = await profileQuery.getOne();
  const capacity = profile?.menteeCapacity ?? null;
  const activeMentees = (await activeMenteeCounts([mentorUserId], manager)).get(mentorUserId) ?? 0;
  return { capacity, activeMentees, isFull: isMentorFull(capacity, activeMentees) };
}

let endingSupported = false;

/**
 * True once the MentorshipEnded migration has added 'ended' to mentorship_requests.status.
 * The app shows "End mentorship" only then, so the button can't appear before the server can do it.
 * Cached once true; re-checked (cheaply) until then.
 */
export async function mentorshipEndingSupported(): Promise<boolean> {
  if (endingSupported) return true;
  try {
    const rows: { COLUMN_TYPE: string }[] = await AppDataSource.query(
      `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mentorship_requests' AND COLUMN_NAME = 'status'`,
    );
    endingSupported = rows.some((r) => String(r.COLUMN_TYPE).includes("'ended'"));
  } catch {
    return false;
  }
  return endingSupported;
}
