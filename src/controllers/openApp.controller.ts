import { Request, Response } from 'express';
import { referralService } from '@/services/referral.service';
import { logger } from '@/config/int-services';
import {
  ANDROID_PLAY_STORE_URL,
  IOS_APP_STORE_URL,
  normalizeAppDeepPath,
} from '@/common/constants/appEmailLinks';

const ALLOWED_PREFIXES = [
  'onboarding',
  'home',
  'profile',
  'sessions',
  'mentors',
  'notifications',
  'schedule',
  'reports',
  'chat',
  'browse-mentors',
  'group-sessions',
  'subscription',
  // Bible book list, or one chapter (bible/John/3): monthly email and shared verse pictures
  'bible',
  // 21 Days in the Word, and invite links to do it with a friend (challenge/join/CODE)
  'challenge',
];

function isAllowedAppPath(path: string): boolean {
  if (!path || path.length > 256) return false;
  if (/[<>"']/.test(path)) return false;
  return ALLOWED_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A referral code as mentors share it (referral.service: 8 letters and digits); null if it can't be one */
function normalizeRefCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.length >= 4 && code.length <= 16 ? code : null;
}

/**
 * GET /open-app?to=onboarding — email-safe redirect into the Spiriment app.
 * GET /open-app?ref=CODE — a mentor's invite link: shows who invited them and the code to enter
 * at sign-up (an app store can't carry it into the app), and doesn't jump to the store on its own.
 */
export async function openAppHandler(req: Request, res: Response): Promise<void> {
  const refCode = normalizeRefCode(req.query.ref);
  if (refCode) {
    let inviterFirstName: string | null = null;
    let valid = false;
    try {
      const referrer = await referralService.findReferrer(refCode);
      valid = !!referrer;
      inviterFirstName = referrer?.firstName?.trim() || null;
    } catch (error) {
      logger.error('Invite page: referral lookup failed', error instanceof Error ? error : new Error(String(error)));
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(invitePageHtml(valid ? refCode : null, inviterFirstName));
    return;
  }

  const raw = typeof req.query.to === 'string' ? req.query.to : 'onboarding';
  const appPath = normalizeAppDeepPath(raw);
  const safePath = isAllowedAppPath(appPath) ? appPath : 'onboarding';
  const deepLink = `spiriment://${safePath}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Open Spiriment</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #F4F7F3; color: #162419; margin: 0; padding: 32px 20px;
      text-align: center; }
    .card { max-width: 420px; margin: 0 auto; background: #fff; border-radius: 16px;
      padding: 32px 24px; box-shadow: 0 4px 24px rgba(22,36,25,.08); }
    h1 { font-size: 22px; color: #3A5A40; margin: 0 0 12px; }
    p { font-size: 15px; line-height: 1.6; color: #35502F; margin: 0 0 20px; }
    a.btn { display: inline-block; background: #3A5A40; color: #fff !important;
      text-decoration: none; padding: 14px 28px; border-radius: 999px;
      font-weight: 600; font-size: 15px; margin: 6px; }
    a.secondary { background: transparent; color: #3A5A40 !important; border: 1.5px solid #3A5A40; }
    .stores { margin-top: 20px; font-size: 13px; }
    .stores a { color: #3A5A40; }
  </style>
  <script>
    (function () {
      var deepLink = ${JSON.stringify(deepLink)};
      var iosStore = ${JSON.stringify(IOS_APP_STORE_URL)};
      var androidStore = ${JSON.stringify(ANDROID_PLAY_STORE_URL)};
      var ua = navigator.userAgent || '';
      var isIOS = /iPhone|iPad|iPod/i.test(ua);
      var isAndroid = /Android/i.test(ua);
      var storeUrl = isIOS ? iosStore : isAndroid ? androidStore : iosStore;

      function openApp() {
        window.location.href = deepLink;
        setTimeout(function () {
          window.location.href = storeUrl;
        }, 1800);
      }

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', openApp);
      } else {
        openApp();
      }
    })();
  </script>
</head>
<body>
  <div class="card">
    <h1>Opening Spiriment…</h1>
    <p>If the app doesn't open automatically, tap below.</p>
    <p>
      <a class="btn" href="${deepLink}">Open Spiriment app</a>
    </p>
    <p class="stores">
      Don't have the app?
      <a href="${IOS_APP_STORE_URL}">App Store</a>
      ·
      <a href="${ANDROID_PLAY_STORE_URL}">Google Play</a>
    </p>
  </div>
</body>
</html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(html);
}

/** The page an invite link opens: the code, how to use it, and where to get the app */
function invitePageHtml(code: string | null, inviterFirstName: string | null): string {
  const who = inviterFirstName ? escapeHtml(inviterFirstName) : 'Your mentor';
  const title = code ? `${who} invited you to Spiriment` : 'Join Spiriment';
  const deepLink = 'spiriment://onboarding';
  const codeBlock = code
    ? `<p class="label">Your invite code</p>
    <div class="code" id="code">${escapeHtml(code)}</div>
    <button class="btn secondary" id="copy" type="button">Copy code</button>
    <ol>
      <li>Get the free Spiriment app below.</li>
      <li>Sign up, and when you choose your role, enter <strong>${escapeHtml(code)}</strong> as your referral code.</li>
    </ol>`
    : `<p>Spiriment is a free Christian mentorship and Bible study app.</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <meta property="og:title" content="${title}" />
  <meta property="og:description" content="Read the Bible, grow with a Christian mentor and keep a daily streak. Free on the App Store and Google Play." />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #F4F7F3; color: #162419; margin: 0; padding: 32px 20px; text-align: center; }
    .card { max-width: 420px; margin: 0 auto; background: #fff; border-radius: 16px;
      padding: 32px 24px; box-shadow: 0 4px 24px rgba(22,36,25,.08); }
    h1 { font-size: 22px; color: #3A5A40; margin: 0 0 12px; }
    p { font-size: 15px; line-height: 1.6; color: #35502F; margin: 0 0 16px; }
    .label { font-size: 13px; text-transform: uppercase; letter-spacing: .08em; margin: 8px 0 6px; }
    .code { font-size: 32px; font-weight: 700; letter-spacing: .18em; color: #162419;
      background: #F4F7F3; border: 2px dashed #3A5A40; border-radius: 12px; padding: 14px 8px; margin: 0 0 12px; }
    ol { text-align: left; font-size: 15px; line-height: 1.6; color: #35502F; padding-left: 22px; margin: 16px 0 20px; }
    .btn { display: inline-block; background: #3A5A40; color: #fff !important; text-decoration: none;
      padding: 14px 24px; border-radius: 999px; font-weight: 600; font-size: 15px; margin: 6px; border: 0; cursor: pointer; }
    .secondary { background: transparent; color: #3A5A40 !important; border: 1.5px solid #3A5A40; }
    .small { font-size: 13px; margin-top: 18px; }
    .small a { color: #3A5A40; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    ${codeBlock}
    <p>
      <a class="btn" href="${IOS_APP_STORE_URL}">App Store</a>
      <a class="btn" href="${ANDROID_PLAY_STORE_URL}">Google Play</a>
    </p>
    <p class="small">Already have the app? <a href="${deepLink}">Open Spiriment</a></p>
  </div>
  <script>
    (function () {
      var copy = document.getElementById('copy');
      if (!copy) return;
      copy.addEventListener('click', function () {
        var text = document.getElementById('code').textContent;
        var done = function () { copy.textContent = 'Copied'; };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () {});
        } else {
          var range = document.createRange();
          range.selectNodeContents(document.getElementById('code'));
          var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
          try { document.execCommand('copy'); done(); } catch (e) {}
        }
      });
    })();
  </script>
</body>
</html>`;
}
