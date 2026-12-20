import { In, Not } from 'typeorm';
import { StatusCodes } from 'http-status-codes';
import { AppDataSource } from '@/config/data-source';
import { logger } from '@/config/int-services';
import { AppError } from '@/common/errors';
import { User } from '@/database/entities/user.entity';
import { AppNotification, AppNotificationType } from '@/database/entities/appNotification.entity';
import { UserPushToken } from '@/database/entities/userPushToken.entity';
import { PushBroadcast } from '@/database/entities/pushBroadcast.entity';
import { PushBroadcastOpen, PushOpenSource } from '@/database/entities/pushBroadcastOpen.entity';
import { AdminUser } from '@/database/entities/adminUser.entity';
import {
  DEFAULT_NAME_FALLBACK,
  PUSH_DESTINATIONS,
  PushAudience,
  PushDestination,
  audienceRoles,
  personalize,
  wantsCategory,
} from '@/common/pushBroadcast';
import { pushNotificationService } from './pushNotification.service';
import { adminAuditService } from './adminAudit.service';

export type PushBroadcastInput = {
  title: string;
  body: string;
  audience: PushAudience;
  destination: PushDestination;
  /** Used for {firstName} when an account has no name */
  nameFallback?: string;
  /** Only people who kept this notification category on (if they chose categories) */
  preferenceCategory?: string | null;
};

type Recipient = Pick<User, 'id' | 'firstName' | 'pushToken' | 'role'>;

/** Accounts that can't sign in (same as the auth middleware) never get broadcasts */
const LOCKED_OUT = ['suspended', 'deleted', 'blocked'];

/** People sent to per batch (each can have several devices) */
const BATCH = 300;
/** The same message can't go out twice within this time (double clicks, two tabs) */
const REPEAT_GUARD_MS = 10 * 60 * 1000;

let sendingNow = false;
let lastSent: { key: string; at: number } | null = null;

const messageKey = (i: PushBroadcastInput) =>
  JSON.stringify([i.title.trim(), i.body.trim(), i.audience, i.destination, i.preferenceCategory ?? null]);

/** Sends per page in the admin history */
const HISTORY_PAGE_SIZE = 10;
const HISTORY_MAX_PAGE_SIZE = 50;
/** People listed in one send's details */
const DETAILS_MAX_OPENS = 2000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pushFor(
  input: PushBroadcastInput,
  user: Pick<User, 'id' | 'firstName' | 'pushToken'>,
  broadcastId?: string,
) {
  const fallback = input.nameFallback?.trim() || DEFAULT_NAME_FALLBACK;
  return {
    userId: user.id,
    pushToken: user.pushToken ?? '',
    title: personalize(input.title, user.firstName, fallback),
    body: personalize(input.body, user.firstName, fallback),
    data: {
      type: PUSH_DESTINATIONS[input.destination].type,
      broadcast: true,
      ...(broadcastId ? { broadcastId } : {}),
      ...(input.destination === 'review' ? { review: true } : {}),
      ...(input.preferenceCategory ? { category: input.preferenceCategory } : {}),
    },
  };
}

export class AdminPushBroadcastService {
  private users = () => AppDataSource.getRepository(User);

  /** Accounts with a device signed in (the device table, or the older single token on users) */
  private async withDevice(users: Recipient[]): Promise<Recipient[]> {
    let deviceOwners = new Set<string>();
    try {
      const rows: Array<{ userId: string }> = await AppDataSource.getRepository(UserPushToken)
        .createQueryBuilder('t')
        .select('DISTINCT t.userId', 'userId')
        .getRawMany();
      deviceOwners = new Set(rows.map((r) => r.userId));
    } catch (error) {
      logger.warn(`Push devices table unavailable, using users.pushToken only: ${error instanceof Error ? error.message : error}`);
    }
    return users.filter((u) => !!u.pushToken || deviceOwners.has(u.id));
  }

