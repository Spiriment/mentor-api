/** Note left on a subscription when an admin grant reaches its end date */
export const ADMIN_GRANT_ENDED_NOTE = 'Admin grant ended';

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * When an admin grant's access ends. The admin picks a day ("until May 31"), which means the
 * whole of that day: a bare date becomes 23:59:59 UTC on it, not midnight at its start.
 * Full timestamps are kept as given. Blank means no end. Throws on anything unreadable.
 */
export function grantEndsAt(input: string | null | undefined): Date | null {
  if (input === undefined || input === null || input.trim() === '') return null;
  const value = input.trim();
  const day = DATE_ONLY.exec(value);
  const date = day
    ? new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]), 23, 59, 59))
    : new Date(value);
  if (Number.isNaN(date.getTime()) || (day && date.getUTCDate() !== Number(day[3]))) {
    throw new Error(`Invalid end date: ${value}`);
  }
  return date;
}
