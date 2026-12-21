/** Admin push broadcasts: who gets them, where a tap goes, and per-person wording. */

export const PUSH_AUDIENCES = ['all', 'mentors', 'mentees'] as const;
export type PushAudience = (typeof PUSH_AUDIENCES)[number];

/**
 * Where tapping the push opens the app. Only screens the app already routes to from a push
 * (navigationService.handleNotificationNavigation), so no app update is needed:
 * an unknown type opens Notifications.
 */
export const PUSH_DESTINATIONS = {
  notifications: { type: 'system', label: 'Notifications' },
  bible: { type: 'reengagement', label: 'Bible reading' },
  streak: { type: 'streak_reminder', label: 'Streak' },
  /**
   * The app's store page, to ask for a rating. Uses the existing "update available" type, which
   * every app version opens in the store; versions with review support (Dec 2026 OTA) see
   * review: true and open the write-a-review screen on iPhone.
   */
  review: { type: 'app_update', label: 'Rate the app' },
  /**
   * The Christmas countdown screen (Dec 2026). Needs the Dec 2026 countdown OTA; older app
   * versions don't know the type and open Notifications instead.
   */
  christmas: { type: 'christmas_countdown', label: 'Christmas countdown' },
  /**
   * The "21 Days in the Word" challenge screen (Jan 2027). Needs the challenge OTA; older app
   * versions don't know the type and open Notifications instead.
   */
  challenge: { type: 'word_challenge', label: '21 Days in the Word' },
} as const;
export type PushDestination = keyof typeof PUSH_DESTINATIONS;

/** iOS shows about this much of a title on the lock screen; longer is cut off */
export const MAX_PUSH_TITLE = 65;
/** Kept short enough to read in a banner (iOS shows ~4 lines) */
export const MAX_PUSH_BODY = 240;
/** Test pushes go to at most this many accounts */
export const MAX_TEST_RECIPIENTS = 5;
export const DEFAULT_NAME_FALLBACK = 'friend';

const FIRST_NAME = /\{\s*first\s*_?\s*name\s*\}/gi;

export const usesFirstName = (text: string) => new RegExp(FIRST_NAME.source, 'i').test(text);

/** Not real names: accounts saved as "New", "User", "New Mentee" and the like get the fallback */
const PLACEHOLDER_NAME = /^(new|(new\s+)?(user|mentee|mentor))$/i;

/** The name as people go by it: first word of firstName, or the fallback ("friend") */
export function displayFirstName(firstName: string | null | undefined, fallback = DEFAULT_NAME_FALLBACK): string {
  const full = (firstName ?? '').trim();
  const first = PLACEHOLDER_NAME.test(full) ? '' : full.split(/\s+/)[0] ?? '';
  return first || fallback.trim() || DEFAULT_NAME_FALLBACK;
}

/**
 * Fills in {firstName} for one person. The fallback is used for accounts with no name; when it
 * starts the text it is capitalised ("Friend, we're back").
 */
export function personalize(text: string, firstName: string | null | undefined, fallback = DEFAULT_NAME_FALLBACK): string {
  const name = displayFirstName(firstName, fallback);
  return text
    .replace(FIRST_NAME, (_m, offset: number) => {
      const atStart = text.slice(0, offset).trim() === '';
      return atStart ? name.charAt(0).toUpperCase() + name.slice(1) : name;
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export const audienceRoles = (audience: PushAudience): Array<'mentor' | 'mentee'> =>
  audience === 'mentors' ? ['mentor'] : audience === 'mentees' ? ['mentee'] : ['mentor', 'mentee'];

/**
 * Whether someone who picked notification categories gets this one. No category on the
 * broadcast, or no preferences saved, means yes (same as before).
 */
export function wantsCategory(preferences: string[] | null | undefined, category?: string | null): boolean {
  if (!category) return true;
  if (!Array.isArray(preferences)) return true;
  return preferences.includes(category);
}
