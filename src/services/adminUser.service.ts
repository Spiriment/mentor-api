import { Brackets } from 'typeorm';
import { validate as isUuid } from 'uuid';
import { AppDataSource } from '@/config/data-source';
import { User } from '@/database/entities/user.entity';
import { UserDiscount } from '@/database/entities/userDiscount.entity';
import { UserSubscription } from '@/database/entities/userSubscription.entity';
import { MenteeProfile } from '@/database/entities/menteeProfile.entity';
import { MentorProfile } from '@/database/entities/mentorProfile.entity';
import { Session, SESSION_STATUS } from '@/database/entities/session.entity';
import { BibleProgress } from '@/database/entities/bibleProgress.entity';
import { StudyProgress } from '@/database/entities/studyProgress.entity';
import { MentorshipRequest, MENTORSHIP_REQUEST_STATUS } from '@/database/entities/mentorshipRequest.entity';
import { RefreshToken } from '@/database/entities';
import { AppError, USER_ROLE } from '@/common';
import { adminAuditService } from './adminAudit.service';
import { safetyService } from './safety.service';
import { WebSocketService } from './websocket.service';
import { logger } from '@/config/int-services';
import {
  adminSubscriptionService,
  getEntitlementKind,
} from './adminSubscription.service';
import { EmailService } from '@/core/email.service';
import { adminSessionService } from './adminSession.service';
import { adminQuizService } from './adminQuiz.service';
import { applyTruePayingFilters } from '@/common/constants/subscriptionMetrics';

let emailSingleton: EmailService | null = null;
function adminEmail(): EmailService {
  if (!emailSingleton) {
    emailSingleton = new EmailService(null);
  }
  return emailSingleton;
}

/**
 * People who actually pay: the same rule as revenue (active / past_due paid tier, no admin grants,
 * internal test codes, church-billed plans or sandbox purchases), and not family-plan members,
 * whose plan the owner pays for.
 */
async function payingUserIds(): Promise<string[]> {
  const qb = AppDataSource.getRepository(UserSubscription).createQueryBuilder('s').select('s.userId', 'userId');
  applyTruePayingFilters(qb, 's');
  qb.andWhere("(s.externalProvider IS NULL OR s.externalProvider <> 'stripe_family')");
  const rows: Array<{ userId: string }> = await qb.getRawMany();
  return [...new Set(rows.map((r) => r.userId))];
}

const DEFAULT_PAGE = 1;
const MAX_LIMIT = 100;

