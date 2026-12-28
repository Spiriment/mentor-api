/**
 * Birthday blessings: who has a birthday right now, in their own time zone.
 *
 * The job runs every hour and greets someone in the hour their own clock shows 8 AM, so each
 * person is greeted once, on the morning of their birthday. People born on 29 February are
 * greeted on 28 February in other years.
 */
import { displayFirstName } from './pushBroadcast';

export const BIRTHDAY_GREETING_HOUR = 8;

/** Month (1-12) and day from a birthday stored as a DATE ('YYYY-MM-DD') or a Date */
export function birthdayMonthDay(birthday: Date | string | null | undefined): { month: number; day: number } | null {
  if (!birthday) return null;
  let text: string;
  if (birthday instanceof Date) {
    if (Number.isNaN(birthday.getTime())) return null;
    // DATE columns come back as local midnight; read the parts in local time so the day doesn't shift
    text = `${birthday.getFullYear()}-${String(birthday.getMonth() + 1).padStart(2, '0')}-${String(birthday.getDate()).padStart(2, '0')}`;
  } else {
    text = String(birthday).slice(0, 10);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { month, day };
}

/** Year, month, day and hour on the person's own clock */
export function localParts(now: Date, timeZone: string): { year: number; month: number; day: number; hour: number } {
  let tz = timeZone || 'UTC';
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    tz = 'UTC';
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour') % 24 };
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** True when it's the person's birthday today on their own clock */
export function isBirthdayToday(birthday: Date | string | null | undefined, now: Date, timeZone: string): boolean {
  const b = birthdayMonthDay(birthday);
  if (!b) return false;
  const today = localParts(now, timeZone);
  if (b.month === 2 && b.day === 29 && !isLeapYear(today.year)) {
    return today.month === 2 && today.day === 28;
  }
  return today.month === b.month && today.day === b.day;
}

/** True in the one hour of their birthday when we greet them */
export function isBirthdayGreetingHour(birthday: Date | string | null | undefined, now: Date, timeZone: string): boolean {
  return isBirthdayToday(birthday, now, timeZone) && localParts(now, timeZone).hour === BIRTHDAY_GREETING_HOUR;
}

export function birthdayPush(firstName: string | null | undefined): { title: string; body: string } {
  return {
    title: `Happy birthday, ${displayFirstName(firstName)} 🎉`,
    body: 'May this new year of your life be full of His goodness. Open Spiriment, we have a little something for you.',
  };
}

/** To a mentor or mentee whose partner has a birthday today */
export function partnerBirthdayPush(birthdayFirstName: string | null | undefined): {
  title: string;
  body: string;
  draft: string;
} {
  const name = displayFirstName(birthdayFirstName, 'your friend');
  return {
    title: `It's ${name}'s birthday today 🎂`,
    body: `Send ${name} a word of blessing?`,
    draft: `Happy birthday, ${name}! 🎉 Praying God blesses you richly this year.`,
  };
}
