/**
 * Raw url -> embeddable target. Copied from the deleted
 * `components/workspace/learn/videoEmbed.ts` (commit 880730a1) because that file
 * no longer exists in the tree; the provider allowlist and the regexes are
 * unchanged. `providerLabel` is new -- the board shows the provider on the card.
 */
export type VideoEmbed =
  | { kind: 'none'; src: '' }
  | { kind: 'video'; src: string }
  | { kind: 'iframe'; src: string };

export const YOUTUBE_RE = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/i;
export const VIMEO_RE = /^https?:\/\/(?:player\.)?vimeo\.com\/(?:video\/)?(\d+)/i;
const DIRECT_FILE_RE = /\.(mp4|webm|ogg|ogv|mov)$/i;

export function parseVideoEmbed(url: string): VideoEmbed {
  const trimmed = url.trim();
  if (!trimmed) return { kind: 'none', src: '' };

  const youtube = YOUTUBE_RE.exec(trimmed);
  if (youtube) return { kind: 'iframe', src: `https://www.youtube-nocookie.com/embed/${youtube[1]}` };

  const vimeo = VIMEO_RE.exec(trimmed);
  if (vimeo) return { kind: 'iframe', src: `https://player.vimeo.com/video/${vimeo[1]}` };

  let pathname = trimmed;
  try {
    pathname = new URL(trimmed).pathname;
  } catch {
    // not an absolute URL -- fall back to matching the raw string
  }
  if (DIRECT_FILE_RE.test(pathname)) return { kind: 'video', src: trimmed };

  return { kind: 'iframe', src: trimmed };
}

/** True when the url is one this board will turn into a playable video card. */
export function isPlayableVideoUrl(url: string): boolean {
  const trimmed = url.trim();
  if (YOUTUBE_RE.test(trimmed) || VIMEO_RE.test(trimmed)) return true;
  let pathname = trimmed;
  try {
    pathname = new URL(trimmed).pathname;
  } catch {
    return false;
  }
  return DIRECT_FILE_RE.test(pathname);
}

export function providerLabel(url: string): string {
  const trimmed = url.trim();
  if (YOUTUBE_RE.test(trimmed)) return 'YouTube';
  if (VIMEO_RE.test(trimmed)) return 'Vimeo';
  return 'Video file';
}
