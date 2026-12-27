import { addDays } from 'date-fns';
import { StatusCodes } from 'http-status-codes';
import { planChangeBlock } from '@/common/subscription/planChange';
import { EntityManager } from 'typeorm';
import { AppDataSource } from '@/config/data-source';
import { User } from '@/database/entities/user.entity';
import { UserSubscription, SubscriptionTier, SubscriptionStatus } from '@/database/entities/userSubscription.entity';
import { PromoCode } from '@/database/entities/promoCode.entity';
import { PromoCodeRedemption } from '@/database/entities/promoCodeRedemption.entity';
import { AppError } from '@/common';
import { stripeService } from './stripe.service';
import { EmailService } from '@/core/email.service';
import { buildPricingPreview, discountCouponLabel, getSubscriptionDiscount } from '@/common/constants/subscriptionPricing';
import { APP_DEEP_LINK_CANCEL, APP_DEEP_LINK_SUCCESS } from '@/common/constants/appDeepLinks';
import { inferBillingIntervalFromMrr } from '@/common/constants/subscriptionMrr';
import { logger } from '@/config/int-services';
import { sameQuotaMonth } from '@/common/sessionQuota';
import { familyPlanService } from './familyPlan.service';
import { shouldIgnoreCrossProviderUpdate } from '@/common/subscription/crossProviderGuard';
import { ADMIN_GRANT_ENDED_NOTE } from '@/common/subscription/adminGrantEnd';
import {
  TRIAL_EXPIRED_NOTE,
  CANCEL_AT_PERIOD_END_NOTE,
  TRIAL_PREEMPTED_NOTE,
} from '@/common/constants/subscriptionNotes';

export { TRIAL_EXPIRED_NOTE, CANCEL_AT_PERIOD_END_NOTE, TRIAL_PREEMPTED_NOTE };

const TIER_RANK: Record<SubscriptionTier, number> = { free: 0, none: 0, basic: 1, pro: 2, premium: 3 };

function canUserStartFreeTrial(sub: UserSubscription | null | undefined): boolean {
  if (!sub) return true;
  return sub.notes === TRIAL_PREEMPTED_NOTE && TIER_RANK[sub.tier] === 0;
}
const SESSIONS_PER_MONTH: Record<SubscriptionTier, number> = { free: 0, none: 0, basic: 0, pro: 1, premium: 4 };
const TRIAL_DAYS = 7;
const GRACE_PERIOD_DAYS = 1;

const TIER_DISPLAY: Record<SubscriptionTier, string> = {
  free: 'Free',
  none: 'Free',
  basic: 'Basic',
  pro: 'Pro',
  premium: 'Premium',
};

const PAID_TIERS = new Set<SubscriptionTier>(['basic', 'pro', 'premium']);