  /** Who a broadcast goes to: accounts that can sign in, in the chosen role(s) with push on and a device */
  async recipients(input: Pick<PushBroadcastInput, 'audience' | 'preferenceCategory'>): Promise<Recipient[]> {
    const users = await this.users().find({
      where: {
        role: In(audienceRoles(input.audience)),
        accountStatus: Not(In(LOCKED_OUT)),
        pushNotificationsEnabled: true,
      },
      select: ['id', 'firstName', 'pushToken', 'role', 'notificationPreferences'],
    });
    const wanted = users.filter((u) => wantsCategory(u.notificationPreferences, input.preferenceCategory));
    return this.withDevice(wanted);
  }

  /** How many would get it, and what it looks like for a named and an unnamed person */
  async preview(input: PushBroadcastInput) {
    const list = await this.recipients(input);
    const fallback = input.nameFallback?.trim() || DEFAULT_NAME_FALLBACK;
    return {
      total: list.length,
      mentors: list.filter((u) => u.role === 'mentor').length,
      mentees: list.filter((u) => u.role === 'mentee').length,
      samples: [
        { firstName: 'Amir', title: personalize(input.title, 'Amir', fallback), body: personalize(input.body, 'Amir', fallback) },
        { firstName: null, title: personalize(input.title, null, fallback), body: personalize(input.body, null, fallback) },
      ],
    };
  }

  /**
   * Sends it, exactly as everyone would get it (their own name filled in), to a few accounts
   * named by email. Nothing is saved to their in-app notifications.
   */
  async sendTest(input: PushBroadcastInput, emails: string[], adminUserId: string, ip?: string) {
    const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
    const users = await this.users().find({
      where: { email: In(wanted) },
      select: ['id', 'email', 'firstName', 'pushToken', 'pushNotificationsEnabled', 'accountStatus'],
    });
    const withDevice = new Set((await this.withDevice(users as Recipient[])).map((u) => u.id));

    const results: Array<{ email: string; status: 'sent' | 'not_found' | 'no_device' | 'push_off' | 'inactive' | 'failed' }> = [];
    for (const email of wanted) {
      const user = users.find((u) => u.email?.toLowerCase() === email);
      if (!user) results.push({ email, status: 'not_found' });
      else if (LOCKED_OUT.includes(user.accountStatus)) results.push({ email, status: 'inactive' });
      else if (!user.pushNotificationsEnabled) results.push({ email, status: 'push_off' });
      else if (!withDevice.has(user.id)) results.push({ email, status: 'no_device' });
      else {
        const ok = await pushNotificationService.sendToUser(pushFor(input, user));
        results.push({ email, status: ok ? 'sent' : 'failed' });
      }
    }

    await this.audit(adminUserId, 'admin.broadcast_push.test', ip, {
      title: input.title,
      destination: input.destination,
      recipients: results,
    });
    return { results };
  }

