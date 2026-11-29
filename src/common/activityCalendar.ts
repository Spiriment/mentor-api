import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

/**
 * Activity calendar: what someone did on each day of a month, in their own timezone.
 * Reading days come from the streak record; quizzes, Bible study and mentorship sessions from
 * their own tables. Pure helpers; ActivityService does the queries.
 */

export type QuizActivity = { book: string; level: number; score: number; total: number; at: Date };
export type StudyActivity = { book: string; chapter: number; at: Date };
export type SessionActivity = { id: string; withName: string; at: Date };

export type ActivityDay = {
  read: boolean;
  quizzes: Omit<QuizActivity, 'at'>[];
  studies: Omit<StudyActivity, 'at'>[];
  sessions: Omit<SessionActivity, 'at'>[];
};

export type ActivityMonth = {
  year: number;
  month: number; // 1-12
  timezone: string;
  /** Only days with something on them, keyed by day of month */
  days: Record<number, ActivityDay>;
  totals: { activeDays: number; readingDays: number; quizzes: number; chapters: number; sessions: number };
};

/** Detail lists are capped so one busy day can't make the response huge */
export const MAX_ITEMS_PER_DAY = 20;

export function safeTimeZone(tz: string | null | undefined): string {
  if (!tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

export function isValidMonth(year: number, month: number): boolean {
  return Number.isInteger(year) && Number.isInteger(month) && year >= 2020 && year <= 2100 && month >= 1 && month <= 12;
}

/** UTC instants covering the whole month in `tz` (start inclusive, end exclusive) */
export function monthRangeUtc(year: number, month: number, tz: string): { start: Date; end: Date } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return {
    start: fromZonedTime(`${year}-${pad(month)}-01T00:00:00`, tz),
    end: fromZonedTime(`${next.y}-${pad(next.m)}-01T00:00:00`, tz),
  };
}

/** Day of month of `at` in `tz`, or null when it falls outside year/month there */
export function localDayInMonth(at: Date, year: number, month: number, tz: string): number | null {
  const [y, m, d] = formatInTimeZone(at, tz, 'yyyy-MM-dd').split('-').map(Number);
  return y === year && m === month ? d : null;
}

export function buildActivityMonth(input: {
  year: number;
  month: number;
  timezone: string;
  readingDays: number[];
  quizzes: QuizActivity[];
  studies: StudyActivity[];
  sessions: SessionActivity[];
}): ActivityMonth {
  const { year, month } = input;
  const tz = safeTimeZone(input.timezone);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days: Record<number, ActivityDay> = {};
  const dayFor = (d: number) => (days[d] ??= { read: false, quizzes: [], studies: [], sessions: [] });
  const totals = { activeDays: 0, readingDays: 0, quizzes: 0, chapters: 0, sessions: 0 };

  for (const d of new Set(input.readingDays)) {
    if (!Number.isInteger(d) || d < 1 || d > daysInMonth) continue;
    dayFor(d).read = true;
    totals.readingDays++;
  }

  const place = <T extends { at: Date }>(items: T[], pick: (day: ActivityDay) => Omit<T, 'at'>[], count: keyof typeof totals) => {
    for (const item of [...items].sort((a, b) => a.at.getTime() - b.at.getTime())) {
      const d = localDayInMonth(item.at, year, month, tz);
      if (d === null) continue;
      totals[count]++;
      const list = pick(dayFor(d));
      if (list.length < MAX_ITEMS_PER_DAY) {
        const { at: _at, ...rest } = item;
        list.push(rest);
      }
    }
  };
  place(input.quizzes, (day) => day.quizzes, 'quizzes');
  place(input.studies, (day) => day.studies, 'chapters');
  place(input.sessions, (day) => day.sessions, 'sessions');

  totals.activeDays = Object.keys(days).length;
  return { year, month, timezone: tz, days, totals };
}
