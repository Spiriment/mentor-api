import crypto from 'crypto';
import { Between, In, IsNull, LessThan } from 'typeorm';
import { AppDataSource } from '@/config/data-source';
import { logger } from '@/config/int-services';
import { Config } from '@/common';
import { User } from '@/database/entities/user.entity';
import { MonthlySummary } from '@/database/entities/monthlySummary.entity';
import { UserSubscription } from '@/database/entities/userSubscription.entity';
import { QuizStreak } from '@/database/entities/quizStreak.entity';
import { QuizAttempt } from '@/database/entities/quizAttempt.entity';
import { QuizBook } from '@/database/entities/quizBook.entity';
import { Session, SESSION_STATUS } from '@/database/entities/session.entity';
import { SessionReview } from '@/database/entities/sessionReview.entity';
import { monthRangeUtc, safeTimeZone } from '@/common/activityCalendar';
import { computeProficiency } from '@/common/quizProficiency';
import {
  buildMonthlyReport,
  monthKey,
  quizBadgesEarned,
  readingBadgesEarned,
  readingDates,
  reportDueFor,
  topBooksOf,
  type LevelRef,
  type MonthlyReport,
} from '@/common/monthlyReport';
import { activityService } from './activity.service';
import { MonthlySummaryService } from './monthlySummary.service';

const ACCESS_STATUSES = ['active', 'trialing', 'past_due'];
const REPORT_TIERS = ['basic', 'pro', 'premium'];

/** The monthly report (email + in-app), built from everything a member did in the month */
export class MonthlyReportService {
  private summaries = () => AppDataSource.getRepository(MonthlySummary);
  private legacy = new MonthlySummaryService();

