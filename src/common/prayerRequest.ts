/**
 * Prayer requests between a mentor and their mentee: the plain rules, kept apart from the
 * database so they can be tested on their own.
 */

export const PRAYER_TEXT_MAX = 500;
export const PRAYER_NOTE_MAX = 500;
/** New requests one person can share in a day, so a slip of the thumb can't flood the other person */
export const PRAYER_DAILY_LIMIT = 10;
/** How much of a request a push shows */
export const PRAYER_PUSH_PREVIEW = 120;

export type PrayerStatus = 'open' | 'answered';

/** Trims, joins runs of blank lines, and returns null when nothing is left or it's too long */
export function cleanPrayerText(input: unknown, max = PRAYER_TEXT_MAX): string | null {
  if (typeof input !== 'string') return null;
  const text = input
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text || text.length > max) return null;
  return text;
}

/** Optional note: empty means no note; too long is an error (null) */
export function cleanAnswerNote(input: unknown): { ok: true; note: string | null } | { ok: false } {
  if (input === undefined || input === null) return { ok: true, note: null };
  if (typeof input !== 'string') return { ok: false };
  if (!input.trim()) return { ok: true, note: null };
  const note = cleanPrayerText(input, PRAYER_NOTE_MAX);
  return note ? { ok: true, note } : { ok: false };
}

/** One line for a push: newlines become spaces, cut at a word with an ellipsis */
export function previewText(text: string, max = PRAYER_PUSH_PREVIEW): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export const prayerPush = {
  shared: (name: string, text: string) => ({
    title: `${name} shared a prayer request 🙏`,
    body: previewText(text),
  }),
  praying: (name: string, text: string) => ({
    title: `${name} is praying for you 🙏`,
    body: previewText(text),
  }),
  answered: (name: string, text: string, note: string | null) => ({
    title: `${name}'s prayer was answered 🎉`,
    body: previewText(note ? `${note} (${text})` : text),
  }),
};

/** Open first, then newest; answered ones newest answer first */
export function sortPrayers<T extends { status: string; createdAt: Date; answeredAt: Date | null }>(list: T[]): T[] {
  const t = (d: Date | null) => (d ? new Date(d).getTime() : 0);
  return [...list].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
    if (a.status === 'answered') return t(b.answeredAt) - t(a.answeredAt) || t(b.createdAt) - t(a.createdAt);
    return t(b.createdAt) - t(a.createdAt);
  });
}
