/**
 * Keeps the API from being put to sleep by the host.
 *
 * Production runs under LiteSpeed `lsnode`, which stops the app after 300 seconds without a
 * request ("lsnode: no request in 300 seconds, exit." in stderr.log). While it's asleep every
 * scheduled job is skipped (session reminders, streak/trial/invoice jobs) and the next user
 * waits for a cold start. The host only allows cron jobs every 5 minutes, which races the
 * 300-second limit, so the app pings its own public /health every minute instead. The request
 * goes through LiteSpeed like any other, which is what resets the idle timer.
 * The 5-minute cPanel cron stays as the backstop that wakes the app after a deploy.
 */
export const KEEP_AWAKE_INTERVAL_MS = 60_000;

/** The URL to ping, or null when keep-awake is off (anything but production, or disabled) */
export function keepAwakeUrl(env: Record<string, string | undefined>): string | null {
  if (env.KEEP_AWAKE === 'false') return null;
  if (env.NODE_ENV !== 'production') return null;
  const explicit = env.KEEP_AWAKE_URL?.trim();
  if (explicit) return explicit;
  const base = env.APP_URL?.trim().replace(/\/+$/, '');
  return base && /^https?:\/\//.test(base) ? `${base}/health` : null;
}

export function startKeepAwake(
  url: string | null,
  log: { info: (m: string) => void; warn: (m: string, meta?: Record<string, unknown>) => void },
): (() => void) | null {
  if (!url) return null;
  let failures = 0;
  const ping = async () => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'spiriment-keep-awake' } });
      if (failures > 0 && res.ok) log.info(`Keep-awake ping recovered after ${failures} failure(s)`);
      failures = res.ok ? 0 : failures + 1;
    } catch (error) {
      failures++;
      // Say so once, then every 30 minutes, not every minute
      if (failures === 1 || failures % 30 === 0) log.warn('Keep-awake ping failed', { url, failures, error: String(error) });
    }
  };
  const timer = setInterval(ping, KEEP_AWAKE_INTERVAL_MS);
  timer.unref(); // never holds the process open on shutdown
  log.info(`Keep-awake: pinging ${url} every ${KEEP_AWAKE_INTERVAL_MS / 1000}s`);
  return () => clearInterval(timer);
}