  async buildReport(userId: string, year: number, month: number): Promise<MonthlyReport> {
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId },
      select: ['id', 'role', 'timezone', 'monthlyStreakData'],
    });
    if (!user) throw new Error('User not found');
    const tz = safeTimeZone(user.timezone);
    const { start, end } = monthRangeUtc(year, month, tz);

    const [activity, quizStreak, proficiency, mentor] = await Promise.all([
      activityService.getMonth(userId, year, month),
      AppDataSource.getRepository(QuizStreak).findOne({ where: { userId }, select: ['id', 'earnedAchievements'] }),
      this.proficiencyChange(userId, start, end),
      String(user.role) === 'mentor' ? this.mentorStats(userId, year, month, start, end) : Promise.resolve(null),
    ]);

    return buildMonthlyReport({
      year,
      month,
      activity,
      monthlyStreak: user.monthlyStreakData,
      readingBadges: readingBadgesEarned(readingDates(user.monthlyStreakData), year, month),
      quizBadges: quizBadgesEarned(quizStreak?.earnedAchievements, start, end),
      proficiency,
      topBooks: topBooksOf(activity),
      mentor,
    });
  }

  /** Proficiency at the start and end of the month (null when they've never played a quiz) */
  private async proficiencyChange(userId: string, start: Date, end: Date): Promise<{ from: LevelRef; to: LevelRef } | null> {
    const rows = await AppDataSource.getRepository(QuizAttempt).find({
      where: { userId, completedAt: LessThan(end) },
      select: { book: true, version: true, score: true, total: true, completedAt: true },
    });
    if (!rows.length) return null;
    const books = (await AppDataSource.getRepository(QuizBook).find({ where: { isActive: true }, select: { book: true } })).map((b) => b.book);
    const attempts = rows.map((a) => ({
      book: a.book,
      version: Number(a.version),
      score: Number(a.score),
      total: Number(a.total),
      completedAt: new Date(a.completedAt),
    }));
    const at = (when: Date): LevelRef => {
      const r = computeProficiency(attempts, books, when);
      return { key: r.level.key, name: r.level.name, score: r.score };
    };
    return { from: at(start), to: at(new Date(end.getTime() - 1)) };
  }

  private async mentorStats(mentorId: string, year: number, month: number, start: Date, end: Date) {
    const held = await AppDataSource.getRepository(Session).find({
      where: { mentorId, status: SESSION_STATUS.COMPLETED, scheduledAt: Between(start, new Date(end.getTime() - 1)) },
      select: ['id', 'menteeId'],
    });
    const menteeIds = [...new Set(held.map((s) => s.menteeId))];
    const reviews = await AppDataSource.getRepository(SessionReview).find({
      where: { mentorId, createdAt: Between(start, new Date(end.getTime() - 1)) },
      select: ['id', 'rating'],
    });
    const mentees = menteeIds.length
      ? await AppDataSource.getRepository(User).find({ where: { id: In(menteeIds) }, select: ['id', 'monthlyStreakData'] })
      : [];
    const key = monthKey(year, month);
    const menteeReadingDays = mentees.reduce((sum, m) => sum + new Set(m.monthlyStreakData?.[key] ?? []).size, 0);
    const ratings = reviews.map((r) => Number(r.rating)).filter((r) => r >= 1 && r <= 5);
    return {
      sessionsHeld: held.length,
      menteesMet: menteeIds.length,
      avgRating: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null,
      menteeReadingDays,
    };
  }

  /**
   * The month's summary row with a fresh report. The old columns are kept up to date too,
   * for app versions that still read them.
   */
  async refreshSummary(userId: string, year: number, month: number): Promise<MonthlySummary> {
    const summary = await this.legacy.generateMonthlySummary(userId, year, month);
    summary.report = await this.buildReport(userId, year, month);
    return this.summaries().save(summary);
  }

  /** For the app: past months that are already built aren't rebuilt; the current month is */
  async getForApp(userId: string, year: number, month: number): Promise<MonthlySummary> {
    const existing = await this.summaries().findOne({ where: { userId, year, month } });
    const now = new Date();
    const isPast = year < now.getUTCFullYear() || (year === now.getUTCFullYear() && month < now.getUTCMonth() + 1);
    if (existing?.report && isPast && existing.emailedAt) return existing;
    return this.refreshSummary(userId, year, month);
  }

  // ─── Sending ────────────────────────────────────────────────────────────────

  /** Whoever gets a report: members on Basic or above (or a trial), and approved mentors */
  private async recipients(): Promise<User[]> {
    const users = await AppDataSource.getRepository(User).find({
      where: { isActive: true, monthlyReportEmailOptOut: false },
      select: ['id', 'email', 'firstName', 'role', 'timezone', 'accountStatus', 'mentorApprovalStatus'],
    });
    const live = users.filter((u) => u.email && (!u.accountStatus || u.accountStatus === 'active'));
    const subs = await AppDataSource.getRepository(UserSubscription).find({
      where: { user: { id: In(live.map((u) => u.id)) } },
      relations: ['user'],
      select: { id: true, status: true, tier: true, user: { id: true } },
    });
    const access = new Set(
      subs
        .filter((s) => ACCESS_STATUSES.includes(s.status) && (s.status === 'trialing' || REPORT_TIERS.includes(s.tier)))
        .map((s) => s.user.id),
    );
    return live.filter((u) => access.has(u.id) || (String(u.role) === 'mentor' && String(u.mentorApprovalStatus) === 'approved'));
  }

  /**
   * Runs every hour: emails each recipient whose local time is now 8 AM or later on the 1st,
   * once per month (claimed by setting emailedAt first, released again if sending fails).
   */
  async sendDueReports(emailService: { sendMonthlyReportEmail: (data: any) => Promise<void> }, now = new Date()) {
    let sent = 0;
    let failed = 0;
    for (const user of await this.recipients()) {
      const due = reportDueFor(now, safeTimeZone(user.timezone));
      if (!due) continue;
      try {
        const existing = await this.summaries().findOne({ where: { userId: user.id, year: due.year, month: due.month }, select: ['id', 'emailedAt'] });
        if (existing?.emailedAt) continue;
        const summary = await this.refreshSummary(user.id, due.year, due.month);
        const claim = await this.summaries().update({ id: summary.id, emailedAt: IsNull() }, { emailedAt: new Date() });
        if (!claim.affected) continue; // another process got there first
        try {
          await emailService.sendMonthlyReportEmail(this.emailData(user, summary.report!));
          sent++;
        } catch (error) {
          await this.summaries().update({ id: summary.id }, { emailedAt: null });
          throw error;
        }
      } catch (error) {
        failed++;
        logger.error(`Monthly report failed for user ${user.id}`, error instanceof Error ? error : new Error(String(error)));
      }
    }
    if (sent || failed) logger.info('Monthly reports sent', { sent, failed });
  }

  // ─── Unsubscribe ────────────────────────────────────────────────────────────

  private secret() {
    return process.env.JWT_SECRET || process.env.MARKETING_UNSUBSCRIBE_SECRET || 'spiriment-marketing';
  }

  /** Scoped to this email and this user, so the link can't be reused for anything else */
  unsubscribeToken(userId: string) {
    return crypto.createHmac('sha256', this.secret()).update(`monthly-report:${userId}`).digest('hex');
  }

  unsubscribeUrl(userId: string) {
    const base = (Config.appUrl || process.env.API_BASE_URL || '').replace(/\/$/, '');
    return `${base}/api/reports/monthly/unsubscribe?u=${encodeURIComponent(userId)}&t=${this.unsubscribeToken(userId)}`;
  }

  async unsubscribe(userId: string, token: string): Promise<boolean> {
    const expected = this.unsubscribeToken(userId);
    if (!token || token.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) return false;
    const result = await AppDataSource.getRepository(User).update({ id: userId }, { monthlyReportEmailOptOut: true });
    return !!result.affected;
  }

  async getEmailEnabled(userId: string) {
    const user = await AppDataSource.getRepository(User).findOne({ where: { id: userId }, select: ['id', 'monthlyReportEmailOptOut'] });
    return !user?.monthlyReportEmailOptOut;
  }

  async setEmailEnabled(userId: string, enabled: boolean) {
    await AppDataSource.getRepository(User).update({ id: userId }, { monthlyReportEmailOptOut: !enabled });
    return enabled;
  }

  // ─── Email ──────────────────────────────────────────────────────────────────

  /** Template data for monthly-report.hbs */
  emailData(user: Pick<User, 'id' | 'email' | 'firstName' | 'role'>, r: MonthlyReport) {
    const firstWeekday = new Date(Date.UTC(r.year, r.month - 1, 1)).getUTCDay();
    const days = new Date(Date.UTC(r.year, r.month, 0)).getUTCDate();
    const cells: ({ day: number; read: boolean; dots: string[] } | null)[] = [
      ...Array(firstWeekday).fill(null),
      ...Array.from({ length: days }, (_, i) => {
        // Keys are day numbers; once saved as JSON they come back as strings
        const d = (r.calendar as Record<string, (typeof r.calendar)[number] | undefined>)[String(i + 1)];
        const dots = [
          d?.quizzes?.length ? '#E9B44C' : null,
          d?.studies?.length ? '#5B8DEF' : null,
          d?.sessions?.length ? '#A178DF' : null,
        ].filter(Boolean) as string[];
        return { day: i + 1, read: !!d?.read, dots };
      }),
    ];
    while (cells.length % 7) cells.push(null);
    const weeks = Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
    const isMentor = String(user.role) === 'mentor';
    const name = user.firstName || 'friend';
    const quiet = r.kind === 'quiet';
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
    // A mentor whose month was only sessions: lead with those, skip the empty calendar and zeros
    const mentorOnly =
      !quiet && isMentor && !!r.mentor && r.mentor.sessionsHeld > 0 && r.readingDays + r.quizzes.count + r.chaptersStudied === 0;
    const subject = quiet
      ? `A fresh start for ${nextMonthName(r.month)}`
      : isMentor && r.mentor && r.mentor.sessionsHeld > 0
        ? `Your ${r.monthName} as a mentor: ${r.mentor.sessionsHeld} session${r.mentor.sessionsHeld === 1 ? '' : 's'}`
        : `Your ${r.monthName} with Spiriment: ${r.activeDays} active day${r.activeDays === 1 ? '' : 's'}`;

    return {
      to: user.email,
      subject,
      unsubscribeUrl: this.unsubscribeUrl(user.id),
      name,
      quiet,
      isMentor,
      r,
      weeks,
      preheader: quiet
        ? 'Five minutes with a Psalm starts a new streak.'
        : `${r.readingDays} reading day${r.readingDays === 1 ? '' : 's'}, ${r.quizzes.count} quiz${r.quizzes.count === 1 ? '' : 'zes'}, ${r.chaptersStudied} chapter${r.chaptersStudied === 1 ? '' : 's'} studied.`,
      mentorOnly,
      headline: mentorOnly
        ? `${name}, you held ${plural(r.mentor!.sessionsHeld, 'session')} in ${r.monthName}`
        : `${name}, you showed up on ${plural(r.activeDays, 'day')} in ${r.monthName}`,
      subline: [r.bestMonthSoFar ? 'Your best month so far' : null, r.longestRun > 1 ? `${r.longestRun}-day longest run` : null].filter(Boolean).join(' · '),
      quizLabel: r.quizzes.avgPercent !== null ? `quiz${r.quizzes.count === 1 ? '' : 'zes'} · ${r.quizzes.avgPercent}%` : `quiz${r.quizzes.count === 1 ? '' : 'zes'}`,
      readingLabel: `reading day${r.readingDays === 1 ? '' : 's'}`,
      chaptersLabel: `chapter${r.chaptersStudied === 1 ? '' : 's'} studied`,
      sessionLine:
        r.sessions > 0 && !isMentor ? `${r.sessions} mentorship session${r.sessions === 1 ? '' : 's'}` : null,
      topBooksLine: r.topBooks.length ? `Most studied: ${r.topBooks.join(', ')}` : null,
      nextMonth: nextMonthName(r.month),
      proficiencyTitle: r.proficiency
        ? r.proficiency.grew ? `You grew to ${r.proficiency.to.name}` : `Scripture Proficiency: ${r.proficiency.to.name}`
        : null,
      proficiencyDetail: r.proficiency
        ? r.proficiency.grew || r.proficiency.to.score !== r.proficiency.from.score
          ? `Score ${r.proficiency.from.score} → ${r.proficiency.to.score}`
          : `Score ${r.proficiency.to.score}`
        : null,
      badgeLines: r.badges.map((b) => b.title),
      mentorLine:
        isMentor && r.mentor
          ? {
              stats: [
                `${plural(r.mentor.sessionsHeld, 'session')} held`,
                `${plural(r.mentor.menteesMet, 'mentee')} met`,
                r.mentor.avgRating !== null ? `${r.mentor.avgRating.toFixed(1)} average rating` : null,
              ].filter(Boolean).join(' · '),
              menteeReading: r.mentor.menteeReadingDays > 0
                ? `Your mentees read on ${plural(r.mentor.menteeReadingDays, 'day')} between them.`
                : null,
            }
          : null,
      hasMoments: !!(r.proficiency || r.badges.length || (r.sessions > 0 && !isMentor) || r.topBooks.length),
    };
  }
}

function nextMonthName(month: number) {
  return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][month % 12];
}

export const monthlyReportService = new MonthlyReportService();
