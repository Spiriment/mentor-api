import crypto from 'crypto';
import { In, IsNull } from 'typeorm';
import { AppDataSource } from '@/config/data-source';
import { logger } from '@/config/int-services';
import { Config } from '@/common';
import { User } from '@/database/entities/user.entity';
import { FamilyPlan } from '@/database/entities/familyPlan.entity';
import { FamilyMember } from '@/database/entities/familyMember.entity';
import { safeTimeZone } from '@/common/activityCalendar';
import {
  buildFamilyReport,
  daysInMonthOf,
  familyReportDueFor,
  localToday,
  monthKey,
  readDaysIn,
  type FamilyReport,
} from '@/common/familyReport';

/** Accounts that can't sign in get no email and aren't the owner of a live plan */
const LOCKED_OUT = ['suspended', 'deleted', 'blocked'];

type PlanWithOwner = FamilyPlan & { parent: User };

export type FamilyReportEmailSender = { sendFamilyReportEmail: (data: any) => Promise<void> };

/** The family reading report: shared from the app, and emailed to the owner on the last day of each month */
export class FamilyReportService {
  private plans = () => AppDataSource.getRepository(FamilyPlan);

  /** The plan's members still on it, with what the report needs from their accounts */
  private async membersOf(planId: string) {
    const members = await AppDataSource.getRepository(FamilyMember).find({
      where: { familyPlanId: planId, removedAt: IsNull() },
      select: ['id', 'userId', 'isParent', 'createdAt'],
      order: { createdAt: 'ASC' },
    });
    const users = members.length
      ? await AppDataSource.getRepository(User).find({
          where: { id: In(members.map((m) => m.userId)) },
          select: ['id', 'firstName', 'currentStreak', 'monthlyStreakData'],
        })
      : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    return members.filter((m) => byId.has(m.userId)).map((m) => ({ isParent: m.isParent, user: byId.get(m.userId)! }));
  }

  /**
   * The report for one month. While the month is running it covers the days so far (in the
   * owner's time zone); a finished month covers every day.
   */
  async buildForPlan(planId: string, ownerTimeZone: string | null | undefined, year?: number, month?: number, now = new Date()): Promise<FamilyReport> {
    const today = localToday(now, safeTimeZone(ownerTimeZone));
    const y = year ?? today.year;
    const m = month ?? today.month;
    const isCurrent = y === today.year && m === today.month;
    const daysSoFar = isCurrent ? today.day : daysInMonthOf(y, m);
    const members = await this.membersOf(planId);
    return buildFamilyReport({
      year: y,
      month: m,
      daysSoFar,
      members: members.map(({ isParent, user }) => ({
        firstName: user.firstName,
        isParent,
        readDays: readDaysIn(user.monthlyStreakData, y, m, daysSoFar),
        currentStreak: user.currentStreak ?? 0,
      })),
    });
  }

  // ─── Sending ────────────────────────────────────────────────────────────────

  /** Live plans with at least one other person on them, whose owner can get email */
  private async plansToReport(): Promise<PlanWithOwner[]> {
    const plans = (await this.plans().find({
      where: { status: 'active', reportEmailOptOut: false },
      relations: ['parent'],
    })) as PlanWithOwner[];
    const live = plans.filter(
      (p) => p.parent?.email && p.parent.isActive !== false && !LOCKED_OUT.includes(String(p.parent.accountStatus ?? '')),
    );
    if (!live.length) return [];
    const counts: Array<{ planId: string; n: string }> = await AppDataSource.getRepository(FamilyMember)
      .createQueryBuilder('m')
      .select('m.familyPlanId', 'planId')
      .addSelect('COUNT(*)', 'n')
      .where('m.familyPlanId IN (:...ids)', { ids: live.map((p) => p.id) })
      .andWhere('m.removedAt IS NULL')
      .groupBy('m.familyPlanId')
      .getRawMany();
    const size = new Map(counts.map((c) => [c.planId, Number(c.n)]));
    return live.filter((p) => (size.get(p.id) ?? 0) >= 2);
  }

