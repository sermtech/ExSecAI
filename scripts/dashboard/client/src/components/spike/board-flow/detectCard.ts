/**
 * What did the user just paste, and which card is it?
 *
 * The whole point of the board is that pasting is the only gesture you need, so
 * this is the one place that decides. It is PURE and covered by
 * `detectCard.test.ts` -- the alternative is a chain of `if (text.includes(...))`
 * inside a paste handler, which cannot be tested and is where the next wrong
 * card type comes from.
 *
 * NO NETWORK. A link card's title and domain are derived from the url itself and
 * left editable; this spike does no server-side scraping and does not pretend to
 * have read the page.
 */
import type { BoardCardType } from './types';
import { isPlayableVideoUrl, providerLabel } from './videoEmbed';

export interface CardDraft {
  type: BoardCardType;
  data: Record<string, unknown>;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i;

/**
 * The trimmed text as a URL, or null.
 *
 * A url that arrived by paste is a SINGLE token -- any internal whitespace means
 * the user pasted prose that happens to contain a link, and prose is a note.
 */
export function asUrl(text: string): URL | null {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'data:') return null;
  return url;
}

/** `https://arstechnica.com/ai/2026/the-model-that-forgot/` -> `The Model That Forgot`. */
export function titleFromUrl(url: URL): string {
  if (url.protocol === 'data:') return 'Pasted data';
  const segment = url.pathname.split('/').filter(Boolean).pop();
  if (!segment) return url.hostname.replace(/^www\./, '');
  const words = decodeURIComponent(segment)
    .replace(IMAGE_EXT_RE, '')
    .replace(/\.(html?|php|aspx?|md|pdf)$/i, '')
    .replace(/[-_+]+/g, ' ')
    .trim();
  if (!words) return url.hostname.replace(/^www\./, '');
  return words.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export function domainOf(url: URL): string {
  return url.protocol === 'data:' ? 'inline data' : url.hostname.replace(/^www\./, '');
}

/**
 * The site's own favicon, at its own origin. Not a third-party favicon service:
 * that would ship every url the owner pastes to someone else's server, which is
 * not a trade a private ideation board should make silently. A site without one
 * just shows the fallback glyph.
 */
export function faviconOf(url: URL): string {
  if (url.protocol === 'data:') return '';
  return `${url.origin}/favicon.ico`;
}

export function isImageUrl(url: URL): boolean {
  if (url.protocol === 'data:') return url.pathname.startsWith('image/');
  return IMAGE_EXT_RE.test(url.pathname);
}

/**
 * Pasted text -> the card it should become.
 *
 * Throws on empty input rather than producing an empty note: a paste that
 * carried nothing is a caller bug, and a silently-created blank card is exactly
 * the kind of "it worked" that hides it.
 */
export function detectFromText(text: string): CardDraft {
  if (!text.trim()) throw new Error('detectFromText: nothing to detect (empty clipboard text)');

  const url = asUrl(text);
  if (!url) {
    return { type: 'note', data: { markdown: text.trim() } };
  }

  const href = url.toString();

  if (isImageUrl(url)) {
    return { type: 'image', data: { url: href, alt: titleFromUrl(url), caption: '' } };
  }

  if (isPlayableVideoUrl(href)) {
    return { type: 'video', data: { url: href, title: titleFromUrl(url), provider: providerLabel(href) } };
  }

  return {
    type: 'link',
    data: {
      url: href,
      title: titleFromUrl(url),
      domain: domainOf(url),
      favicon: faviconOf(url),
      excerpt: '',
    },
  };
}

/** A pasted or dropped image FILE, already read as a data url. */
export function imageDraftFromDataUrl(dataUrl: string, name: string): CardDraft {
  if (!dataUrl.startsWith('data:image/')) {
    throw new Error(`imageDraftFromDataUrl: expected a data:image/ url, got ${dataUrl.slice(0, 24)}`);
  }
  return { type: 'image', data: { url: dataUrl, alt: name, caption: '' } };
}