function formatSubscriptionAccessUntil(expiresAt: Date | null | undefined): string {
  if (!expiresAt) return 'the end of your current billing period';
  return expiresAt.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export class SubscriptionService {
  private emailService: EmailService;

  constructor(emailService: EmailService) {
    this.emailService = emailService;
  }

  private get subRepo() {
    return AppDataSource.getRepository(UserSubscription);
  }

  private get promoRepo() {
    return AppDataSource.getRepository(PromoCode);
  }

  private get redemptionRepo() {
    return AppDataSource.getRepository(PromoCodeRedemption);
  }

  // ─── Trial ──────────────────────────────────────────────────────────────────

  async startTrialForUser(userId: string) {
    const existing = await this.subRepo.findOne({ where: { user: { id: userId } } });
    const hasUnusedPreemptedTrial = canUserStartFreeTrial(existing);
    if (existing && !hasUnusedPreemptedTrial) {
      if (existing.status === 'trialing') {
        throw new AppError('You are already on a free trial', StatusCodes.CONFLICT);
      }
      throw new AppError(
        'Free trial is not available for this account',
        StatusCodes.CONFLICT,
      );
    }

    if (existing) {
      existing.tier = 'premium';
      existing.status = 'trialing';
      existing.currency = 'EUR';
      existing.expiresAt = addDays(new Date(), TRIAL_DAYS);
      existing.mrrCents = null;
      existing.externalProvider = null;
      existing.externalRef = null;
      existing.notes = null;
      await this.subRepo.save(existing);
      return this.getSubscriptionForUser(userId);
    }

    const sub = this.subRepo.create({
      user: { id: userId } as User,
      tier: 'premium',
      status: 'trialing',
      currency: 'EUR',
      expiresAt: addDays(new Date(), TRIAL_DAYS),
      mrrCents: null,
    });
    await this.subRepo.save(sub);

    return this.getSubscriptionForUser(userId);
  }

  // ─── Read ────────────────────────────────────────────────────────────────────

  async getSubscriptionForUser(userId: string) {
    const sub = await this.subRepo.findOne({
      where: { user: { id: userId } },
      relations: ['user'],
    });

    const tier: SubscriptionTier = sub?.status === 'canceled' ? 'none' : (sub?.tier ?? 'none');
    const sessionsAllowed = SESSIONS_PER_MONTH[tier];
    const sessionsUsed = await this.countSessionsThisMonth(userId);

    const pricingPreview = sub?.user ? buildPricingPreview(sub.user) : null;
    const cancelAtPeriodEnd = sub?.notes === CANCEL_AT_PERIOD_END_NOTE;

    return {
      tier,
      status: sub?.status ?? 'none',
      isTrialing: sub?.status === 'trialing',
      trialEndsAt: sub?.status === 'trialing' ? sub.expiresAt : null,
      shouldShowTrialExpiredPrompt: sub?.notes === TRIAL_EXPIRED_NOTE,
      canStartTrial: canUserStartFreeTrial(sub),
      sessionsUsed,
      sessionsAllowed,
      sessionsRemaining: Math.max(0, sessionsAllowed - sessionsUsed),
      expiresAt: sub?.expiresAt ?? null,
      currentPeriodEnd: sub?.expiresAt ?? null,
      cancelAtPeriodEnd,
      billingInterval: sub?.billingInterval ?? null,
      currency: sub?.currency ?? 'EUR',
      externalRef: sub?.externalRef ?? null,
      externalProvider: sub?.externalProvider ?? null,
      pricingPreview,
    };
  }

  /**
   * The mentee's sessions in the calendar month containing `inMonthOf` (default: this month).
   * Bounded at both ends: it used to count everything from the 1st onwards, so a session booked
   * for next month used up this month's allowance (Pro has 1 a month).
   * Only sessions as the mentee count: the allowance is the mentee's (mentors aren't capped),
   * and counting hosted sessions showed mentors things like "5 of 4 used".
   */
  private async countSessionsThisMonth(
    userId: string,
    manager?: EntityManager,
    inMonthOf: Date = new Date(),
  ): Promise<number> {
    const startOfMonth = new Date(inMonthOf.getFullYear(), inMonthOf.getMonth(), 1);
    const startOfNextMonth = new Date(inMonthOf.getFullYear(), inMonthOf.getMonth() + 1, 1);

    const runQuery = manager
      ? manager.query.bind(manager)
      : AppDataSource.query.bind(AppDataSource);

    const result = await runQuery(
      `SELECT COUNT(*) as cnt FROM sessions
       WHERE menteeId = ?
         AND status IN ('completed','in_progress','scheduled','confirmed')
         AND scheduledAt >= ? AND scheduledAt < ?`,
      [userId, startOfMonth, startOfNextMonth],
    );
    return parseInt(result[0]?.cnt ?? '0', 10);
  }

  canAccessTier(userTier: SubscriptionTier, required: SubscriptionTier): boolean {
    return TIER_RANK[userTier] >= TIER_RANK[required];
  }

  /** `forSessionAt`: the new session's time; it counts against that month's allowance */
  async assertSessionQuotaAvailable(
    userId: string,
    manager?: EntityManager,
    forSessionAt?: Date,
  ): Promise<void> {
    const subRepo = manager ? manager.getRepository(UserSubscription) : this.subRepo;
    const sub = manager
      ? await subRepo.findOne({
          where: { user: { id: userId } },
          lock: { mode: 'pessimistic_write' },
        })
      : await subRepo.findOne({ where: { user: { id: userId } } });
    const tier: SubscriptionTier =
      sub && ['active', 'trialing', 'past_due'].includes(sub.status) ? sub.tier : 'none';
    const allowed = SESSIONS_PER_MONTH[tier];

    if (allowed === 0) {
      throw new AppError('Your plan does not include mentorship sessions', StatusCodes.FORBIDDEN);
    }

    const used = await this.countSessionsThisMonth(userId, manager, forSessionAt);
    if (used >= allowed) {
      throw new AppError(
        `Monthly session limit reached (${allowed} per month)`,
        StatusCodes.FORBIDDEN,
        'SESSION_QUOTA_EXCEEDED',
      );
    }
  }

  /**
   * A session moving to another calendar month needs room in that month's allowance: otherwise
   * rescheduling skipped the limit (move this month's session into a full month, book again).
   * Within the same month nothing changes, so nothing is checked.
   */
  async assertQuotaForMovedSession(
    menteeId: string,
    from: Date,
    to: Date,
    manager?: EntityManager,
  ): Promise<void> {
    if (sameQuotaMonth(from, to)) return;
    await this.assertSessionQuotaAvailable(menteeId, manager, to);
  }

  async completePromoRedemption(userId: string, promoCodeId: string): Promise<void> {
    const promoCode = await this.promoRepo.findOne({ where: { id: promoCodeId, isActive: true } });
    if (!promoCode) return;

    const redemption = await this.redemptionRepo.findOne({
      where: { user: { id: userId }, promoCode: { id: promoCodeId } },
    });

    if (redemption?.completedAt) return;

    if (promoCode.usageLimit !== null && promoCode.usedCount >= promoCode.usageLimit!) {
      return;
    }

    if (redemption) {
      redemption.completedAt = new Date();
      await this.redemptionRepo.save(redemption);
    } else {
      await this.redemptionRepo.save(
        this.redemptionRepo.create({
          promoCode,
          user: { id: userId } as User,
          redeemedAt: new Date(),
          completedAt: new Date(),
        }),
      );
    }

    await this.promoRepo.increment({ id: promoCode.id }, 'usedCount', 1);
  }

  // ─── Checkout ────────────────────────────────────────────────────────────────

  async assertCheckoutAllowed(userId: string): Promise<void> {
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId },
      select: ['id', 'orgPlanId'],
    });
    if (user?.orgPlanId) {
      throw new AppError(
        'Your subscription is billed through your church plan. Contact your church administrator.',
        StatusCodes.CONFLICT,
      );
    }

    const familyMember = await familyPlanService.findActiveMemberByUserId(userId);
    if (familyMember && !familyMember.isParent) {
      throw new AppError(
        'Your subscription is managed through a family plan.',
        StatusCodes.CONFLICT,
      );
    }

    const sub = await this.subRepo.findOne({ where: { user: { id: userId } } });
    if (!sub) return;

    if (sub.externalProvider === 'church_central') {
      throw new AppError(
        'Your subscription is billed through your church plan. Contact your church administrator.',
        StatusCodes.CONFLICT,
      );
    }

    const hasPaidTier = TIER_RANK[sub.tier] >= TIER_RANK.basic;
    const isBlockingStatus = ['active', 'past_due'].includes(sub.status);
    if (!hasPaidTier || !isBlockingStatus) return;

    const provider = sub.externalProvider ?? '';

    if (provider === 'revenuecat') {
      throw new AppError(
        'You already have an active App Store subscription. Manage it in the App Store before subscribing elsewhere.',
        StatusCodes.CONFLICT,
      );
    }
    if (provider === 'stripe_family') {
      const membership = await familyPlanService.findMostRecentMemberByUserId(userId);
      if (membership?.removedAt) {
        const until = sub.expiresAt ? new Date(sub.expiresAt).toLocaleDateString() : null;
        throw new AppError(
          until
            ? `You've been removed from the family plan, but you keep access until ${until}. You can subscribe on your own after that.`
            : "You've been removed from the family plan. Your access will continue until the current billing period ends, after which you can subscribe on your own.",
          StatusCodes.CONFLICT,
        );
      }
      throw new AppError(
        'Your subscription is managed through a family plan.',
        StatusCodes.CONFLICT,
      );
    }
    if (provider === 'internal_test') {
      throw new AppError('You already have an active subscription.', StatusCodes.CONFLICT);
    }
    if (provider === 'stripe') {
      throw new AppError(
        'You already have an active subscription. Use Manage Subscription to change your plan.',
        StatusCodes.CONFLICT,
      );
    }
  }

  async createCheckoutSession(user: User, tier: 'basic' | 'pro' | 'premium', interval: 'monthly' | 'annual' = 'monthly'): Promise<string> {
    await this.assertCheckoutAllowed(user.id);

    let couponId: string | undefined;

    const discount = getSubscriptionDiscount(user);
    if (discount.percent !== null) {
      couponId = await stripeService.getOrCreatePercentageCoupon(
        discount.percent,
        discountCouponLabel(discount.type, user.id),
      );
    }

    const url = await stripeService.createCheckoutSession({
      user,
      tier,
      interval,
      successUrl: APP_DEEP_LINK_SUCCESS,
      cancelUrl: APP_DEEP_LINK_CANCEL,
      couponId,
    });
    return url;
  }

  /**
   * Moves the member's own Stripe subscription up to a higher plan in place: Stripe credits the
   * unused part of the old plan and charges the difference now. Checkout refuses a second
   * subscription, so without this a Basic member could not upgrade from the app.
   * Downgrades stay in Manage Subscription (they take effect at renewal).
   */
  async changePlan(
    userId: string,
    tier: 'basic' | 'pro' | 'premium',
    interval: 'monthly' | 'annual',
  ): Promise<void> {
    const sub = await this.subRepo.findOne({ where: { user: { id: userId } } });
    const block = planChangeBlock(
      sub ? { ...sub, cancelAtPeriodEnd: sub.notes === CANCEL_AT_PERIOD_END_NOTE } : null,
      tier,
    );
    if (block === 'no_card_subscription' || !sub?.externalRef) {
      throw new AppError('There is no active card subscription to change.', StatusCodes.BAD_REQUEST);
    }
    if (block === 'ending') {
      throw new AppError(
        'Your plan is set to end. Resume it in Manage Subscription before changing plans.',
        StatusCodes.CONFLICT,
      );
    }
    if (block === 'not_an_upgrade') {
      throw new AppError(
        'To move to a lower plan, use Manage Subscription. The change applies at your next renewal.',
        StatusCodes.BAD_REQUEST,
      );
    }

    const { applied } = await stripeService.changeSubscriptionPrice(sub.externalRef, tier, interval, {
      chargeNow: true,
    });
    if (!applied) {
      throw new AppError(
        "The payment for the upgrade didn't go through, so your plan hasn't changed. Check your card in Manage Subscription and try again.",
        StatusCodes.PAYMENT_REQUIRED,
      );
    }

    // The webhook confirms this too; saving now shows the new plan straight away
    await this.upsertSubscription(userId, {
      tier,
      status: sub.status,
      externalProvider: sub.externalProvider,
      externalRef: sub.externalRef,
      expiresAt: sub.expiresAt,
      mrrCents: sub.mrrCents,
      billingInterval: interval,
      notes: sub.notes,
    });
  }

  async getBillingPortalUrl(user: User): Promise<string> {
    return stripeService.createBillingPortalSession(user, APP_DEEP_LINK_SUCCESS);
  }

  // ─── Cancel ──────────────────────────────────────────────────────────────────

  async cancelSubscription(userId: string): Promise<void> {
    const sub = await this.subRepo.findOne({ where: { user: { id: userId } } });
    if (!sub) throw new AppError('No active subscription found', 404);
    if (!sub.externalRef) throw new AppError('No Stripe subscription found', 400);
    if (sub.externalProvider !== 'stripe' && sub.externalProvider !== 'stripe_family') {
      throw new AppError('Cancel via the App Store for Apple subscriptions', 400);
    }

    await stripeService.cancelSubscriptionAtPeriodEnd(sub.externalRef);
    await this.upsertSubscription(userId, {
      tier: sub.tier,
      status: sub.status,
      externalProvider: sub.externalProvider,
      externalRef: sub.externalRef,
      expiresAt: sub.expiresAt,
      mrrCents: sub.mrrCents,
      billingInterval: sub.billingInterval,
      notes: CANCEL_AT_PERIOD_END_NOTE,
    });
  }

  // ─── Promo codes ─────────────────────────────────────────────────────────────

  async redeemPromoCode(user: User, code: string): Promise<{ checkoutUrl: string | null; bypassStripe: boolean; tier: string }> {
    const promoCode = await this.promoRepo.findOne({ where: { code, isActive: true } });

    if (!promoCode) throw new AppError('Invalid or expired promo code', 400);
    if (promoCode.expiresAt && promoCode.expiresAt < new Date()) {
      throw new AppError('This promo code has expired', 400);
    }
    if (promoCode.usageLimit !== null && promoCode.usedCount >= promoCode.usageLimit!) {
      throw new AppError('This promo code has reached its usage limit', 400);
    }

    const existingRedemption = await this.redemptionRepo.findOne({
      where: { user: { id: user.id } },
    });
    if (existingRedemption?.completedAt) {
      throw new AppError('You have already used a promo code', 400);
    }
    if (existingRedemption && !existingRedemption.completedAt) {
      const pendingHours =
        (Date.now() - new Date(existingRedemption.redeemedAt).getTime()) / (1000 * 60 * 60);
      if (pendingHours < 24) {
        throw new AppError(
          'You already have a pending promo checkout. Complete payment before trying again.',
          400,
        );
      }
      await this.redemptionRepo.remove(existingRedemption);
    }

    if (promoCode.type === 'internal_test') {
      // Bypass Stripe — grant Premium directly
      await this.upsertSubscription(user.id, {
        tier: promoCode.tier as SubscriptionTier,
        status: 'active',
        externalProvider: 'internal_test',
        externalRef: promoCode.code,
        notes: `Internal test code: ${promoCode.code}`,
      });

      await this.redemptionRepo.save(
        this.redemptionRepo.create({ promoCode, user, redeemedAt: new Date(), completedAt: new Date() })
      );
      await this.promoRepo.increment({ id: promoCode.id }, 'usedCount', 1);

      return { checkoutUrl: null, bypassStripe: true, tier: promoCode.tier };
    }

    // Ambassador — create Stripe coupon and return checkout URL
    await this.assertCheckoutAllowed(user.id);

    const couponId = await stripeService.getOrCreatePercentageCoupon(
      promoCode.discountPercent,
      `ambassador-${code}`,
    );
    const checkoutUrl = await stripeService.createCheckoutSession({
      user,
      tier: promoCode.tier as 'basic' | 'pro' | 'premium',
      successUrl: APP_DEEP_LINK_SUCCESS,
      cancelUrl: APP_DEEP_LINK_CANCEL,
      couponId,
      subscriptionMetadata: { promoCodeId: promoCode.id },
    });

    await this.redemptionRepo.save(
      this.redemptionRepo.create({
        promoCode,
        user,
        redeemedAt: new Date(),
        completedAt: null,
        stripeCouponId: couponId,
      }),
    );

    return { checkoutUrl, bypassStripe: false, tier: promoCode.tier };
  }

  // ─── Webhook sync ────────────────────────────────────────────────────────────

  async upsertSubscription(
    userId: string,
    data: {
      tier: SubscriptionTier;
      status: SubscriptionStatus;
      externalRef?: string | null;
      externalProvider?: string | null;
      mrrCents?: number | null;
      expiresAt?: Date | null;
      notes?: string | null;
      billingInterval?: 'monthly' | 'annual' | null;
      /** Test-environment purchase (sandbox / Stripe test mode); leave undefined to keep as is */
      isTest?: boolean;
    }
  ): Promise<boolean> {
    let sub = await this.subRepo.findOne({ where: { user: { id: userId } } });

    if (!sub) {
      sub = this.subRepo.create({
        user: { id: userId } as User,
        currency: 'EUR',
      });
    } else if (sub && shouldIgnoreCrossProviderUpdate(sub, data)) {
      logger.warn('Ignoring cross-provider subscription sync', {
        userId,
        existingProvider: sub.externalProvider,
        incomingProvider: data.externalProvider ?? null,
        existingTier: sub.tier,
        incomingTier: data.tier,
      });
      return false;
    }

    const previousStatus = sub.status;
    const previousTier = sub.tier;
    const previousNotes = sub.notes;

    sub.tier = data.tier;
    sub.status = data.status;
    if (data.externalRef !== undefined) sub.externalRef = data.externalRef;
    if (data.externalProvider !== undefined) sub.externalProvider = data.externalProvider;
    if (data.mrrCents !== undefined) sub.mrrCents = data.mrrCents;
    if (data.expiresAt !== undefined) sub.expiresAt = data.expiresAt;
    if (data.isTest !== undefined) sub.isTest = data.isTest;
    if (data.billingInterval !== undefined) {
      sub.billingInterval = data.billingInterval;
    } else if (
      data.mrrCents != null &&
      ['basic', 'pro', 'premium'].includes(data.tier)
    ) {
      const inferred = inferBillingIntervalFromMrr(data.tier as 'basic' | 'pro' | 'premium', data.mrrCents);
      if (inferred) sub.billingInterval = inferred;
    }
    if (data.notes !== undefined) {
      sub.notes = data.notes ?? null;
    } else if (
      ['basic', 'pro', 'premium'].includes(data.tier) &&
      (data.status === 'active' || data.status === 'trialing')
    ) {
      sub.notes = null;
    }

    if (data.status === 'past_due' && previousStatus !== 'past_due') {
      sub.pastDueAt = new Date();
    } else if (data.status === 'active' || data.status === 'trialing') {
      sub.pastDueAt = null;
    }

    await this.subRepo.save(sub);

    const becameCancelAtPeriodEnd =
      sub.notes === CANCEL_AT_PERIOD_END_NOTE &&
      previousNotes !== CANCEL_AT_PERIOD_END_NOTE;
    const endedPaidSubscription =
      PAID_TIERS.has(previousTier) &&
      sub.tier === 'free' &&
      sub.status === 'active';

    if (becameCancelAtPeriodEnd) {
      void this.notifySubscriptionCancelled(userId, sub).catch((err) => {
        logger.error(
          'Failed to send subscription cancellation email',
          err instanceof Error ? err : new Error(String(err)),
          { userId },
        );
      });
    }

    if (endedPaidSubscription) {
      void this.notifySubscriptionEnded(userId, previousTier).catch((err) => {
        logger.error(
          'Failed to send subscription ended email',
          err instanceof Error ? err : new Error(String(err)),
          { userId },
        );
      });
    }

    return true;
  }

  private async notifySubscriptionCancelled(
    userId: string,
    sub: UserSubscription,
  ): Promise<void> {
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId },
      select: ['id', 'email', 'firstName'],
    });
    if (!user?.email) return;

    await this.emailService.sendSubscriptionCancelledEmail({
      to: user.email,
      firstName: user.firstName?.trim() || 'there',
      tierLabel: TIER_DISPLAY[sub.tier] ?? sub.tier,
      accessUntilLabel: formatSubscriptionAccessUntil(sub.expiresAt),
    });
  }

  async notifySubscriptionEndedForUser(
    userId: string,
    previousTier: SubscriptionTier,
  ): Promise<void> {
    if (!PAID_TIERS.has(previousTier)) return;
    await this.notifySubscriptionEnded(userId, previousTier);
  }

  private async notifySubscriptionEnded(
    userId: string,
    previousTier: SubscriptionTier,
  ): Promise<void> {
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId },
      select: ['id', 'email', 'firstName'],
    });
    if (!user?.email) return;

    await this.emailService.sendSubscriptionEndedEmail({
      to: user.email,
      firstName: user.firstName?.trim() || 'there',
      tierLabel: TIER_DISPLAY[previousTier] ?? previousTier,
    });
  }

  async markPastDue(userId: string): Promise<void> {
    const sub = await this.subRepo.findOne({ where: { user: { id: userId } } });
    if (!sub || sub.status === 'past_due') return;

    await this.upsertSubscription(userId, {
      tier: sub.tier,
      status: 'past_due',
      externalProvider: sub.externalProvider,
      externalRef: sub.externalRef,
    });
  }

  async reactivateFromSuccessfulPayment(
    userId: string,
    options?: { mrrCents?: number | null; externalRef?: string | null },
  ): Promise<void> {
    const sub = await this.subRepo.findOne({ where: { user: { id: userId } } });
    if (!sub || sub.status !== 'past_due') return;

    await this.upsertSubscription(userId, {
      tier: sub.tier,
      status: 'active',
      externalProvider: sub.externalProvider ?? 'stripe',
      externalRef: options?.externalRef ?? sub.externalRef ?? undefined,
      mrrCents: options?.mrrCents ?? sub.mrrCents ?? undefined,
      billingInterval: sub.billingInterval ?? undefined,
      expiresAt: sub.expiresAt ?? undefined,
    });
  }

  // ─── Cron helpers ────────────────────────────────────────────────────────────

  async getExpiringTrials(daysFromNow: number): Promise<UserSubscription[]> {
    const target = addDays(new Date(), daysFromNow);
    const dayStart = new Date(target);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(target);
    dayEnd.setHours(23, 59, 59, 999);

    return this.subRepo
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.user', 'u')
      .where('s.status = :status', { status: 'trialing' })
      .andWhere('s.expiresAt BETWEEN :start AND :end', { start: dayStart, end: dayEnd })
      .getMany();
  }

  async convertExpiredTrials(): Promise<number> {
    const now = new Date();
    const result = await this.subRepo
      .createQueryBuilder()
      .update(UserSubscription)
      .set({
        tier: 'free',
        status: 'active',
        expiresAt: null,
        mrrCents: null,
        externalRef: null,
        externalProvider: null,
        notes: TRIAL_EXPIRED_NOTE,
      })
      .where('status = :status', { status: 'trialing' })
      .andWhere('expiresAt < :now', { now })
      .execute();

    return result.affected ?? 0;
  }

  /**
   * Premium granted from the admin with an end date stops on that date: the account goes back
   * to Free. Only admin grants (store and Stripe subscriptions end through their own webhooks);
   * grants without an end date are left alone.
   */
  async endExpiredAdminGrants(): Promise<string[]> {
    const now = new Date();
    const ended = await this.subRepo
      .createQueryBuilder('s')
      .select(['s.id', 's.userId'])
      .where('s.externalProvider = :admin', { admin: 'admin' })
      .andWhere('s.status = :active', { active: 'active' })
      .andWhere("s.tier != 'free' AND s.tier != 'none'")
      .andWhere('s.expiresAt IS NOT NULL AND s.expiresAt < :now', { now })
      .getMany();
    if (!ended.length) return [];

    await this.subRepo
      .createQueryBuilder()
      .update(UserSubscription)
      .set({
        tier: 'free',
        status: 'active',
        expiresAt: null,
        mrrCents: null,
        externalRef: null,
        externalProvider: null,
        billingInterval: null,
        notes: `${ADMIN_GRANT_ENDED_NOTE} ${now.toISOString().slice(0, 10)}`,
      })
      .where('id IN (:...ids)', { ids: ended.map((s) => s.id) })
      // Unchanged since it was read (an admin may have just extended it)
      .andWhere('externalProvider = :admin', { admin: 'admin' })
      .andWhere('expiresAt < :now', { now })
      .execute();
    return ended.map((s) => s.userId);
  }

  async acknowledgeTrialExpired(userId: string): Promise<void> {
    const sub = await this.subRepo.findOne({ where: { user: { id: userId } } });
    if (!sub || sub.notes !== TRIAL_EXPIRED_NOTE) return;

    sub.notes = null;
    await this.subRepo.save(sub);
  }

  async getPastDueSubscriptions(gracePeriodDays = GRACE_PERIOD_DAYS): Promise<UserSubscription[]> {
    const cutoff = addDays(new Date(), -gracePeriodDays);
    return this.subRepo
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.user', 'u')
      .where('s.status = :status', { status: 'past_due' })
      .andWhere('COALESCE(s.pastDueAt, s.updatedAt) < :cutoff', { cutoff })
      .andWhere('(s.externalProvider IS NULL OR s.externalProvider != :rc)', { rc: 'revenuecat' })
      .getMany();
  }

  async downgradeToFree(userId: string): Promise<void> {
    const sub = await this.subRepo.findOne({ where: { user: { id: userId } } });
    if (!sub) return;

    const externalRef = sub.externalRef;
    const externalProvider = sub.externalProvider;

    if (
      externalRef &&
      (externalProvider === 'stripe' || externalProvider === 'stripe_family')
    ) {
      try {
        await stripeService.cancelSubscription(externalRef);
      } catch (err) {
        logger.warn(
          `Failed to cancel Stripe subscription during grace downgrade: userId=${userId} ref=${externalRef}`,
        );
      }
    }

    if (externalProvider === 'stripe_family' && externalRef) {
      try {
        await familyPlanService.syncMemberSubscription(userId, externalRef, 'canceled');
      } catch (err) {
        logger.warn(
          `Failed to sync family member during grace downgrade: userId=${userId} ref=${externalRef}`,
        );
      }
    }

    await this.subRepo.update(
      { user: { id: userId } },
      {
        tier: 'free',
        status: 'active',
        mrrCents: null,
        externalRef: null,
        externalProvider: null,
        expiresAt: null,
        pastDueAt: null,
        billingInterval: null,
        notes: null,
      },
    );
  }

  async sendTrialReminderEmail(user: User, daysLeft: number): Promise<void> {
    const subject = daysLeft === 1
      ? 'Your Spiriment free trial ends tomorrow'
      : `Your Spiriment free trial ends in ${daysLeft} days`;

    const html = `
      <p>Hi ${user.firstName ?? 'there'},</p>
      <p>Your 7-day free trial of Spiriment Premium ends in <strong>${daysLeft} day${daysLeft === 1 ? '' : 's'}</strong>.</p>
      <p>After that, you'll return to <strong>Free access</strong> unless you subscribe to a paid plan. You won't be charged automatically.</p>
      <p>Open the app to choose Basic, Pro, or Premium if you'd like to keep premium features.</p>
      <p>— The Spiriment Team</p>
    `;

    await this.emailService.sendEmail({ to: user.email, subject, compiledContent: html });
  }

  async sendGracePeriodDowngradeEmail(user: User): Promise<void> {
    const html = `
      <p>Hi ${user.firstName ?? 'there'},</p>
      <p>We were unable to process your payment after ${GRACE_PERIOD_DAYS} days. Your account has returned to <strong>Free access</strong>.</p>
      <p>You can still read the Bible at no cost. Open the app and update your payment method to restore your paid plan.</p>
      <p>— The Spiriment Team</p>
    `;

    await this.emailService.sendEmail({
      to: user.email,
      subject: 'Your Spiriment subscription has been downgraded',
      compiledContent: html,
    });
  }
}
