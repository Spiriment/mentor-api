import { formatInTimeZone } from 'date-fns-tz';
import type { ActivityMonth } from './activityCalendar';

/**
 * Monthly report: what someone did in a month, as one model shared by the email and the
 * in-app report. Pure helpers; MonthlyReportService loads the data.
 *
 * Reading days come from the streak record (any Bible reading), not only Study Path chapters,
 * which is all the old report counted.
 */

export const SEND_HOUR_LOCAL = 8;

/** Reading-streak badges (same ids, days and titles as the app's utils/readingStreakBadges) */
export const READING_BADGES = [
  { id: 'read_3', days: 3, title: 'First Light' },
  { id: 'read_7', days: 7, title: 'Daily Bread' },
  { id: 'read_14', days: 14, title: 'Rooted' },
  { id: 'read_30', days: 30, title: 'Lamp to My Feet' },
  { id: 'read_60', days: 60, title: 'Abiding' },
  { id: 'read_100', days: 100, title: 'Hundredfold' },
  { id: 'read_180', days: 180, title: 'Steadfast' },
  { id: 'read_365', days: 365, title: 'Planted by Streams' },
] as const;

/** Quiz badges (same ids and titles as the app's utils/achievements) */
export const QUIZ_BADGE_TITLES: Record<string, string> = {
  seeker: 'Seeker', perfect_score: 'Perfect', lightning: 'Lightning', overcomer: 'Overcomer',
  disciple: 'Disciple', faithful: 'Faithful', devoted: 'Devoted', apostle: 'Apostle',
  scholar: 'Scholar', scribe: 'Scribe', elder: 'Elder', on_fire: 'On Fire', unstoppable: 'Unstoppable',
  curious: 'Curious', committed: 'Committed', champion: 'Champion', streak_7: 'One Week Strong',
  streak_30: '30 Days of Growth', streak_100: '100-Day Champion', streak_365: 'Legendary Achievement',
};

export type Badge = { id: string; title: string };
export type LevelRef = { key: string; name: string; score: number };

export type MonthlyReport = {
  version: 1;
  year: number;
  month: number;
  monthName: string;
  kind: 'active' | 'quiet';
  activeDays: number;
  readingDays: number;
  longestRun: number;
  bestMonthSoFar: boolean;
  quizzes: { count: number; avgPercent: number | null };
  chaptersStudied: number;
  sessions: number;
  topBooks: string[];
  proficiency: { from: LevelRef; to: LevelRef; grew: boolean } | null;
  badges: Badge[];
  goal: { readingDays: number; text: string };
  calendar: ActivityMonth['days'];
  mentor: { sessionsHeld: number; menteesMet: number; avgRating: number | null; menteeReadingDays: number } | null;
};

const pad = (n: number) => String(n).padStart(2, '0');
export const monthKey = (year: number, month: number) => `${year}-${pad(month)}`;
export const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
export const monthNameOf = (month: number) =>
  ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][month - 1];

/**
 * When it's the 1st in `tz` from SEND_HOUR_LOCAL onwards, the month that just ended there;
 * otherwise null. (The old job used server time, US Eastern, at midnight UTC, which is still
 * the last day of the month there, so it reported the month before last.)
 */
export function reportDueFor(now: Date, tz: string): { year: number; month: number } | null {
  const [y, m, d, h] = formatInTimeZone(now, tz, 'yyyy-MM-dd-HH').split('-').map(Number);
  if (d !== 1 || h < SEND_HOUR_LOCAL) return null;
  return m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
}

/** Longest run of consecutive days in a list of days of one month */
export function longestRunInMonth(days: number[]): number {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  let prev = -1;
  for (const d of sorted) {
    run = d === prev + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}

/** Every reading day as an ISO date, from the streak record ({ 'YYYY-MM': [days] }) */
export function readingDates(monthly: Record<string, number[]> | null | undefined): string[] {
  const out: string[] = [];
  for (const [key, days] of Object.entries(monthly ?? {})) {
    if (!/^\d{4}-\d{2}$/.test(key) || !Array.isArray(days)) continue;
    for (const d of days) if (Number.isInteger(d) && d >= 1 && d <= 31) out.push(`${key}-${pad(d)}`);
  }
  return [...new Set(out)].sort();
}

/** Longest run of consecutive reading days up to and including `untilIso` */
export function longestRunUntil(dates: string[], untilIso: string): number {
  let best = 0;
  let run = 0;
  let prev: number | null = null;
  for (const iso of dates) {
    if (iso > untilIso) break;
    const t = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86_400_000;
    run = prev !== null && t === prev + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = t;
  }
  return best;
}

/** Reading badges first reached during the month (longest run before it vs by its end) */
export function readingBadgesEarned(dates: string[], year: number, month: number): Badge[] {
  const before = longestRunUntil(dates, `${monthKey(year, month)}-00`);
  const after = longestRunUntil(dates, `${monthKey(year, month)}-${pad(daysInMonth(year, month))}`);
  return READING_BADGES.filter((b) => before < b.days && after >= b.days).map(({ id, title }) => ({ id, title }));
}

/** Quiz badges whose earned date falls in [start, end) */
export function quizBadgesEarned(earned: Record<string, string> | null | undefined, start: Date, end: Date): Badge[] {
  return Object.entries(earned ?? {})
    .filter(([id, at]) => QUIZ_BADGE_TITLES[id] && !Number.isNaN(Date.parse(at)) && Date.parse(at) >= start.getTime() && Date.parse(at) < end.getTime())
    .sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]))
    .map(([id]) => ({ id, title: QUIZ_BADGE_TITLES[id] }));
}

