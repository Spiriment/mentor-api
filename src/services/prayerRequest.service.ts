import { In, MoreThan } from 'typeorm';
import { StatusCodes } from 'http-status-codes';
import { AppDataSource } from '@/config/data-source';
import { AppError, ACCOUNT_STATUS, Logger } from '@/common';
import { User } from '@/database/entities/user.entity';
import { MenteeProfile } from '@/database/entities/menteeProfile.entity';
import { MentorProfile } from '@/database/entities/mentorProfile.entity';
import { PrayerRequest } from '@/database/entities/prayerRequest.entity';
import { MentorshipRequest, MENTORSHIP_REQUEST_STATUS } from '@/database/entities/mentorshipRequest.entity';
import { AppNotificationType } from '@/database/entities/appNotification.entity';
import { displayFirstName } from '@/common/pushBroadcast';
import {
  PRAYER_DAILY_LIMIT,
  cleanAnswerNote,
  cleanPrayerText,
  prayerPush,
  sortPrayers,
} from '@/common/prayerRequest';
import { pushNotificationService } from './pushNotification.service';
import { getAppNotificationService } from './appNotification.service';
import { safetyService } from './safety.service';

const logger = new Logger({ service: 'prayer-requests', level: process.env.LOG_LEVEL || 'info' });

export interface PrayerPerson {
  id: string;
  firstName: string;
  profileImage: string | null;
  /** 'mentor' when they are your mentor, 'mentee' when they are your mentee */
  relation: 'mentor' | 'mentee' | null;
}

export interface PrayerView {
  id: string;
  text: string;
  status: string;
  /** You shared it (you can mark it answered or delete it); otherwise you were asked to pray */
  mine: boolean;
  prayingAt: Date | null;
  answeredAt: Date | null;
  answerNote: string | null;
  createdAt: Date;
  person: PrayerPerson;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_LIMIT = 200;

let tableReady = false;
/** True once the prayer_requests migration has run, so a newer app only shows the feature then */
export async function prayerRequestsSupported(): Promise<boolean> {
  if (tableReady) return true;
  try {
    const rows: unknown[] = await AppDataSource.query(
      `SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'prayer_requests'`,
    );
    tableReady = rows.length > 0;
  } catch {
    return false;
  }
  return tableReady;
}

const nameOf = (u?: Pick<User, 'firstName'> | null) => displayFirstName(u?.firstName, 'Someone');

export class PrayerRequestService {
  private repo = () => AppDataSource.getRepository(PrayerRequest);

  private async users(ids: string[]): Promise<Map<string, User>> {
    if (!ids.length) return new Map();
    const list = await AppDataSource.getRepository(User).find({
      where: { id: In(ids) },
      select: ['id', 'firstName', 'accountStatus', 'isActive', 'pushToken'],
    });
    return new Map(list.map((u) => [u.id, u]));
  }

  private isActive(u?: User | null): u is User {
    return !!u && u.isActive && u.accountStatus !== ACCOUNT_STATUS.DELETED && u.accountStatus !== ACCOUNT_STATUS.SUSPENDED;
  }

  /** Mentorships (accepted now, or in the past for history) between me and these people */
  private async relations(userId: string, otherIds: string[], acceptedOnly: boolean) {
    if (!otherIds.length) return [];
    const status = acceptedOnly ? MENTORSHIP_REQUEST_STATUS.ACCEPTED : In([MENTORSHIP_REQUEST_STATUS.ACCEPTED, MENTORSHIP_REQUEST_STATUS.ENDED]);
    return AppDataSource.getRepository(MentorshipRequest).find({
      where: [
        { mentorId: userId, menteeId: In(otherIds), status: status as any },
        { menteeId: userId, mentorId: In(otherIds), status: status as any },
      ],
      select: ['id', 'mentorId', 'menteeId', 'status'],
    });
  }

