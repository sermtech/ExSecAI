// Pure URL -> inline-player resolution for the board's video cards.
//
// WHY THIS EXISTS INSTEAD OF EXCALIDRAW'S OWN getEmbedLink
// --------------------------------------------------------
// getEmbedLink is NOT re-exported from @excalidraw/excalidraw's public entry
// (checked dist/types/excalidraw/index.d.ts: only embeddable's actions ship), so
// it is not reachable. We would need our own src anyway, because this app serves
// every page with `Cross-Origin-Embedder-Policy: require-corp`
// (server/index.js:166, vite.config.ts:125) and Excalidraw 0.18.1 renders its
// embeddable as a PLAIN cross-origin <iframe>. Measured in Chromium on
// 2026-09-19 against a server sending the app's real headers:
//
//   require-corp + plain iframe            -> net::ERR_BLOCKED_BY_RESPONSE (both
//                                             YouTube and Vimeo, frame lands on
//                                             chrome-error://chromewebdata/)
//   COEP: credentialless on the PARENT     -> still blocked
//   require-corp + iframe `credentialless` -> LOADS, player mounts, and
//                                             window.crossOriginIsolated stays
//                                             true (so SharedArrayBuffer, which
//                                             the STT worker needs, is untouched)
//
// So BoardCanvas renders the player itself through Excalidraw's `renderEmbeddable`
// prop with `credentialless` set, and this module computes the src it points at.
// The element's `link` keeps the ORIGINAL url, so the scene stays portable to
// excalidraw.com and Excalidraw's own validator still sees a normal link.

/** Providers this board knows how to turn into an inline player. */
export type EmbedProvider = 'youtube' | 'vimeo';

export type EmbedResolution =
  | { ok: true; provider: EmbedProvider; src: string; width: number; height: number }
  | { ok: false; reason: string };

// Excalidraw's own regexes, kept in the same shape so a link that works on
// excalidraw.com works here. Playlists and the `t=`/`start=` offset included.
const YOUTUBE_RE =
  /^(?:https?:\/\/)?(?:(?:www|m|music)\.)?(?:youtube(?:-nocookie)?\.com\/(embed\/|watch\?v=|shorts\/|live\/|playlist\?list=|embed\/videoseries\?list=)|youtu\.be\/)([A-Za-z0-9_-]+)/i;
const VIMEO_RE = /^(?:https?:\/\/)?(?:(?:www)\.)?(?:player\.)?vimeo\.com\/(?:video\/)?(\d+)/i;
const X_RE = /^(?:https?:\/\/)?(?:www\.)?(?:twitter|x)\.com\/[^/]+\/status\/\d+/i;
const START_RE = /[?&](?:t|start)=(\d+)/;

/** Excalidraw's intrinsic sizes for the same providers, so a card built here and
 *  a card built by Excalidraw's own toolbar come out the same shape. */
const LANDSCAPE = { width: 560, height: 315 };
const PORTRAIT = { width: 315, height: 560 };

/**
 * Turn a pasted url into something the board can actually play, or say why not.
 *
 * X / Twitter is refused ON PURPOSE and with a measured reason: its embed is a
 * srcdoc iframe that loads platform.twitter.com/widgets.js, a subresource with
 * no Cross-Origin-Resource-Policy header. A srcdoc document inherits the
 * embedder's COEP, so that script is blocked with AND without `credentialless`
 * (measured 2026-09-19: ERR_BLOCKED_BY_RESPONSE.NotSameOriginAfterDefaultedToSameOriginByCoep
 * in both arms). Refusing is the honest answer; drawing an empty card is not.
 */
export function resolveEmbed(raw: string): EmbedResolution {
  const url = raw.trim();
  if (!url) return { ok: false, reason: 'Paste a YouTube or Vimeo link first.' };

  const yt = YOUTUBE_RE.exec(url);
  if (yt) {
    const id = yt[2];
    const start = START_RE.exec(url);
    const offset = start ? `&start=${start[1]}` : '';
    const isPlaylist = (yt[1] ?? '').includes('list=');
    const src = isPlaylist
      ? `https://www.youtube.com/embed/videoseries?list=${id}&enablejsapi=1${offset}`
      : `https://www.youtube.com/embed/${id}?enablejsapi=1${offset}`;
    // A Short is vertical; anything else gets the 16:9 box.
    const box = /shorts\//i.test(url) ? PORTRAIT : LANDSCAPE;
    return { ok: true, provider: 'youtube', src, ...box };
  }

  const vimeo = VIMEO_RE.exec(url);
  if (vimeo) {
    return { ok: true, provider: 'vimeo', src: `https://player.vimeo.com/video/${vimeo[1]}?api=1`, ...LANDSCAPE };
  }

  if (X_RE.test(url)) {
    return {
      ok: false,
      reason:
        'X / Twitter posts cannot render in this app. Their embed loads platform.twitter.com/widgets.js '
        + 'inside a srcdoc iframe, which inherits the app\'s Cross-Origin-Embedder-Policy: require-corp '
        + 'and is blocked (measured, both with and without the credentialless attribute).',
    };
  }

  return { ok: false, reason: `Not a YouTube or Vimeo link: ${url}` };
}

/**
 * Hosts this board accepts BEYOND Excalidraw's built-in allowlist, passed to the
 * <Excalidraw validateEmbeddable> prop.
 *
 * Excalidraw's own check strips a leading `www.` and nothing else, so it accepts
 * youtube.com and youtu.be but REJECTS the three hostnames people actually have
 * on their clipboard: m.youtube.com (copied from a phone), music.youtube.com,
 * and youtube-nocookie.com (what every privacy-minded share dialog produces).
 * They are the identical player, and resolveEmbed above already normalises all
 * three to www.youtube.com/embed -- so accepting them widens what the owner can
 * paste without widening what can actually be framed.
 *
 * Nothing else is added. The default allowlist is the only thing standing
 * between this canvas and an arbitrary origin being framed into it, and every
 * other candidate we measured (Spotify, Loom, Twitch, Google Maps, CodeSandbox)
 * sends no Cross-Origin-Resource-Policy header, so it would be blocked by COEP
 * even if it were allowed -- an allowlist entry that renders a blank box is a
 * control with nothing behind it.
 */
const EXTRA_HOSTS = new Set(['m.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);

/**
 * `true` widens, `undefined` DELEGATES. Excalidraw's embeddableURLValidator only
 * short-circuits on a boolean return; an undefined falls through to its own
 * allowlist (verified in dist/prod/chunk-K2UTITRG.js). So this never has to
 * restate the default list, which is how the two copies would start disagreeing.
 */
export function validateBoardEmbeddable(link: string): boolean | undefined {
  try {
    return EXTRA_HOSTS.has(new URL(link).hostname) ? true : undefined;
  } catch {
    return undefined;
  }
}

/** Short human label for a link card: the hostname without the www. */
export function displayHost(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, '');
  } catch {
    return raw;
  }
}
