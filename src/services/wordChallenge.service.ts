import { In } from 'typeorm';
import { StatusCodes } from 'http-status-codes';
import { AppDataSource } from '@/config/data-source';
import { AppError, ACCOUNT_STATUS, Logger } from '@/common';
import { User } from '@/database/entities/user.entity';
import { MenteeProfile } from '@/database/entities/menteeProfile.entity';
import { MentorProfile } from '@/database/entities/mentorProfile.entity';
import { ChallengeCode, ChallengePartner, ChallengeProgress } from '@/database/entities/challengeProgress.entity';
import { displayFirstName } from '@/common/pushBroadcast';
import {
  JOIN_OPEN,
  MAX_PARTNERS,
  NUDGE_EVERY_MS,
  NUDGE_OPEN,
  canNudge,
  cleanDays,
  isChallengeId,
  isOpen,
  makeCode,
  mergeDays,
  normalizeCode,
  orderPair,
  type ChallengeId,
} from '@/common/wordChallenge';
import { pushNotificationService } from './pushNotification.service';

const logger = new Logger({ service: 'word-challenge', level: process.env.LOG_LEVEL || 'info' });

export interface ChallengePartnerView {
  userId: string;
  firstName: string;
  profileImage: string | null;
  days: number[];
  /** False when you've already nudged them in the last day */
  canNudge: boolean;
}

export interface ChallengeState {
  days: number[];
  code: string;
  partners: ChallengePartnerView[];
  maxPartners: number;
}

/** Codes are only created on demand; a clash with an existing code just tries again */
const CODE_ATTEMPTS = 8;

const nameOf = (u: Pick<User, 'firstName'>) => displayFirstName(u.firstName, 'A friend');

/** Local testing only: CHALLENGE_TEST_DATE=2027-01-05 opens joining/nudging early. Ignored in production. */
const challengeNow = (): Date => {
  const test = process.env.CHALLENGE_TEST_DATE;
  if (test && process.env.NODE_ENV !== 'production' && /^\d{4}-\d{2}-\d{2}$/.test(test)) {
    return new Date(`${test}T12:00:00Z`);
  }
  return new Date();
};

export class WordChallengeService {
  private progressRepo = () => AppDataSource.getRepository(ChallengeProgress);
  private codeRepo = () => AppDataSource.getRepository(ChallengeCode);
  private partnerRepo = () => AppDataSource.getRepository(ChallengePartner);

  private assertChallenge(challengeId: string): asserts challengeId is ChallengeId {
    if (!isChallengeId(challengeId)) throw new AppError('Unknown challenge', StatusCodes.NOT_FOUND);
  }

  /** Saves days done on this phone (merged with what the server has) and returns the full list */
  async saveProgress(userId: string, challengeId: string, days: unknown): Promise<number[]> {
    this.assertChallenge(challengeId);
    const repo = this.progressRepo();
    const existing = await repo.findOne({ where: { userId, challengeId } });
    const merged = mergeDays(existing?.days, days);
    if (existing) {
      if (merged.length !== cleanDays(existing.days).length) await repo.update({ id: existing.id }, { days: merged });
    } else {
      try {
        await repo.insert({ userId, challengeId, days: merged });
      } catch {
        // Two saves at once: the other one created the row; merge into it
        const row = await repo.findOne({ where: { userId, challengeId } });
        if (row) await repo.update({ id: row.id }, { days: mergeDays(row.days, merged) });
      }
    }
    return merged;
  }

  private async codeFor(userId: string, challengeId: ChallengeId): Promise<string> {
    const repo = this.codeRepo();
    const existing = await repo.findOne({ where: { userId, challengeId } });
    if (existing) return existing.code;
    for (let i = 0; i < CODE_ATTEMPTS; i++) {
      try {
        const code = makeCode();
        await repo.insert({ userId, challengeId, code });
        return code;
      } catch {
        const mine = await repo.findOne({ where: { userId, challengeId } });
        if (mine) return mine.code; // created by a parallel request
      }
    }
    throw new AppError('Could not create an invite code. Please try again.', StatusCodes.SERVICE_UNAVAILABLE);
  }