  private async assertMentorshipWith(userId: string, otherId: string) {
    if (!otherId || otherId === userId) throw new AppError('Choose who to share it with.', StatusCodes.BAD_REQUEST, 'INVALID_PARTNER');
    const links = await this.relations(userId, [otherId], true);
    if (!links.length) {
      throw new AppError('You can share prayer requests with your mentor or mentee.', StatusCodes.FORBIDDEN, 'NOT_PARTNERS');
    }
    await safetyService.assertNotBlocked(userId, otherId);
  }

  private async toViews(userId: string, rows: PrayerRequest[]): Promise<PrayerView[]> {
    const otherIds = [...new Set(rows.map((r) => (r.authorId === userId ? r.partnerId : r.authorId)))];
    if (!otherIds.length) return [];
    const [users, mentee, mentor, links] = await Promise.all([
      this.users(otherIds),
      AppDataSource.getRepository(MenteeProfile).find({ where: { userId: In(otherIds) }, select: ['userId', 'profileImage'] }),
      AppDataSource.getRepository(MentorProfile).find({ where: { userId: In(otherIds) }, select: ['userId', 'profileImage'] }),
      this.relations(userId, otherIds, false),
    ]);
    const imageBy = new Map<string, string>();
    for (const p of [...mentee, ...mentor]) if (p.profileImage) imageBy.set(p.userId, p.profileImage);
    const relationOf = (otherId: string): PrayerPerson['relation'] => {
      if (links.some((l) => l.mentorId === otherId && l.menteeId === userId)) return 'mentor';
      if (links.some((l) => l.menteeId === otherId && l.mentorId === userId)) return 'mentee';
      return null;
    };

    const views: PrayerView[] = [];
    for (const r of sortPrayers(rows)) {
      const otherId = r.authorId === userId ? r.partnerId : r.authorId;
      const other = users.get(otherId);
      // Removed or suspended accounts drop out of the list
      if (!this.isActive(other)) continue;
      views.push({
        id: r.id,
        text: r.text,
        status: r.status,
        mine: r.authorId === userId,
        prayingAt: r.prayingAt,
        answeredAt: r.answeredAt,
        answerNote: r.answerNote,
        createdAt: r.createdAt,
        person: {
          id: otherId,
          firstName: nameOf(other),
          profileImage: imageBy.get(otherId) ?? null,
          relation: relationOf(otherId),
        },
      });
    }
    return views;
  }

  /** Everything between me and one person, or with everyone when withUserId is empty */
  async list(userId: string, withUserId?: string): Promise<PrayerView[]> {
    const where = withUserId
      ? [
          { authorId: userId, partnerId: withUserId },
          { authorId: withUserId, partnerId: userId },
        ]
      : [{ authorId: userId }, { partnerId: userId }];
    const rows = await this.repo().find({ where, order: { createdAt: 'DESC' }, take: LIST_LIMIT });
    return this.toViews(userId, rows);
  }

  private async own(userId: string, id: string): Promise<PrayerRequest> {
    const row = await this.repo().findOne({ where: { id } });
    if (!row || (row.authorId !== userId && row.partnerId !== userId)) {
      throw new AppError('Prayer request not found.', StatusCodes.NOT_FOUND, 'PRAYER_NOT_FOUND');
    }
    return row;
  }

  private async view(userId: string, id: string): Promise<PrayerView> {
    const row = await this.repo().findOne({ where: { id } });
    const [v] = row ? await this.toViews(userId, [row]) : [];
    if (!v) throw new AppError('Prayer request not found.', StatusCodes.NOT_FOUND, 'PRAYER_NOT_FOUND');
    return v;
  }