  /**
   * Runs every hour: emails each owner whose local time is 6 PM or later on the last day of
   * the month (or the morning of the 1st, if that was missed), once per plan and month. The
   * month is claimed on the plan first and released again if sending fails.
   */
  async sendDueReports(emailService: FamilyReportEmailSender, now = new Date()) {
    let sent = 0;
    let failed = 0;
    for (const plan of await this.plansToReport()) {
      const due = familyReportDueFor(now, safeTimeZone(plan.parent.timezone));
      if (!due) continue;
      const key = monthKey(due.year, due.month);
      if (plan.lastReportMonth === key) continue;
      const previous = plan.lastReportMonth ?? null;
      try {
        const claim = await this.plans()
          .createQueryBuilder()
          .update(FamilyPlan)
          .set({ lastReportMonth: key })
          .where('id = :id', { id: plan.id })
          .andWhere('(lastReportMonth IS NULL OR lastReportMonth <> :key)', { key })
          .execute();
        if (!claim.affected) continue; // another process got there first
        try {
          const report = await this.buildForPlan(plan.id, plan.parent.timezone, due.year, due.month, now);
          await emailService.sendFamilyReportEmail(this.emailData(plan, report));
          sent++;
        } catch (error) {
          await this.plans().update({ id: plan.id }, { lastReportMonth: previous });
          throw error;
        }
      } catch (error) {
        failed++;
        logger.error(`Family report failed for plan ${plan.id}`, error instanceof Error ? error : new Error(String(error)));
      }
    }
    if (sent || failed) logger.info('Family reports sent', { sent, failed });
    return { sent, failed };
  }

  // ─── Unsubscribe ────────────────────────────────────────────────────────────

  private secret() {
    return process.env.JWT_SECRET || process.env.MARKETING_UNSUBSCRIBE_SECRET || 'spiriment-marketing';
  }

  /** Scoped to this email and this plan, so the link can't be reused for anything else */
  unsubscribeToken(planId: string) {
    return crypto.createHmac('sha256', this.secret()).update(`family-report:${planId}`).digest('hex');
  }

  unsubscribeUrl(planId: string) {
    const base = (Config.appUrl || process.env.API_BASE_URL || '').replace(/\/$/, '');
    return `${base}/api/reports/family/unsubscribe?p=${encodeURIComponent(planId)}&t=${this.unsubscribeToken(planId)}`;
  }

  async unsubscribe(planId: string, token: string): Promise<boolean> {
    const expected = this.unsubscribeToken(planId);
    if (!token || token.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) return false;
    const result = await this.plans().update({ id: planId }, { reportEmailOptOut: true });
    return !!result.affected;
  }

  // ─── Email ──────────────────────────────────────────────────────────────────

  /** Template data for family-report.hbs */
  emailData(plan: Pick<FamilyPlan, 'id' | 'name'> & { parent: Pick<User, 'email' | 'firstName'> }, r: FamilyReport) {
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const family = plan.name?.trim() || 'Your family';
    return {
      to: plan.parent.email,
      subject: `${family}'s ${r.monthName} in God's Word`,
      unsubscribeUrl: this.unsubscribeUrl(plan.id),
      preheader:
        r.familyDays > 0
          ? `Your family read on ${r.familyDays} of ${r.daysInMonth} days this month.`
          : `A fresh start for your family next month.`,
      name: plan.parent.firstName?.trim() || 'friend',
      family,
      r,
      headline: r.familyDays > 0 ? `Your family read on ${r.familyDays} of ${r.daysSoFar} days` : `A quiet ${r.monthName}`,
      togetherLine: r.togetherDays > 0 ? `Everyone read on ${plural(r.togetherDays, 'day')}` : null,
      topStreakLine: r.topStreak && r.topStreak.days > 1 ? `${r.topStreak.name} is on a ${r.topStreak.days}-day streak` : null,
      members: r.members.map((m) => ({
        ...m,
        daysLabel: `${m.daysRead} of ${r.daysSoFar} days`,
        // Bars as table cells: 0% still shows a sliver of track, never a zero-width cell
        filled: Math.max(0, Math.min(100, m.percent)),
        empty: 100 - Math.max(0, Math.min(100, m.percent)),
        streakLabel: m.currentStreak > 0 ? `${m.currentStreak}-day streak` : null,
      })),
    };
  }
}

export const familyReportService = new FamilyReportService();