  private async pairsOf(userId: string, challengeId: ChallengeId): Promise<ChallengePartner[]> {
    return this.partnerRepo().find({
      where: [
        { challengeId, userA: userId },
        { challengeId, userB: userId },
      ],
      order: { createdAt: 'ASC' },
    });
  }

  /** Active accounts only: deleted / suspended partners drop out of the list */
  private async activeUsers(ids: string[]): Promise<Map<string, User>> {
    if (!ids.length) return new Map();
    const users = await AppDataSource.getRepository(User).find({
      where: { id: In(ids) },
      select: ['id', 'firstName', 'role', 'accountStatus', 'isActive', 'pushToken'],
    });
    return new Map(
      users
        .filter((u) => u.isActive && u.accountStatus !== ACCOUNT_STATUS.DELETED && u.accountStatus !== ACCOUNT_STATUS.SUSPENDED)
        .map((u) => [u.id, u]),
    );
  }

  async getState(userId: string, challengeId: string): Promise<ChallengeState> {
    this.assertChallenge(challengeId);
    const [mine, code, pairs] = await Promise.all([
      this.progressRepo().findOne({ where: { userId, challengeId } }),
      this.codeFor(userId, challengeId),
      this.pairsOf(userId, challengeId),
    ]);

    const otherIds = pairs.map((p) => (p.userA === userId ? p.userB : p.userA));
    const [users, progress, menteeProfiles, mentorProfiles] = await Promise.all([
      this.activeUsers(otherIds),
      otherIds.length ? this.progressRepo().find({ where: { challengeId, userId: In(otherIds) } }) : Promise.resolve([]),
      otherIds.length
        ? AppDataSource.getRepository(MenteeProfile).find({ where: { userId: In(otherIds) }, select: ['userId', 'profileImage'] })
        : Promise.resolve([]),
      otherIds.length
        ? AppDataSource.getRepository(MentorProfile).find({ where: { userId: In(otherIds) }, select: ['userId', 'profileImage'] })
        : Promise.resolve([]),
    ]);
    const daysBy = new Map(progress.map((p) => [p.userId, cleanDays(p.days)]));
    const imageBy = new Map<string, string>();
    for (const p of [...menteeProfiles, ...mentorProfiles]) if (p.profileImage) imageBy.set(p.userId, p.profileImage);

    const partners: ChallengePartnerView[] = [];
    for (const pair of pairs) {
      const otherId = pair.userA === userId ? pair.userB : pair.userA;
      const other = users.get(otherId);
      if (!other) continue;
      const myLastNudge = pair.userA === userId ? pair.aNudgedAt : pair.bNudgedAt;
      partners.push({
        userId: otherId,
        firstName: nameOf(other),
        profileImage: imageBy.get(otherId) ?? null,
        days: daysBy.get(otherId) ?? [],
        canNudge: canNudge(myLastNudge),
      });
    }

    return { days: cleanDays(mine?.days), code, partners, maxPartners: MAX_PARTNERS };
  }

