import { formatInTimeZone } from 'date-fns-tz';

/**
 * The family reading report: how a family plan read the Bible in a month. The plan owner can
 * share it from the app any time (month so far), and gets it by email on the last day of the
 * month. Only first names and reading are shown: no plan tiers, prices or email addresses,
 * because the owner shares it with whoever they like.
 */

/** Emailed at this local hour (the owner's time zone) on the last day of the month */
export const FAMILY_REPORT_SEND_HOUR_LOCAL = 18;
/** If the server was down that evening, still send it on the 1st until this hour */
export const FAMILY_REPORT_CATCH_UP_UNTIL_HOUR = 12;
/** Used when a member has no first name on their account */
export const UNNAMED_MEMBER = 'Family member';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export type FamilyReportMemberInput = {
  firstName?: string | null;
  isParent: boolean;
  /** Day numbers (1-31) read in the month, from users.monthlyStreakData */
  readDays: number[];
  currentStreak: number;
};

export type FamilyReportMember = {
  name: string;
  isParent: boolean;
  daysRead: number;
  /** daysRead out of daysSoFar, 0-100 */
  percent: number;
  currentStreak: number;
};

export type FamilyReport = {
  year: number;
  month: number;
  monthName: string;
  daysInMonth: number;
  /** Days of the month the report covers: all of them for a past month, up to today otherwise */
  daysSoFar: number;
  /** True when the month isn't over yet */
  inProgress: boolean;
  members: FamilyReportMember[];
  /** Days at least one person in the family read */
  familyDays: number;
  /** Days everyone in the family read */
  togetherDays: number;
  /** The longest current streak in the family (null when nobody has one) */
  topStreak: { name: string; days: number } | null;
  encouragement: string;
  verse: { text: string; reference: string };
};

export const FAMILY_VERSE = { text: 'As for me and my house, we will serve the Lord.', reference: 'Joshua 24:15' };

export const monthKey = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;

export const daysInMonthOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

export function memberName(firstName: string | null | undefined): string {
  const name = (firstName ?? '').trim();
  return name || UNNAMED_MEMBER;
}

/** Day numbers in the month from the streak record ({ 'YYYY-MM': [days] }), deduplicated and in range */
export function readDaysIn(
  monthly: Record<string, number[]> | null | undefined,
  year: number,
  month: number,
  upToDay = 31,
): number[] {
  const days = monthly?.[monthKey(year, month)] ?? [];
  const max = Math.min(upToDay, daysInMonthOf(year, month));
  return [...new Set(days.map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= max).sort((a, b) => a - b);
}

function encouragementFor(familyDays: number, daysSoFar: number, inProgress: boolean): string {
  const share = daysSoFar ? familyDays / daysSoFar : 0;
  if (familyDays === 0) {
    return inProgress
      ? 'There’s still time this month. Pick one Psalm and read it together tonight.'
      : 'A new month is a fresh start. Pick one Psalm and read it together this week.';
  }
  if (share >= 0.8) {
    return inProgress
      ? 'What a start. Your family has been in God’s Word almost every day.'
      : 'What a month. Your family was in God’s Word almost every day.';
  }
  if (share >= 0.5) return 'Steady and faithful. Keep reading together.';
  return 'Every day in the Word counts. Try reading one chapter together this week.';
}

export function buildFamilyReport(input: {
  year: number;
  month: number;
  /** Days covered: the whole month, or today's day number while the month is running */
  daysSoFar: number;
  members: FamilyReportMemberInput[];
}): FamilyReport {
  const daysInMonth = daysInMonthOf(input.year, input.month);
  const daysSoFar = Math.max(1, Math.min(daysInMonth, Math.floor(input.daysSoFar)));
  // The owner first, then everyone else in the order they joined
  const ordered = [...input.members.filter((m) => m.isParent), ...input.members.filter((m) => !m.isParent)];
  const reads = ordered.map((m) => new Set(m.readDays.filter((d) => d >= 1 && d <= daysSoFar)));

  const members = ordered.map((m, i) => ({
    name: memberName(m.firstName),
    isParent: m.isParent,
    daysRead: reads[i].size,
    percent: Math.round((reads[i].size / daysSoFar) * 100),
    currentStreak: Math.max(0, Math.floor(Number(m.currentStreak) || 0)),
  }));

  let familyDays = 0;
  let togetherDays = 0;
  for (let d = 1; d <= daysSoFar; d++) {
    const readers = reads.filter((r) => r.has(d)).length;
    if (readers > 0) familyDays++;
    if (reads.length > 0 && readers === reads.length) togetherDays++;
  }

  const best = members.reduce<FamilyReportMember | null>((top, m) => (m.currentStreak > (top?.currentStreak ?? 0) ? m : top), null);
  const inProgress = daysSoFar < daysInMonth;

  return {
    year: input.year,
    month: input.month,
    monthName: MONTH_NAMES[input.month - 1],
    daysInMonth,
    daysSoFar,
    inProgress,
    members,
    familyDays,
    togetherDays,
    topStreak: best ? { name: best.name, days: best.currentStreak } : null,
    encouragement: encouragementFor(familyDays, daysSoFar, inProgress),
    verse: FAMILY_VERSE,
  };
}

/** Today's year, month and day number in a time zone */
export function localToday(now: Date, tz: string): { year: number; month: number; day: number } {
  const [year, month, day] = formatInTimeZone(now, tz, 'yyyy-MM-dd').split('-').map(Number);
  return { year, month, day };
}

/**
 * The month whose report is due now for an owner in `tz`: from 6 PM on the last day of the
 * month, or (catching up after downtime) on the 1st until noon for the month before.
 */
export function familyReportDueFor(now: Date, tz: string): { year: number; month: number } | null {
  const [y, m, d, h] = formatInTimeZone(now, tz, 'yyyy-MM-dd-HH').split('-').map(Number);
  if (d === daysInMonthOf(y, m) && h >= FAMILY_REPORT_SEND_HOUR_LOCAL) return { year: y, month: m };
  if (d === 1 && h < FAMILY_REPORT_CATCH_UP_UNTIL_HOUR) return m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
  return null;
}
