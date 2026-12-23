/**
 * How long a person stays logged in on a phone (app Settings → Stay logged in).
 *
 * The app keeps a short access token (JWT_EXPIRES_IN, 1 day) and swaps it for a new one with a
 * refresh token. The refresh token carries the choice (`stay`) and when the person logged in
 * (`authAt`), so the server decides how long it lives:
 * - 'always': 60 days, renewed on every refresh, so only 60 days without opening the app logs out
 * - '30d' / '7d' / '1d': ends that long after logging in, however often the app is used
 */
export const STAY_LOGGED_IN_OPTIONS = ['always', '30d', '7d', '1d'] as const;
export type StayLoggedIn = (typeof STAY_LOGGED_IN_OPTIONS)[number];

export const DEFAULT_STAY_LOGGED_IN: StayLoggedIn = 'always';
const DAY = 86_400;
/** 'always' still ends after this many days without the app being opened */
export const ALWAYS_IDLE_DAYS = 60;

const FIXED_DAYS: Record<Exclude<StayLoggedIn, 'always'>, number> = { '30d': 30, '7d': 7, '1d': 1 };

export const isStayLoggedIn = (value: unknown): value is StayLoggedIn =>
  typeof value === 'string' && (STAY_LOGGED_IN_OPTIONS as readonly string[]).includes(value);

/**
 * Seconds the next refresh token should live, or null if the chosen time is already over.
 * All times are Unix seconds.
 */
export function refreshLifetimeSeconds(stay: StayLoggedIn, authAt: number, now: number): number | null {
  if (stay === 'always') return ALWAYS_IDLE_DAYS * DAY;
  const remaining = authAt + FIXED_DAYS[stay] * DAY - now;
  return remaining > 0 ? remaining : null;
}