  async create(userId: string, partnerId: unknown, textIn: unknown): Promise<PrayerView> {
    const otherId = typeof partnerId === 'string' ? partnerId : '';
    const text = cleanPrayerText(textIn);
    if (!text) throw new AppError('Write your prayer request (up to 500 characters).', StatusCodes.BAD_REQUEST, 'INVALID_PRAYER');
    await this.assertMentorshipWith(userId, otherId);

    const today = await this.repo().count({ where: { authorId: userId, createdAt: MoreThan(new Date(Date.now() - DAY_MS)) } });
    if (today >= PRAYER_DAILY_LIMIT) {
      throw new AppError("You've shared a lot of requests today. Try again tomorrow.", StatusCodes.TOO_MANY_REQUESTS, 'PRAYER_LIMIT');
    }

    const saved = await this.repo().save(this.repo().create({ authorId: userId, partnerId: otherId, text, status: 'open' }));
    await this.notify(userId, otherId, AppNotificationType.PRAYER_REQUEST, 'prayer_request', saved, (name) => prayerPush.shared(name, text));
    return this.view(userId, saved.id);
  }

  /** The person asked to pray says they are praying (once; later taps change nothing) */
  async praying(userId: string, id: string): Promise<PrayerView> {
    const row = await this.own(userId, id);
    if (row.partnerId !== userId) throw new AppError('Only the person asked to pray can do this.', StatusCodes.FORBIDDEN, 'NOT_ALLOWED');
    const claimed = await this.repo()
      .createQueryBuilder()
      .update(PrayerRequest)
      .set({ prayingAt: new Date() })
      .where('id = :id AND prayingAt IS NULL', { id })
      .execute();
    if (claimed.affected) {
      await this.notify(userId, row.authorId, AppNotificationType.PRAYER_PRAYING, 'prayer_praying', row, (name) => prayerPush.praying(name, row.text));
    }
    return this.view(userId, id);
  }

  /** The author marks it answered, with an optional note on how */
  async answer(userId: string, id: string, noteIn: unknown): Promise<PrayerView> {
    const row = await this.own(userId, id);
    if (row.authorId !== userId) throw new AppError('Only the person who shared it can mark it answered.', StatusCodes.FORBIDDEN, 'NOT_ALLOWED');
    const note = cleanAnswerNote(noteIn);
    if (!note.ok) throw new AppError('Keep the note under 500 characters.', StatusCodes.BAD_REQUEST, 'INVALID_PRAYER');
    const claimed = await this.repo()
      .createQueryBuilder()
      .update(PrayerRequest)
      .set({ status: 'answered', answeredAt: new Date(), answerNote: note.note })
      .where("id = :id AND status = 'open'", { id })
      .execute();
    if (claimed.affected) {
      await this.notify(userId, row.partnerId, AppNotificationType.PRAYER_ANSWERED, 'prayer_answered', row, (name) =>
        prayerPush.answered(name, row.text, note.note),
      );
    }
    return this.view(userId, id);
  }

  /** The author can take a request down */
  async remove(userId: string, id: string): Promise<{ deleted: true }> {
    const row = await this.own(userId, id);
    if (row.authorId !== userId) throw new AppError('Only the person who shared it can delete it.', StatusCodes.FORBIDDEN, 'NOT_ALLOWED');
    await this.repo().delete({ id });
    return { deleted: true };
  }

  /** In-app notification and push to the other person; a failure here never fails the action */
  private async notify(
    fromId: string,
    toId: string,
    type: AppNotificationType,
    pushType: string,
    row: PrayerRequest,
    texts: (name: string) => { title: string; body: string },
  ) {
    try {
      const users = await this.users([fromId, toId]);
      const from = users.get(fromId);
      const to = users.get(toId);
      if (!this.isActive(to)) return;
      if (await safetyService.isBlockedBetween(fromId, toId)) return;
      const { title, body } = texts(nameOf(from));
      const data = { prayerId: row.id, personId: fromId, personName: nameOf(from) };
      await getAppNotificationService().createNotification({ userId: toId, type, title, message: body, data });
      await pushNotificationService.sendToUser({
        userId: toId,
        pushToken: to.pushToken || '',
        title,
        body,
        data: { type: pushType, ...data },
      });
    } catch (error: any) {
      logger.error('Prayer request notification failed', error);
    }
  }
}

export const prayerRequestService = new PrayerRequestService();