  /** Join a friend with their code. Tells the friend by push. */
  async join(userId: string, challengeId: string, rawCode: unknown): Promise<ChallengeState> {
    this.assertChallenge(challengeId);
    if (!isOpen(JOIN_OPEN, challengeNow())) throw new AppError('The challenge is closed.', StatusCodes.BAD_REQUEST, 'CHALLENGE_CLOSED');
    const code = normalizeCode(rawCode);
    const owner = code ? await this.codeRepo().findOne({ where: { code, challengeId } }) : null;
    if (!owner) {
      throw new AppError("That code doesn't match anyone. Check it and try again.", StatusCodes.NOT_FOUND, 'INVALID_CODE');
    }
    if (owner.userId === userId) {
      throw new AppError("That's your own code. Send it to a friend instead.", StatusCodes.BAD_REQUEST, 'OWN_CODE');
    }

    const users = await this.activeUsers([userId, owner.userId]);
    const me = users.get(userId);
    const friend = users.get(owner.userId);
    if (!me || !friend) {
      throw new AppError("That code doesn't match anyone. Check it and try again.", StatusCodes.NOT_FOUND, 'INVALID_CODE');
    }

    const [userA, userB] = orderPair(userId, owner.userId);
    const existing = await this.partnerRepo().findOne({ where: { challengeId, userA, userB } });
    if (existing) {
      throw new AppError(`You're already doing the challenge with ${nameOf(friend)}.`, StatusCodes.CONFLICT, 'ALREADY_PARTNERS');
    }

    const [mine, theirs] = await Promise.all([this.pairsOf(userId, challengeId), this.pairsOf(owner.userId, challengeId)]);
    if (mine.length >= MAX_PARTNERS) {
      throw new AppError(`You can do the challenge with up to ${MAX_PARTNERS} friends.`, StatusCodes.CONFLICT, 'PARTNER_LIMIT');
    }
    if (theirs.length >= MAX_PARTNERS) {
      throw new AppError(`${nameOf(friend)} already has ${MAX_PARTNERS} challenge friends.`, StatusCodes.CONFLICT, 'PARTNER_LIMIT');
    }

    try {
      await this.partnerRepo().insert({ challengeId, userA, userB, aNudgedAt: null, bNudgedAt: null });
    } catch {
      // A parallel join made the same pair: that's the same result
    }

    pushNotificationService
      .sendToUser({
        userId: friend.id,
        pushToken: friend.pushToken || '',
        title: `${nameOf(me)} joined you 🌱`,
        body: `${nameOf(me)} is doing 21 Days in the Word with you. You'll see each other's days.`,
        data: { type: 'word_challenge' },
      })
      .catch((error) => logger.warn('Challenge join push failed', { error }));

    return this.getState(userId, challengeId);
  }

  /** Stop doing the challenge with someone (either side can) */
  async removePartner(userId: string, challengeId: string, otherId: string): Promise<ChallengeState> {
    this.assertChallenge(challengeId);
    const [userA, userB] = orderPair(userId, otherId);
    await this.partnerRepo().delete({ challengeId, userA, userB });
    return this.getState(userId, challengeId);
  }

  /** A friendly push to a partner, once a day */
  async nudge(userId: string, challengeId: string, otherId: string): Promise<{ nudged: true }> {
    this.assertChallenge(challengeId);
    if (!isOpen(NUDGE_OPEN, challengeNow())) throw new AppError('Nudges open when the challenge starts on January 1.', StatusCodes.BAD_REQUEST, 'CHALLENGE_CLOSED');
    const [userA, userB] = orderPair(userId, otherId);
    const pair = await this.partnerRepo().findOne({ where: { challengeId, userA, userB } });
    if (!pair) throw new AppError("You're not doing the challenge together.", StatusCodes.NOT_FOUND, 'NOT_PARTNERS');

    const iAmA = pair.userA === userId;
    const last = iAmA ? pair.aNudgedAt : pair.bNudgedAt;
    if (!canNudge(last)) {
      throw new AppError('You already nudged them today. Try again tomorrow.', StatusCodes.TOO_MANY_REQUESTS, 'NUDGED_TODAY');
    }

    const users = await this.activeUsers([userId, otherId]);
    const me = users.get(userId);
    const other = users.get(otherId);
    if (!me || !other) throw new AppError("You're not doing the challenge together.", StatusCodes.NOT_FOUND, 'NOT_PARTNERS');

    // Claim today's nudge first, so two taps can't send two pushes
    const column = iAmA ? 'aNudgedAt' : 'bNudgedAt';
    const now = new Date();
    const claimed = await this.partnerRepo()
      .createQueryBuilder()
      .update(ChallengePartner)
      .set({ [column]: now })
      .where('id = :id', { id: pair.id })
      .andWhere(`(${column} IS NULL OR ${column} <= :before)`, { before: new Date(now.getTime() - NUDGE_EVERY_MS) })
      .execute();
    if (!claimed.affected) {
      throw new AppError('You already nudged them today. Try again tomorrow.', StatusCodes.TOO_MANY_REQUESTS, 'NUDGED_TODAY');
    }

    await pushNotificationService.sendToUser({
      userId: other.id,
      pushToken: other.pushToken || '',
      title: `${nameOf(me)} is cheering you on 🌱`,
      body: "Today's passage in 21 Days in the Word is waiting for you.",
      data: { type: 'word_challenge' },
    });
    return { nudged: true };
  }
}

export const wordChallengeService = new WordChallengeService();
