/**
 * "21 Days in the Word" (Jan 2027) done with friends: progress kept on the server so partners can
 * see each other's days, invite codes, and nudges. Pure rules here; the service does the storage.
 */
import { randomInt } from 'crypto';

/** Challenges the server knows. The app's 2027 challenge is 'word-2027'. */
export const CHALLENGE_IDS = ['word-2027'] as const;
export type ChallengeId = (typeof CHALLENGE_IDS)[number];
export const isChallengeId = (v: unknown): v is ChallengeId =>
  typeof v === 'string' && (CHALLENGE_IDS as readonly string[]).includes(v);

export const CHALLENGE_DAY_COUNT = 21;
/** Partners per person, so the list stays a small circle */
export const MAX_PARTNERS = 5;
/** One nudge per partner per day (a little under 24h, so the same evening time works daily) */
export const NUDGE_EVERY_MS = 20 * 60 * 60 * 1000;

/**
 * When joining and nudging are open, in UTC with a day's slack for every time zone:
 * the app shows the challenge from Dec 28 (teaser) to Jan 31.
 */
export const JOIN_OPEN = { from: Date.UTC(2026, 11, 27), to: Date.UTC(2027, 1, 2) };
export const NUDGE_OPEN = { from: Date.UTC(2026, 11, 31), to: Date.UTC(2027, 1, 2) };
export const isOpen = (window: { from: number; to: number }, now: Date = new Date()) =>
  now.getTime() >= window.from && now.getTime() < window.to;

/** Valid, unique, sorted day numbers 1–21 */
export function cleanDays(days: unknown): number[] {
  if (!Array.isArray(days)) return [];
  const set = new Set<number>();
  for (const d of days) {
    if (Number.isInteger(d) && d >= 1 && d <= CHALLENGE_DAY_COUNT) set.add(d);
  }
  return Array.from(set).sort((a, b) => a - b);
}

/** Days done on any phone count: progress only grows */
export const mergeDays = (a: unknown, b: unknown): number[] => cleanDays([...cleanDays(a), ...cleanDays(b)]);

/** No 0/O, 1/I/L, so a code read aloud or typed from a picture works */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;

export function makeCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** What someone typed → the stored form, or null if it can't be a code */
export function normalizeCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== CODE_LENGTH) return null;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return null;
  return code;
}

/** A pair is stored once, smaller id first */
export const orderPair = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

export const canNudge = (lastNudgedAt: Date | null | undefined, now: Date = new Date()) =>
  !lastNudgedAt || now.getTime() - new Date(lastNudgedAt).getTime() >= NUDGE_EVERY_MS;
