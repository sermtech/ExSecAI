/**
 * Pure YouTube input parsing + yti command construction for the /youtube page.
 *
 * Kept side-effect-free so it is unit-testable in isolation: it never spawns a
 * process or touches the filesystem. The route (routes/content/youtube.js) owns
 * the impure parts (spawning yti.cmd, writing KB notes). buildActionSpec is the
 * security-relevant seam -- it is what turns a user URL into argv for the yti
 * CLI -- so it lives here under test rather than being string-built at the call
 * site.
 */

import { marked } from 'marked';

// A YouTube video id is exactly 11 chars from this alphabet.
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YT_HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be',
]);

function extractVideoId(u) {
  // youtu.be/<id>
  if (u.hostname === 'youtu.be') {
    const seg = u.pathname.split('/').filter(Boolean)[0];
    return seg && VIDEO_ID_RE.test(seg) ? seg : null;
  }
  // /watch?v=<id>
  const v = u.searchParams.get('v');
  if (v && VIDEO_ID_RE.test(v)) return v;
  // /shorts/<id>, /embed/<id>, /live/<id>
  const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  return null;
}

/**
 * Classify a pasted string.
 * @returns {{kind:'video', videoId:string, url:string}
 *          | {kind:'playlist', playlistId:string, url:string}
 *          | {kind:'invalid'}}
 */
export function parseYouTubeInput(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { kind: 'invalid' };

  // Bare 11-char id (no scheme, not a URL).
  if (VIDEO_ID_RE.test(raw)) {
    return { kind: 'video', videoId: raw, url: `https://www.youtube.com/watch?v=${raw}` };
  }

  let u;
  try {
    u = new URL(raw);
  } catch {
    return { kind: 'invalid' };
  }
  if (!YT_HOSTS.has(u.hostname)) return { kind: 'invalid' };

  // A specific video always wins over a playlist context (a watch URL may carry
  // both v= and list=; the user pasted a single video).
  const videoId = extractVideoId(u);
  if (videoId) {
    return { kind: 'video', videoId, url: `https://www.youtube.com/watch?v=${videoId}` };
  }

  // Playlist: /playlist?list=<id> or any list= without a resolvable video.
  const list = u.searchParams.get('list');
  if (list && /^[A-Za-z0-9_-]+$/.test(list)) {
    return { kind: 'playlist', playlistId: list, url: `https://www.youtube.com/playlist?list=${list}` };
  }

  return { kind: 'invalid' };
}

export function thumbnailUrl(videoId) {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

// Playlist ids for user playlists start PL/UU/LL/FL/RD/OL and are >= 13 chars.
const BARE_PLAYLIST_RE = /^(?:PL|UU|LL|FL|RD|OL)[A-Za-z0-9_-]{10,}$/;

/**
 * Extract a playlist id from any YouTube URL (a /playlist or a watch URL that
 * carries list=), or from a bare PL-style id. Unlike parseYouTubeInput -- which
 * makes a watch?v=&list= resolve to the single VIDEO -- this deliberately reads
 * the playlist context, for the "save this playlist" flow.
 * @returns {string|null}
 */
export function extractPlaylistId(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  if (BARE_PLAYLIST_RE.test(raw)) return raw;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!YT_HOSTS.has(u.hostname)) return null;
  const list = u.searchParams.get('list');
  return list && /^[A-Za-z0-9_-]+$/.test(list) ? list : null;
}

// Map an action to the primary yti invocation. Later steps (KB note write,
// build-html for watch) are the route's job -- this only builds the argv that
// fetches the raw material, so the untrusted url is passed as a single argv
// element (never interpolated into a shell string).
const ACTION_ARGS = {
  transcript: (url, out) => ['process', url, '--no-summary', '--format', 'txt', '--output-dir', out],
  kb:         (url, out) => ['process', url, '--no-summary', '--format', 'txt', '--output-dir', out],
  watch:      (url, out) => ['process', url, '--no-summary', '--format', 'json', '--output-dir', out],
  // summarize fetches the raw transcript; the summary itself is produced by the
  // chat interface's chosen harness/model (see youtube-executor.js), NOT yti's
  // own AI, so it always matches whatever the user picked in chat.
  summarize:  (url, out) => ['process', url, '--no-summary', '--format', 'txt', '--output-dir', out],
};

// The exact name shape the /dl route will serve (routes/content/downloads.js
// SAFE). Anything else is not a file we host, so the caller must not build a
// /dl link out of it.
const SERVED_NAME_RE = /^[A-Za-z0-9._-]+\.(mp4|mkv|webm|mp3|m4a)$/;

/**
 * Parse the `yti download` stdout into the printed link plus the filename we
 * self-host, if any. Every resolution now saves into DOWNLOADS/ and prints a
 * `${PUBLIC_BASE_URL}/dl/<file>` link; that absolute base is a fixed host the
 * client may not be able to reach, so the caller rebuilds a relative link from
 * `servedName` and ignores the host.
 * @returns {{ downloadUrl: string|null, servedName: string|null }}
 */
export function parseDownloadOutput(stdout) {
  const text = String(stdout || '');
  const m = text.match(/^\s*link:\s*(\S+)/m);
  const downloadUrl = m ? m[1] : null;
  const last = downloadUrl ? downloadUrl.split('/').pop() : '';
  return {
    downloadUrl,
    servedName: SERVED_NAME_RE.test(last) ? last : null,
  };
}

/**
 * Convert a markdown summary into the minimal yti build-html summary schema. The
 * whole summary becomes one "Summary" section whose body_html is the rendered
 * markdown, so it is guaranteed non-empty and always renders (yti's
 * _normalize_summary drops a summary only when every key is empty/falsy). This
 * is what lets the watch page use the same backend-robust markdown turn as
 * summarize instead of demanding fragile schema-JSON from the model.
 */
export function markdownToWatchSummary(md) {
  return { sections: [{ heading: 'Summary', body_html: marked.parse(String(md || '')) }] };
}

/**
 * Pull plain transcript text out of a parsed yti transcript-JSON object,
 * shape-tolerant (array | {transcript} | {segments} | first nested array of
 * {text}). Capped so a long transcript stays within a summary prompt budget.
 */
export function transcriptTextFromJson(raw, cap = 40000) {
  let segs = null;
  if (Array.isArray(raw)) segs = raw;
  else if (raw && Array.isArray(raw.transcript)) segs = raw.transcript;
  else if (raw && Array.isArray(raw.segments)) segs = raw.segments;
  else if (raw && typeof raw === 'object') {
    for (const v of Object.values(raw)) {
      if (Array.isArray(v) && v.length && typeof v[0] === 'object' && v[0] && 'text' in v[0]) { segs = v; break; }
    }
  }
  const text = (segs || []).map((s) => (typeof s === 'string' ? s : (s && s.text) || '')).join(' ').trim();
  return text.slice(0, cap);
}

export function buildActionSpec(action, { url, outputDir, ytiPath }) {
  const make = ACTION_ARGS[action];
  if (!make) throw new Error(`unknown action: ${action}`);
  return { cmd: ytiPath, args: make(url, outputDir) };
}

export const ACTIONS = Object.keys(ACTION_ARGS);

/**
 * A safe, collision-resistant filename for a KB note: slugged title + video id.
 * The id suffix guarantees uniqueness even when the title is empty or slugs to
 * nothing.
 */
export function kbFilename(videoId, title) {
  const slug = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug ? `${slug}-${videoId}.md` : `${videoId}.md`;
}