export class AdminUserService {
  async listUsers(params: {
    page?: number;
    limit?: number;
    sort?: string;
    search?: string;
    role?: 'mentee' | 'mentor' | 'inactive' | 'incomplete' | 'all';
    onboarding?: 'complete' | 'incomplete' | 'all';
    subscription?: 'paid' | 'all';
    country?: string;
    churchSearch?: string;
  }) {
    const page = Math.max(1, params.page ?? DEFAULT_PAGE);
    const limit = Math.min(MAX_LIMIT, Math.max(1, params.limit ?? 20));
    const skip = (page - 1) * limit;

    const qb = AppDataSource.getRepository(User).createQueryBuilder('user');

    const roleFilter = params.role ?? 'all';
    if (roleFilter === 'mentee') {
      qb.andWhere('user.role = :r', { r: USER_ROLE.MENTEE });
    } else if (roleFilter === 'mentor') {
      qb.andWhere('user.role = :r', { r: USER_ROLE.MENTOR });
    } else if (roleFilter === 'inactive') {
      qb.andWhere('user.isActive = :ia', { ia: false });
    } else if (roleFilter === 'incomplete') {
      qb.andWhere('user.isOnboardingComplete = :ioc', { ioc: false });
    }

    const onboardingFilter = params.onboarding ?? 'all';
    if (onboardingFilter === 'incomplete') {
      qb.andWhere('user.isOnboardingComplete = :onboardingIncomplete', {
        onboardingIncomplete: false,
      });
    } else if (onboardingFilter === 'complete') {
      qb.andWhere('user.isOnboardingComplete = :onboardingComplete', {
        onboardingComplete: true,
      });
    }

    if (params.subscription === 'paid') {
      // Looked up on its own (no join: users.id and user_subscriptions.userId differ in collation on prod)
      const payingIds = await payingUserIds();
      if (payingIds.length === 0) qb.andWhere('1 = 0');
      else qb.andWhere('user.id IN (:...payingIds)', { payingIds });
    }

    if (params.country) {
      qb.andWhere('user.country = :country', { country: params.country });
    }

    if (params.churchSearch?.trim()) {
      const c = `%${params.churchSearch.trim().replace(/[%_\\]/g, '')}%`;
      if (c.length > 2) {
        qb.andWhere(
          new Brackets((w) => {
            w.where(
              `user.id IN (SELECT userId FROM mentee_profiles WHERE churchName LIKE :c)`,
              { c }
            ).orWhere(
              `user.id IN (SELECT userId FROM mentor_profiles WHERE churchAffiliation LIKE :c)`,
              { c }
            );
          })
        );
      }
    }

    if (params.search?.trim()) {
      const term = `%${params.search.trim().replace(/[%_\\]/g, '')}%`;
      if (term.length > 2) {
        qb.andWhere(
          new Brackets((w) => {
            w.where('user.email LIKE :s', { s: term })
              .orWhere('user.firstName LIKE :s', { s: term })
              .orWhere('user.lastName LIKE :s', { s: term });
          })
        );
      }
    }

    const order = this.parseSort(params.sort);
    qb.orderBy(order.field, order.direction);

    const total = await qb.getCount();
    const rows = await qb.skip(skip).take(limit).getMany();

    const userIds = rows.map((u) => u.id);
    const subs =
      userIds.length === 0
        ? []
        : await AppDataSource.getRepository(UserSubscription)
            .createQueryBuilder('s')
            .where('s.userId IN (:...userIds)', { userIds })
            .getMany();
    const subByUserId = new Map(subs.map((s) => [s.userId, s]));

    const data = rows.map((u) => {
      const sub = subByUserId.get(u.id);
      return {
        id: u.id,
        email: u.email,
        firstName: u.firstName,
        lastName: u.lastName,
        country: u.country,
        role: u.role,
        accountStatus: u.accountStatus,
        isActive: u.isActive,
        isOnboardingComplete: u.isOnboardingComplete,
        mentorApprovalStatus: u.mentorApprovalStatus,
        createdAt: u.createdAt,
        lastOnboardingReminderEmailSentAt:
          u.lastOnboardingReminderEmailSentAt ?? null,
        onboardingReminderEmailsSent: u.onboardingReminderEmailsSent ?? null,
        subscriptionTier: sub?.tier ?? null,
        subscriptionStatus: sub?.status ?? null,
        entitlementKind: getEntitlementKind(sub ?? null),
      };
    });

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 0,
      },
    };
  }

  private parseSort(sort?: string): { field: string; direction: 'ASC' | 'DESC' } {
    const effectiveSort = sort ?? '-createdAt';
    const direction: 'ASC' | 'DESC' = effectiveSort.startsWith('-') ? 'DESC' : 'ASC';
    const key = effectiveSort.replace(/^-/, '') || 'createdAt';
    const map: Record<string, string> = {
      createdAt: 'user.createdAt',
      updatedAt: 'user.updatedAt',
      email: 'user.email',
    };
    return { field: map[key] || 'user.createdAt', direction };
  }

  async getUserDetail(userId: string) {
    if (!isUuid(userId)) {
      throw new AppError('Invalid user id', 400);
    }
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId },
    });
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const [discounts, sessions, bibleProgress, studyProgress, mentorshipRequest] =
      await Promise.all([
        AppDataSource.getRepository(UserDiscount).find({
          where: { userId },
          order: { createdAt: 'DESC' },
        }),
        // All sessions as mentee, with mentor info
        AppDataSource.getRepository(Session)
          .createQueryBuilder('s')
          .innerJoinAndSelect('s.mentor', 'mentor')
          .where('s.menteeId = :userId', { userId })
          .orderBy('s.scheduledAt', 'DESC')
          .take(20)
          .getMany(),
        // Bible reading progress
        AppDataSource.getRepository(BibleProgress).find({
          where: { userId },
          order: { createdAt: 'DESC' },
        }),
        // Study path progress
        AppDataSource.getRepository(StudyProgress).find({
          where: { userId },
          order: { lastStudiedAt: 'DESC' },
        }),
        // Current mentor via accepted mentorship request
        AppDataSource.getRepository(MentorshipRequest)
          .createQueryBuilder('mr')
          .innerJoinAndSelect('mr.mentor', 'mentor')
          .where('mr.menteeId = :userId', { userId })
          .andWhere('mr.status = :status', { status: MENTORSHIP_REQUEST_STATUS.ACCEPTED })
          .orderBy('mr.updatedAt', 'DESC')
          .getOne(),
      ]);

    let menteeProfile: MenteeProfile | null = null;
    let mentorProfile: MentorProfile | null = null;
    if (user.role === USER_ROLE.MENTEE) {
      menteeProfile = await AppDataSource.getRepository(MenteeProfile).findOne({
        where: { userId },
      });
    } else if (user.role === USER_ROLE.MENTOR) {
      mentorProfile = await AppDataSource.getRepository(MentorProfile).findOne({
        where: { userId },
      });
    }

    const { password: _p, ...safeUser } = user as User & { password?: string };
    const [subscription, sessionOutcomes, quiz] = await Promise.all([
      adminSubscriptionService.findForUser(userId),
      adminSessionService.getOutcomeMetrics({ menteeId: userId }),
      adminQuizService.getUserQuizActivity(userId),
    ]);

    const serializedSessions = sessions.map((s) => ({
      id: s.id,
      status: s.status,
      type: s.type,
      duration: s.duration,
      scheduledAt: s.scheduledAt,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      mentor: {
        id: s.mentor.id,
        firstName: s.mentor.firstName,
        lastName: s.mentor.lastName,
        email: s.mentor.email,
      },
    }));

    return {
      user: safeUser,
      menteeProfile,
      mentorProfile,
      currentMentor: mentorshipRequest
        ? {
            id: mentorshipRequest.mentor!.id,
            firstName: mentorshipRequest.mentor!.firstName,
            lastName: mentorshipRequest.mentor!.lastName,
            email: mentorshipRequest.mentor!.email,
          }
        : null,
      sessions: serializedSessions,
      sessionStats: {
        completed: sessionOutcomes.allTime.completed,
        noShow: sessionOutcomes.allTime.noShow,
        cancelled: sessionOutcomes.allTime.cancelled,
        scheduled: sessionOutcomes.allTime.scheduled,
        completionRatePct: sessionOutcomes.allTime.completionRatePct,
        noShowRatePct: sessionOutcomes.allTime.noShowRatePct,
        completionRate30dPct: sessionOutcomes.last30Days.completionRatePct,
        noShowRate30dPct: sessionOutcomes.last30Days.noShowRatePct,
        decidedOutcomes: sessionOutcomes.allTime.decidedOutcomes,
      },
      bibleProgress,
      studyProgress,
      discounts: discounts.map((d) => this.serializeDiscount(d)),
      subscription: subscription
        ? adminSubscriptionService.serialize(subscription)
        : null,
      subscriptionHistory: [] as unknown[],
      // Activity fields already on user
      activity: {
        lastActiveAt: user.lastActiveAt,
        currentStreak: user.currentStreak,
        longestStreak: user.longestStreak,
        lastStreakDate: user.lastStreakDate,
        monthlyStreakData: user.monthlyStreakData,
      },
      quiz,
      // Reports and blocks involving this person (Safety page)
      safety: await safetyService.adminUserSafety(userId),
    };
  }

  serializeDiscount(d: UserDiscount) {
    return {
      id: d.id,
      userId: d.userId,
      type: d.discountType,
      value: parseFloat(d.value),
      label: d.label,
      validFrom: d.validFrom,
      validUntil: d.validUntil,
      createdAt: d.createdAt,
      createdByAdminId: d.createdByAdminId,
    };
  }

  async addDiscount(
    userId: string,
    input: {
      type: 'percent' | 'fixed';
      value: number;
      label?: string;
      validFrom?: string;
      validUntil?: string | null;
    },
    adminUserId: string,
    ip?: string
  ) {
    if (!isUuid(userId)) {
      throw new AppError('Invalid user id', 400);
    }
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId },
    });
    if (!user) {
      throw new AppError('User not found', 404);
    }

    if (input.type === 'percent' && input.value > 100) {
      throw new AppError('Percent discount cannot exceed 100', 400);
    }

    const repo = AppDataSource.getRepository(UserDiscount);
    const row = repo.create({
      userId,
      discountType: input.type,
      value: String(input.value),
      label: input.label ?? null,
      validFrom: input.validFrom ? new Date(input.validFrom) : null,
      validUntil:
        input.validUntil === undefined ||
        input.validUntil === null ||
        input.validUntil === ''
          ? null
          : new Date(input.validUntil),
      createdByAdminId: adminUserId,
    });
    const saved = await repo.save(row);

    await adminAuditService.log({
      adminUserId,
      action: 'admin.user.discount.create',
      targetType: 'user',
      targetId: userId,
      metadata: { discountId: saved.id, type: input.type },
      ip: ip ?? null,
    });

    return this.serializeDiscount(saved);
  }

  async removeDiscount(
    userId: string,
    discountId: string,
    adminUserId: string,
    ip?: string
  ) {
    if (!isUuid(userId) || !isUuid(discountId)) {
      throw new AppError('Invalid id', 400);
    }
    const repo = AppDataSource.getRepository(UserDiscount);
    const row = await repo.findOne({ where: { id: discountId, userId } });
    if (!row) {
      throw new AppError('Discount not found', 404);
    }
    await repo.remove(row);

    await adminAuditService.log({
      adminUserId,
      action: 'admin.user.discount.delete',
      targetType: 'user',
      targetId: userId,
      metadata: { discountId },
      ip: ip ?? null,
    });

    return { deleted: true, id: discountId };
  }

  async sendEmailToUser(
    userId: string,
    input: { subject: string; message: string; actionUrl?: string; actionText?: string; attachmentPath?: string; attachmentName?: string },
    adminUserId: string,
    ip?: string
  ) {
    if (!isUuid(userId)) throw new AppError('Invalid user id', 400);
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId },
      select: ['id', 'email', 'firstName', 'isEmailVerified'],
    });
    if (!user) throw new AppError('User not found', 404);
    if (!user.isEmailVerified) throw new AppError('User email is not verified', 422);

    const attachments = input.attachmentPath && input.attachmentName 
      ? [{ filename: input.attachmentName, path: input.attachmentPath }]
      : undefined;

    await adminEmail().sendMentorApplicationStatusEmail({
      to: user.email,
      firstName: user.firstName || '',
      subject: input.subject,
      message: input.message,
      actionUrl: input.actionUrl,
      actionText: input.actionText,
      attachments,
    });

    if (input.attachmentPath) {
      setTimeout(() => {
        try {
          if (require('fs').existsSync(input.attachmentPath!)) {
            require('fs').unlinkSync(input.attachmentPath!);
          }
        } catch (e) {}
      }, 5000); // delete after a delay so nodemailer can read it or bullmq can serialize it
    }

    await adminAuditService.log({
      adminUserId,
      action: 'admin.user.email.send',
      targetType: 'user',
      targetId: userId,
      metadata: { subject: input.subject },
      ip: ip ?? null,
    });

    return { sent: true };
  }

  async broadcastEmail(
    input: {
      subject: string;
      message: string;
      actionUrl?: string;
      actionText?: string;
      role?: 'mentor' | 'mentee' | 'all';
      attachmentPath?: string;
      attachmentName?: string;
    },
    adminUserId: string,
    ip?: string
  ) {
    const qb = AppDataSource.getRepository(User)
      .createQueryBuilder('user')
      .select(['user.id', 'user.email', 'user.firstName'])
      .where('user.isEmailVerified = :v', { v: true });

    if (input.role === 'mentor') {
      qb.andWhere('user.role = :r', { r: USER_ROLE.MENTOR });
    } else if (input.role === 'mentee') {
      qb.andWhere('user.role = :r', { r: USER_ROLE.MENTEE });
    }

    const users = await qb.getMany();

    const attachments = input.attachmentPath && input.attachmentName 
      ? [{ filename: input.attachmentName, path: input.attachmentPath }]
      : undefined;

    let sent = 0;
    let failed = 0;
    for (const user of users) {
      try {
        await adminEmail().sendMentorApplicationStatusEmail({
          to: user.email,
          firstName: user.firstName || '',
          subject: input.subject,
          message: input.message,
          actionUrl: input.actionUrl,
          actionText: input.actionText,
          attachments,
        });
        sent++;
      } catch {
        failed++;
      }
    }

    await adminAuditService.log({
      adminUserId,
      action: 'admin.users.broadcast.email',
      targetType: 'platform',
      targetId: 'all',
      metadata: { subject: input.subject, role: input.role ?? 'all', sent, failed },
      ip: ip ?? null,
    });

    if (input.attachmentPath) {
      setTimeout(() => {
        try {
          if (require('fs').existsSync(input.attachmentPath!)) {
            require('fs').unlinkSync(input.attachmentPath!);
          }
        } catch (e) {}
      }, 5000);
    }

    return { total: users.length, sent, failed };
  }

  async bulkSendEmail(
    input: {
      userIds: string[];
      subject: string;
      message: string;
      actionUrl?: string;
      actionText?: string;
      attachmentPath?: string;
      attachmentName?: string;
    },
    adminUserId: string,
    ip?: string
  ) {
    if (!input.userIds.length) return { total: 0, sent: 0, failed: 0 };

    const users = await AppDataSource.getRepository(User)
      .createQueryBuilder('user')
      .select(['user.id', 'user.email', 'user.firstName'])
      .where('user.id IN (:...ids)', { ids: input.userIds })
      .andWhere('user.isEmailVerified = :v', { v: true })
      .getMany();

    const attachments = input.attachmentPath && input.attachmentName 
      ? [{ filename: input.attachmentName, path: input.attachmentPath }]
      : undefined;

    let sent = 0;
    let failed = 0;
    for (const user of users) {
      try {
        await adminEmail().sendMentorApplicationStatusEmail({
          to: user.email,
          firstName: user.firstName || '',
          subject: input.subject,
          message: input.message,
          actionUrl: input.actionUrl,
          actionText: input.actionText,
          attachments,
        });
        sent++;
      } catch {
        failed++;
      }
    }

    await adminAuditService.log({
      adminUserId,
      action: 'admin.users.bulk.email',
      targetType: 'user',
      targetId: 'multiple',
      metadata: { subject: input.subject, count: input.userIds.length, sent, failed },
      ip: ip ?? null,
    });

    if (input.attachmentPath) {
      setTimeout(() => {
        try {
          const fs = require('fs');
          if (fs.existsSync(input.attachmentPath!)) {
            fs.unlinkSync(input.attachmentPath!);
          }
        } catch (e) {}
      }, 5000);
    }

    return { total: users.length, sent, failed };
  }

  async updateAccountStatus(
    userId: string,
    status: string,
    adminUserId: string,
    ip?: string
  ) {
    if (!isUuid(userId)) throw new AppError('Invalid user id', 400);
    const allowed = ['active', 'suspended', 'deleted', 'blocked'] as const;
    if (!allowed.includes(status as (typeof allowed)[number])) {
      throw new AppError(
        'Invalid status. Use active, suspended, deleted, or blocked.',
        400
      );
    }

    const repo = AppDataSource.getRepository(User);
    const user = await repo.findOne({ where: { id: userId } });
    if (!user) throw new AppError('User not found', 404);

    const oldStatus = user.accountStatus;
    user.accountStatus = status as any;

    // Soft actions keep the row + history. Suspended/deleted/blocked cannot log in.
    if (status === 'active') {
      user.isActive = true;
    } else if (status === 'suspended' || status === 'deleted' || status === 'blocked') {
      user.isActive = false;
    }

    await repo.save(user);

    // Sign them out everywhere now: no new tokens, and live chat/call connections close
    if (status !== 'active') {
      await AppDataSource.getRepository(RefreshToken).delete({ userId });
      try {
        WebSocketService.getInstance()?.disconnectUser(userId);
      } catch (error) {
        logger.warn('Could not close live connections for a suspended user', { userId });
      }
    }

    await adminAuditService.log({
      adminUserId,
      action: 'admin.user.status.update',
      targetType: 'user',
      targetId: userId,
      metadata: { oldStatus, newStatus: status, soft: status !== 'active' },
      ip: ip ?? null,
    });

    return { success: true, accountStatus: status };
  }

  /**
   * Hard delete — permanently removes the user row (and cascaded relations).
   * Prefer suspend/deleted status when you need to keep history.
   */
  async deleteUser(
    userId: string,
    adminUserId: string,
    ip?: string
  ) {
    if (!isUuid(userId)) throw new AppError('Invalid user id', 400);
    const repo = AppDataSource.getRepository(User);
    const user = await repo.findOne({ where: { id: userId } });
    if (!user) throw new AppError('User not found', 404);

    const deletedEmail = user.email;
    try {
      await AppDataSource.getRepository(RefreshToken).delete({ userId });
    } catch {
      // ignore if refresh token table unavailable
    }
    await repo.remove(user);

    await adminAuditService.log({
      adminUserId,
      action: 'admin.user.delete.hard',
      targetType: 'user',
      targetId: userId,
      metadata: { deletedEmail, hardDelete: true },
      ip: ip ?? null,
    });

    return { success: true };
  }
}

export const adminUserService = new AdminUserService();