  /**
   * Sends to everyone in the audience, each with their own name, and adds it to their in-app
   * notifications so it's still there after the banner is gone.
   */
  async send(input: PushBroadcastInput, adminUserId: string, ip?: string) {
    if (sendingNow) {
      throw new AppError('A push broadcast is already being sent. Please wait for it to finish.', StatusCodes.CONFLICT);
    }
    const key = messageKey(input);
    if (lastSent && lastSent.key === key && Date.now() - lastSent.at < REPEAT_GUARD_MS) {
      throw new AppError('This exact push was just sent. Change it or wait 10 minutes to send it again.', StatusCodes.CONFLICT);
    }

    sendingNow = true;
    try {
      const list = await this.recipients(input);
      const broadcastId = await this.startRecord(input, adminUserId);
      let devices = 0;
      let delivered = 0;
      let savedInApp = 0;

      for (let i = 0; i < list.length; i += BATCH) {
        const batch = list.slice(i, i + BATCH).map((u) => pushFor(input, u, broadcastId));
        // In-app copy first, so the icon badge sent with the push counts it
        try {
          const notifications = AppDataSource.getRepository(AppNotification);
          await notifications.insert(
            batch.map((p) =>
              notifications.create({
              userId: p.userId,
              type: AppNotificationType.SYSTEM,
              title: p.title.slice(0, 255),
              message: p.body,
                data: { ...p.data },
                isRead: false,
              }),
            ),
          );
          savedInApp += batch.length;
        } catch (error) {
          logger.error('Push broadcast: saving in-app copies failed', error instanceof Error ? error : new Error(String(error)));
        }
        const result = await pushNotificationService.sendToMany(batch);
        devices += result.devices;
        delivered += result.delivered;
      }

      lastSent = { key, at: Date.now() };
      const summary = {
        recipientsCount: list.length,
        mentors: list.filter((u) => u.role === 'mentor').length,
        mentees: list.filter((u) => u.role === 'mentee').length,
        devices,
        delivered,
        savedInApp,
      };
      if (broadcastId) {
        try {
          await AppDataSource.getRepository(PushBroadcast).update(broadcastId, { ...summary, completedAt: new Date() });
        } catch (error) {
          logger.error('Push broadcast: saving the totals failed', error instanceof Error ? error : new Error(String(error)));
        }
      }
      logger.info('Push broadcast sent', { broadcastId, ...summary });
      await this.audit(adminUserId, 'admin.broadcast_push', ip, {
        title: input.title,
        body: input.body,
        audience: input.audience,
        destination: input.destination,
        preferenceCategory: input.preferenceCategory ?? null,
        broadcastId: broadcastId ?? null,
        ...summary,
      });
      return { broadcastId: broadcastId ?? null, ...summary };
    } finally {
      sendingNow = false;
    }
  }

  /**
   * Saves the send so taps can be counted. If that fails (e.g. the table isn't there yet)
   * the push still goes out, just without tracking.
   */
  private async startRecord(input: PushBroadcastInput, adminUserId: string): Promise<string | undefined> {
    try {
      const repo = AppDataSource.getRepository(PushBroadcast);
      const saved = await repo.save(
        repo.create({
          title: input.title.trim().slice(0, 255),
          body: input.body.trim(),
          audience: input.audience,
          destination: input.destination,
          preferenceCategory: input.preferenceCategory ?? null,
          sentBy: adminUserId,
        }),
      );
      return saved.id;
    } catch (error) {
      logger.error('Push broadcast: could not save it, sending without open tracking', error instanceof Error ? error : new Error(String(error)));
      return undefined;
    }
  }

  /**
   * Someone opened a broadcast (from the app). Counted once per person, broadcast and source;
   * unknown or malformed ids are ignored, so the app never gets an error for this.
   */
  async recordOpen(userId: string, broadcastId: string, source: PushOpenSource): Promise<boolean> {
    if (!UUID.test(broadcastId)) return false;
    const exists = await AppDataSource.getRepository(PushBroadcast).findOne({ where: { id: broadcastId }, select: ['id'] });
    if (!exists) return false;
    await AppDataSource.getRepository(PushBroadcastOpen)
      .createQueryBuilder()
      .insert()
      .values({ broadcastId, userId, source })
      .orIgnore()
      .execute();
    return true;
  }

  /** Sends, newest first, a page at a time, with how many people opened each */
  async history(page = 1, pageSize = HISTORY_PAGE_SIZE) {
    const size = Math.min(Math.max(Math.floor(pageSize) || HISTORY_PAGE_SIZE, 1), HISTORY_MAX_PAGE_SIZE);
    const [sends, total] = await AppDataSource.getRepository(PushBroadcast).findAndCount({
      order: { createdAt: 'DESC' },
      skip: (Math.max(Math.floor(page) || 1, 1) - 1) * size,
      take: size,
    });
    return {
      broadcasts: await this.withOpenCounts(sends),
      total,
      page: Math.max(Math.floor(page) || 1, 1),
      pageSize: size,
    };
  }