/** Whether this month had more reading days than every earlier month on record */
export function isBestMonthSoFar(monthly: Record<string, number[]> | null | undefined, year: number, month: number): boolean {
  const key = monthKey(year, month);
  const count = (days: unknown) => (Array.isArray(days) ? new Set(days).size : 0);
  const mine = count(monthly?.[key]);
  if (mine === 0) return false;
  const earlier = Object.entries(monthly ?? {}).filter(([k]) => k < key);
  return earlier.length > 0 && earlier.every(([, days]) => count(days) < mine);
}

/** One reachable goal for next month: a little more than this month, never more than it has days */
export function goalFor(readingDays: number, nextYear: number, nextMonth: number): { readingDays: number; text: string } {
  const max = daysInMonth(nextYear, nextMonth);
  // Shown after "For <next month>:", so the text doesn't name the month again
  if (readingDays === 0) return { readingDays: 1, text: 'Read one chapter. It starts a new streak.' };
  const target = Math.min(max, readingDays + 2);
  // Already at (or past) next month's length, e.g. 30 days then February: every day is the goal
  if (target <= readingDays) return { readingDays: target, text: 'Read every day again.' };
  const more = target - readingDays;
  return { readingDays: target, text: `Aim for ${target} reading days, ${more} more than this month.` };
}

export function buildMonthlyReport(input: {
  year: number;
  month: number;
  activity: ActivityMonth;
  monthlyStreak: Record<string, number[]> | null | undefined;
  readingBadges: Badge[];
  quizBadges: Badge[];
  proficiency: { from: LevelRef; to: LevelRef } | null;
  topBooks: string[];
  mentor: MonthlyReport['mentor'];
}): MonthlyReport {
  const { year, month, activity } = input;
  const readDayNumbers = Object.entries(activity.days).filter(([, d]) => d.read).map(([k]) => Number(k));
  const readingDays = readDayNumbers.length;
  const scores = Object.values(activity.days).flatMap((d) => d.quizzes).filter((q) => q.total > 0);
  const avgPercent = scores.length
    ? Math.round((scores.reduce((sum, q) => sum + q.score / q.total, 0) / scores.length) * 100)
    : null;
  const mentorActive = !!input.mentor && input.mentor.sessionsHeld > 0;
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  const proficiency = input.proficiency
    ? { ...input.proficiency, grew: input.proficiency.to.key !== input.proficiency.from.key && input.proficiency.to.score > input.proficiency.from.score }
    : null;

  return {
    version: 1,
    year,
    month,
    monthName: monthNameOf(month),
    kind: activity.totals.activeDays > 0 || mentorActive ? 'active' : 'quiet',
    activeDays: activity.totals.activeDays,
    readingDays,
    longestRun: longestRunInMonth(readDayNumbers),
    bestMonthSoFar: isBestMonthSoFar(input.monthlyStreak, year, month),
    quizzes: { count: activity.totals.quizzes, avgPercent },
    chaptersStudied: activity.totals.chapters,
    sessions: activity.totals.sessions,
    topBooks: input.topBooks.slice(0, 3),
    proficiency,
    badges: [...input.readingBadges, ...input.quizBadges],
    goal: goalFor(readingDays, next.y, next.m),
    calendar: activity.days,
    mentor: input.mentor,
  };
}

/** Most-played/studied books of the month, most first */
export function topBooksOf(activity: ActivityMonth): string[] {
  const counts = new Map<string, number>();
  for (const day of Object.values(activity.days)) {
    for (const s of day.studies) counts.set(s.book, (counts.get(s.book) ?? 0) + 1);
    for (const q of day.quizzes) counts.set(q.book, (counts.get(q.book) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([b]) => b);
}
