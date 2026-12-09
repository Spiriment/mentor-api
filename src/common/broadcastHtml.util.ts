/** Turn store-badge and /email-icons/ paths into Cloudinary HTTPS URLs for broadcasts. */
import { getEmailStoreBadgeUrls } from './emailSocialIcons';

export function assertBroadcastImagesReady(html: string): void {
  const tags = [...html.matchAll(/<img\b([^>]*)>/gi)];
  const broken = tags.filter((m) => {
    const src = m[1].match(/\bsrc\s*=\s*["']([^"']*)["']/i)?.[1]?.trim();
    return !src || src.startsWith('blob:') || src.startsWith('data:');
  });
  if (broken.length > 0) {
    throw new Error(
      `${broken.length} image(s) are missing a public URL. Use "Upload iPhone / tablet screenshot" in the broadcast editor (images must upload to Cloudinary, not stay as empty placeholders).`
    );
  }
}

export function injectScreenshotUrl(
  html: string,
  slot: 'iphone' | 'tablet',
  url: string
): string {
  const needle =
    slot === 'iphone' ? /iphone/i : /ipad|tablet/i;

  let replaced = false;
  const withAlt = html.replace(/<img\b([^>]*)>/gi, (full, attrs: string) => {
    if (replaced) return full;
    if (!needle.test(attrs)) return full;
    replaced = true;
    return patchImgSrc(full, attrs, url);
  });
  if (replaced) return withAlt;

  const brokenIndex = slot === 'iphone' ? 0 : 1;
  let n = 0;
  return html.replace(/<img\b([^>]*)>/gi, (full, attrs: string) => {
    const src = attrs.match(/\bsrc\s*=\s*["']([^"']*)["']/i)?.[1]?.trim();
    const broken = !src;
    if (!broken) return full;
    if (n++ !== brokenIndex) return full;
    return patchImgSrc(full, attrs, url);
  });
}

function patchImgSrc(full: string, attrs: string, url: string): string {
  if (/\bsrc\s*=/i.test(attrs)) {
    return full.replace(/\bsrc\s*=\s*["'][^"']*["']/i, `src="${url}"`);
  }
  return `<img src="${url}" ${attrs.trim()}>`;
}

/** Rewrite App Store / Play badge icons to public Cloudinary URLs (not api.spiriment.com). */
export function prepareBroadcastHtmlForSend(html: string): string {
  const { appleWhite, googlePlay } = getEmailStoreBadgeUrls();
  let out = html;

  if (appleWhite && !appleWhite.startsWith('cid:')) {
    out = out.replace(
      /(\bsrc\s*=\s*["'])[^"']*\/email-icons\/apple-white\.png["']/gi,
      `$1${appleWhite}"`
    );
    out = out.replace(
      /(\bsrc\s*=\s*["'])\/email-icons\/apple-white\.png["']/gi,
      `$1${appleWhite}"`
    );
    out = out.replace(
      /https?:\/\/upload\.wikimedia\.org\/[^"']*Apple_logo_white[^"']*/gi,
      appleWhite
    );
  }

  if (googlePlay && !googlePlay.startsWith('cid:')) {
    out = out.replace(
      /(\bsrc\s*=\s*["'])[^"']*\/email-icons\/google-play\.png["']/gi,
      `$1${googlePlay}"`
    );
    out = out.replace(
      /(\bsrc\s*=\s*["'])\/email-icons\/google-play\.png["']/gi,
      `$1${googlePlay}"`
    );
    out = out.replace(
      /https?:\/\/upload\.wikimedia\.org\/[^"']*Google_Play[^"']*/gi,
      googlePlay
    );
  }

  return out;
}

/** Rough plain-text version of an email's HTML, for the text/plain part. */
export function htmlToPlainText(html: string): string {
  let out = html
    .replace(/<(head|style|script|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const text = label.replace(/<[^>]+>/g, '').trim();
      if (!text) return href;
      return text === href ? href : `${text} (${href})`;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table)>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(parseInt(d, 10)));
  out = out
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return out;
}
