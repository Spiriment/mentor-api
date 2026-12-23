import { Brackets } from 'typeorm';
import { validate as isUuid } from 'uuid';
import { AppDataSource } from '@/config/data-source';
import { User } from '@/database/entities/user.entity';
import { MentorProfile } from '@/database/entities/mentorProfile.entity';
import { SessionReview } from '@/database/entities/sessionReview.entity';
import { Session, SESSION_STATUS } from '@/database/entities/session.entity';
import { MentorshipRequest, MENTORSHIP_REQUEST_STATUS } from '@/database/entities/mentorshipRequest.entity';
import {
  AppError,
  Logger,
  USER_ROLE,
  ACCOUNT_STATUS,
} from '@/common';
import { MentorProfileService } from './mentorProfile.service';
import { getAppNotificationService } from './appNotification.service';
import { AppNotificationType } from '@/database/entities/appNotification.entity';
import { EmailService } from '@/core/email.service';
import { pushNotificationService } from './pushNotification.service';
import { adminAuditService } from './adminAudit.service';
import { safetyService } from './safety.service';
import { adminSubscriptionService } from './adminSubscription.service';
import { adminSessionService } from './adminSession.service';
import { adminQuizService } from './adminQuiz.service';
import { mentorCapacityState } from './mentorCapacity.service';
import { APP_EMAIL_OPEN_ONBOARDING } from '@/common/constants/appEmailLinks';

const DEFAULT_PAGE = 1;
const MAX_LIMIT = 100;

let emailSingleton: EmailService | null = null;
function adminEmail(): EmailService {
  if (!emailSingleton) {
    emailSingleton = new EmailService(null);
  }
  return emailSingleton;
}

export class AdminMentorService {
  private logger = new Logger({
    service: 'admin-mentor-service',
    level: process.env.LOG_LEVEL || 'info',
  });

  private mentorProfileService = new MentorProfileService();