  /** One send in full, with everyone who opened it (how, and when) */
  async details(id: string) {
    if (!UUID.test(id)) throw new AppError('Push not found', StatusCodes.NOT_FOUND);
    const b = await AppDataSource.getRepository(PushBroadcast).findOne({ where: { id } });
    if (!b) throw new AppError('Push not found', StatusCodes.NOT_FOUND);
    const [summary] = await this.withOpenCounts([b]);

    const opens = await AppDataSource.getRepository(PushBroadcastOpen).find({
      where: { broadcastId: id },
      order: { openedAt: 'ASC' },
      take: DETAILS_MAX_OPENS,
    });
    const userIds = [...new Set(opens.map((o) => o.userId))];
    const users = userIds.length
      ? await this.users().find({
          where: { id: In(userIds) },
          select: ['id', 'firstName', 'lastName', 'email', 'role'],
        })
      : [];
    const people = userIds.map((userId) => {
      const u = users.find((x) => x.id === userId);
      const mine = opens.filter((o) => o.userId === userId);
      const at = (source: PushOpenSource) => mine.find((o) => o.source === source)?.openedAt ?? null;
      return {
        userId,
        name: u ? [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || null : null,
        email: u?.email ?? null,
        role: u?.role ?? null,
        tappedPushAt: at('push'),
        openedInAppAt: at('in_app'),
      };
    });

    let sentByName: string | null = null;
    if (b.sentBy) {
      const admin = await AppDataSource.getRepository(AdminUser).findOne({
        where: { id: b.sentBy },
        select: ['id', 'firstName', 'lastName', 'email'],
      });
      sentByName = admin ? [admin.firstName, admin.lastName].filter(Boolean).join(' ').trim() || admin.email : null;
    }

    return {
      ...summary,
      preferenceCategory: b.preferenceCategory ?? null,
      savedInApp: b.savedInApp,
      sentByName,
      people,
    };
  }

  /** Adds open counts (tapped the push, opened in app, either) to each send */
  private async withOpenCounts(sends: PushBroadcast[]) {
    if (sends.length === 0) return [];
    const ids = sends.map((b) => b.id);
    const opens = AppDataSource.getRepository(PushBroadcastOpen);
    const bySource: Array<{ broadcastId: string; source: string; people: string }> = await opens
      .createQueryBuilder('o')
      .select('o.broadcastId', 'broadcastId')
      .addSelect('o.source', 'source')
      .addSelect('COUNT(*)', 'people')
      .where('o.broadcastId IN (:...ids)', { ids })
      .groupBy('o.broadcastId')
      .addGroupBy('o.source')
      .getRawMany();
    const anyway: Array<{ broadcastId: string; people: string }> = await opens
      .createQueryBuilder('o')
      .select('o.broadcastId', 'broadcastId')
      .addSelect('COUNT(DISTINCT o.userId)', 'people')
      .where('o.broadcastId IN (:...ids)', { ids })
      .groupBy('o.broadcastId')
      .getRawMany();
    const count = (id: string, source: string) =>
      Number(bySource.find((r) => r.broadcastId === id && r.source === source)?.people ?? 0);

    return sends.map((b) => ({
      id: b.id,
      title: b.title,
      body: b.body,
      audience: b.audience,
      destination: b.destination,
      createdAt: b.createdAt,
      completedAt: b.completedAt ?? null,
      recipientsCount: b.recipientsCount,
      mentors: b.mentors,
      mentees: b.mentees,
      devices: b.devices,
      delivered: b.delivered,
      openedFromPush: count(b.id, 'push'),
      openedInApp: count(b.id, 'in_app'),
      openedAny: Number(anyway.find((r) => r.broadcastId === b.id)?.people ?? 0),
    }));
  }

  private async audit(adminUserId: string, action: string, ip: string | undefined, metadata: Record<string, unknown>) {
    try {
      await adminAuditService.log({ adminUserId, action, ip, metadata });
    } catch (error) {
      logger.error('Admin audit log failed', error instanceof Error ? error : new Error(String(error)));
    }
  }
}

export const adminPushBroadcastService = new AdminPushBroadcastService();