  async listMentors(params: {
    page?: number;
    limit?: number;
    sort?: string;
    search?: string;
    country?: string;
    accountStatus?: 'active' | 'suspended' | 'deleted' | 'all';
    approvedOnly?: boolean;
  }) {
    const page = Math.max(1, params.page ?? DEFAULT_PAGE);
    const limit = Math.min(MAX_LIMIT, Math.max(1, params.limit ?? 20));
    const skip = (page - 1) * limit;
    const approvedOnly = params.approvedOnly !== false;

    const qb = AppDataSource.getRepository(MentorProfile)
      .createQueryBuilder('mp')
      .innerJoinAndSelect('mp.user', 'user')
      .where('user.role = :role', { role: USER_ROLE.MENTOR });

    if (approvedOnly) {
      qb.andWhere('mp.isApproved = :ap', { ap: true });
      qb.andWhere('mp.isOnboardingComplete = :oc', { oc: true });
    }

    const st = params.accountStatus ?? 'all';
    if (st === 'active') {
      qb.andWhere('user.accountStatus = :as', { as: ACCOUNT_STATUS.ACTIVE });
      qb.andWhere('user.isActive = :ia', { ia: true });
    } else if (st === 'suspended') {
      qb.andWhere('user.accountStatus = :as', {
        as: ACCOUNT_STATUS.SUSPENDED,
      });
    } else if (st === 'deleted') {
      qb.andWhere('user.accountStatus = :as', {
        as: ACCOUNT_STATUS.DELETED,
      });
    }

    if (params.country) {
      qb.andWhere('user.country = :country', { country: params.country });
    }

    if (params.search?.trim()) {
      const term = `%${params.search.trim().replace(/[%_\\]/g, '')}%`;
      if (term.length > 2) {
        qb.andWhere(
          new Brackets((w) => {
            w.where('user.email LIKE :s', { s: term })
              .orWhere('user.firstName LIKE :s', { s: term })
              .orWhere('user.lastName LIKE :s', { s: term })
              .orWhere('mp.churchAffiliation LIKE :s', { s: term })
              .orWhere('mp.leadershipRoles LIKE :s', { s: term });
          })
        );
      }
    }

    const order = this.parseSort(params.sort);
    qb.orderBy(order.field, order.direction);

    const total = await qb.getCount();
    const rows = await qb.skip(skip).take(limit).getMany();

    const data = rows.map((mp) => ({
      userId: mp.userId,
      profileId: mp.id,
      user: {
        id: mp.user.id,
        email: mp.user.email,
        firstName: mp.user.firstName,
        lastName: mp.user.lastName,
        country: mp.user.country,
        accountStatus: mp.user.accountStatus,
        isActive: mp.user.isActive,
      },
      churchAffiliation: mp.churchAffiliation,
      isApproved: mp.isApproved,
      approvedAt: mp.approvedAt,
    }));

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
      updatedAt: 'mp.updatedAt',
      approvedAt: 'mp.approvedAt',
      email: 'user.email',
    };
    return { field: map[key] || 'user.createdAt', direction };
  }

  async getMentorDetail(userId: string) {
    if (!isUuid(userId)) {
      throw new AppError('Invalid user id', 400);
    }
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId, role: USER_ROLE.MENTOR },
    });
    if (!user) {
      throw new AppError('Mentor not found', 404);
    }

    const profile = await this.mentorProfileService.getProfile(userId);
    if (!profile) {
      throw new AppError('Mentor profile not found', 404);
    }

    const [sessionsCompleted, sessionsScheduled, recentSessions, menteeRequests, reviewRaw, subRow, outcomes, quiz] =
      await Promise.all([
        AppDataSource.getRepository(Session).count({
          where: { mentorId: userId, status: SESSION_STATUS.COMPLETED },
        }),
        AppDataSource.getRepository(Session).count({
          where: { mentorId: userId, status: SESSION_STATUS.SCHEDULED },
        }),
        // Last 20 sessions with mentee info
        AppDataSource.getRepository(Session)
          .createQueryBuilder('s')
          .innerJoinAndSelect('s.mentee', 'mentee')
          .where('s.mentorId = :userId', { userId })
          .orderBy('s.scheduledAt', 'DESC')
          .take(20)
          .getMany(),
        // Accepted mentees via mentorship requests
        AppDataSource.getRepository(MentorshipRequest)
          .createQueryBuilder('mr')
          .innerJoinAndSelect('mr.mentee', 'mentee')
          .where('mr.mentorId = :userId', { userId })
          .andWhere('mr.status = :status', { status: MENTORSHIP_REQUEST_STATUS.ACCEPTED })
          .orderBy('mr.updatedAt', 'DESC')
          .getMany(),
        // Ratings
        AppDataSource.getRepository(SessionReview)
          .createQueryBuilder('r')
          .select('AVG(r.rating)', 'avgRating')
          .addSelect('COUNT(r.id)', 'reviewCount')
          .addSelect(
            'SUM(CASE WHEN r.rating <= 2 THEN 1 ELSE 0 END)',
            'lowRatingCount'
          )
          .where('r.mentorId = :id', { id: userId })
          .getRawOne<{ avgRating: string | null; reviewCount: string; lowRatingCount: string | null }>(),
        adminSubscriptionService.findForUser(userId),
        adminSessionService.getOutcomeMetrics({ mentorId: userId }),
        adminQuizService.getUserQuizActivity(userId),
      ]);
    const capacity = await mentorCapacityState(userId);

    const reviewCount = reviewRaw?.reviewCount ? parseInt(reviewRaw.reviewCount, 10) : 0;
    const avgRating = reviewRaw?.avgRating != null ? parseFloat(reviewRaw.avgRating) : null;
    const lowRatingReviewsCount = reviewRaw?.lowRatingCount != null ? parseInt(reviewRaw.lowRatingCount, 10) : 0;

    const { password: _p, ...safeUser } = user as User & { password?: string };

    const serializedSessions = recentSessions.map((s) => ({
      id: s.id,
      status: s.status,
      type: s.type,
      duration: s.duration,
      scheduledAt: s.scheduledAt,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      mentee: {
        id: s.mentee.id,
        firstName: s.mentee.firstName,
        lastName: s.mentee.lastName,
        email: s.mentee.email,
        country: s.mentee.country,
      },
    }));

    const serializedMentees = menteeRequests.map((mr) => ({
      menteeId: mr.mentee!.id,
      firstName: mr.mentee!.firstName,
      lastName: mr.mentee!.lastName,
      email: mr.mentee!.email,
      country: mr.mentee!.country,
      accountStatus: mr.mentee!.accountStatus,
      lastActiveAt: mr.mentee!.lastActiveAt,
      acceptedAt: mr.respondedAt,
    }));

    const subscriptionCurrent = subRow
      ? adminSubscriptionService.serialize(subRow)
      : null;

    return {
      user: safeUser,
      profile,
      // Reports and blocks involving this person (Safety page)
      safety: await safetyService.adminUserSafety(userId),
      sessionStats: {
        completed: sessionsCompleted,
        scheduled: sessionsScheduled,
        noShow: outcomes.allTime.noShow,
        cancelled: outcomes.allTime.cancelled,
        completionRatePct: outcomes.allTime.completionRatePct,
        noShowRatePct: outcomes.allTime.noShowRatePct,
        completionRate30dPct: outcomes.last30Days.completionRatePct,
        noShowRate30dPct: outcomes.last30Days.noShowRatePct,
        decidedOutcomes: outcomes.allTime.decidedOutcomes,
      },
      sessions: serializedSessions,
      mentees: serializedMentees,
      // Mentee limit: null = no limit. activeMentees excludes deleted accounts.
      capacity,
      subscription: subscriptionCurrent,
      subscriptions: {
        current: subscriptionCurrent,
        currentTier: subRow?.tier ?? null,
        currentStatus: subRow?.status ?? null,
        history: [] as unknown[],
      },
      flags: {
        reviewCount,
        averageRating: avgRating,
        lowRatingReviewsCount,
      },
      agreement: {
        accepted: !!profile.agreementAcceptedAt,
        acceptedAt: profile.agreementAcceptedAt ?? null,
        version: profile.agreementVersion ?? null,
        eSignature: profile.eSignature ?? null,
      },
      activity: {
        lastActiveAt: user.lastActiveAt,
        currentStreak: user.currentStreak,
        longestStreak: user.longestStreak,
        lastStreakDate: user.lastStreakDate,
        monthlyStreakData: user.monthlyStreakData,
      },
      quiz,
    };
  }

  /** Admin sets (or clears, with null) a mentor's mentee limit */
  async updateMenteeCapacity(
    userId: string,
    menteeCapacity: number | null,
    adminUserId: string,
    ip?: string
  ) {
    if (!isUuid(userId)) {
      throw new AppError('Invalid user id', 400);
    }
    const repo = AppDataSource.getRepository(MentorProfile);
    const profile = await repo.findOne({ where: { userId } });
    if (!profile) {
      throw new AppError('Mentor profile not found', 404);
    }
    const previous = profile.menteeCapacity ?? null;
    await repo.update({ id: profile.id }, { menteeCapacity: menteeCapacity as any });

    await adminAuditService.log({
      adminUserId,
      action: 'admin.mentor.mentee_capacity',
      targetType: 'user',
      targetId: userId,
      ip: ip ?? null,
      metadata: { from: previous, to: menteeCapacity },
    });

    return { userId, capacity: await mentorCapacityState(userId) };
  }

  async updateMentorStatus(
    userId: string,
    action: 'suspend' | 'unsuspend' | 'remove',
    adminUserId: string,
    ip?: string
  ) {
    if (!isUuid(userId)) {
      throw new AppError('Invalid user id', 400);
    }
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId, role: USER_ROLE.MENTOR },
    });
    if (!user) {
      throw new AppError('Mentor not found', 404);
    }

    const repo = AppDataSource.getRepository(User);
    if (action === 'suspend') {
      await repo.update(userId, {
        accountStatus: ACCOUNT_STATUS.SUSPENDED,
        isActive: false,
      });
    } else if (action === 'unsuspend') {
      await repo.update(userId, {
        accountStatus: ACCOUNT_STATUS.ACTIVE,
        isActive: true,
      });
    } else {
      await repo.update(userId, {
        accountStatus: ACCOUNT_STATUS.DELETED,
        isActive: false,
      });
    }

    await adminAuditService.log({
      adminUserId,
      action: `admin.mentor.status.${action}`,
      targetType: 'user',
      targetId: userId,
      ip: ip ?? null,
    });

    const updated = await repo.findOne({ where: { id: userId } });
    return {
      userId,
      accountStatus: updated!.accountStatus,
      isActive: updated!.isActive,
    };
  }

  async sendMentorAdminMessage(
    userId: string,
    input: {
      title?: string;
      message: string;
      channels: ('in_app' | 'email' | 'push')[];
    },
    adminUserId: string,
    ip?: string
  ) {
    if (!isUuid(userId)) {
      throw new AppError('Invalid user id', 400);
    }
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId, role: USER_ROLE.MENTOR },
    });
    if (!user) {
      throw new AppError('Mentor not found', 404);
    }

    const title = input.title?.trim() || 'Message from Spiriment';
    const { message, channels } = input;

    if (channels.includes('in_app')) {
      try {
        await getAppNotificationService().createNotification({
          userId,
          type: AppNotificationType.SYSTEM,
          title,
          message,
          data: { type: 'admin_message', fromAdmin: true },
        });
      } catch (e) {
        this.logger.error('Admin mentor in-app message failed', e as Error);
      }
    }

    if (channels.includes('email') && user.email && user.isEmailVerified) {
      try {
        await adminEmail().sendMentorApplicationStatusEmail({
          to: user.email,
          firstName: user.firstName || '',
          subject: title,
          message,
          actionUrl: APP_EMAIL_OPEN_ONBOARDING,
          actionText: 'Open Spiriment',
        });
      } catch (e) {
        this.logger.error('Admin mentor email failed', e as Error);
      }
    }

    if (channels.includes('push') && user.pushToken) {
      await pushNotificationService.sendToUser({
        userId,
        pushToken: user.pushToken,
        title,
        body: message.slice(0, 200),
        data: { type: 'admin_message' },
      });
    }

    await adminAuditService.log({
      adminUserId,
      action: 'admin.mentor.message',
      targetType: 'user',
      targetId: userId,
      metadata: { channels },
      ip: ip ?? null,
    });

    return { sent: true, channels };
  }

  /** Reviews mentees left for this mentor, newest first, for moderation */
  async listMentorReviews(mentorId: string, params: { page?: number; limit?: number } = {}) {
    if (!isUuid(mentorId)) throw new AppError('Invalid user id', 400);
    const page = Math.max(1, Math.floor(Number(params.page) || 1));
    const limit = Math.min(50, Math.max(1, Math.floor(Number(params.limit) || 20)));
    const [rows, total] = await AppDataSource.getRepository(SessionReview)
      .createQueryBuilder('r')
      .leftJoin('r.mentee', 'mentee')
      .select([
        'r.id',
        'r.rating',
        'r.reviewText',
        'r.sessionSummary',
        'r.sessionId',
        'r.groupSessionId',
        'r.createdAt',
        'mentee.id',
        'mentee.firstName',
        'mentee.lastName',
      ])
      .where('r.mentorId = :mentorId', { mentorId })
      .orderBy('r.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      items: rows.map((r) => ({
        id: r.id,
        rating: r.rating,
        reviewText: r.reviewText ?? null,
        sessionSummary: r.sessionSummary ?? null,
        isGroupSession: !!r.groupSessionId,
        createdAt: r.createdAt,
        mentee: r.mentee
          ? {
              id: r.mentee.id,
              name: [r.mentee.firstName, r.mentee.lastName].filter(Boolean).join(' ') || 'Mentee',
            }
          : null,
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * Removes a review for good (abusive or fake ones). The mentor's rating is worked out from
   * the remaining reviews, so it updates by itself. The audit log keeps what was removed.
   */
  async deleteMentorReview(
    mentorId: string,
    reviewId: string,
    adminUserId: string,
    reason: string | undefined,
    ip?: string
  ) {
    if (!isUuid(mentorId) || !isUuid(reviewId)) throw new AppError('Invalid id', 400);
    const repo = AppDataSource.getRepository(SessionReview);
    const review = await repo.findOne({ where: { id: reviewId, mentorId } });
    if (!review) throw new AppError('Review not found', 404);

    await repo.delete({ id: reviewId, mentorId });
    await adminAuditService.log({
      adminUserId,
      action: 'admin.mentor.review.delete',
      targetType: 'user',
      targetId: mentorId,
      metadata: {
        reviewId,
        menteeId: review.menteeId,
        sessionId: review.sessionId ?? null,
        groupSessionId: review.groupSessionId ?? null,
        rating: review.rating,
        reviewText: review.reviewText ?? null,
        createdAt: review.createdAt,
        reason: reason?.trim() || null,
      },
      ip: ip ?? null,
    });
    return { deleted: true, reviewId };
  }
}

export const adminMentorService = new AdminMentorService();
