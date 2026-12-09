/**
 * Filing a YouTube note in the knowledge base, by theme.
 *
 * What this replaces: the `kb` action wrote `<title-slug>-<videoId>.md` straight
 * into the ROOT of MEMORY/knowledge/ and saved the TRANSCRIPT ONLY -- discarding
 * the summary, which is the part anyone actually reads. On the real data root
 * that left 102 loose notes sitting beside 24 themed folders.
 *
 * Two decisions are encoded here, and both are about not making that worse.
 *
 * A THEME MUST ALREADY EXIST. The knowledge base has drifted to 24 folders where
 * the owner's own convention said ten, including six overlapping YouTube ones
 * (youtube, youtube-content, yt-insights, yt-intelligence, yt-transcripts,
 * video-transcripts). A free-text theme per save compounds that every time, so a
 * suggestion is only honoured when it names a directory that is already there;
 * anything else comes back null and the user picks. Creating a folder stays a
 * deliberate act, not a side effect of summarising a video.
 *
 * THE THEME CHOOSES THE DIRECTORY rather than sitting beneath one, so it must be
 * whitelisted BEFORE it is joined -- the same rule the workspace `?branch=`
 * segment needed. `safeThemePath` is the only place a theme becomes a path.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * The themes that ALREADY EXIST, read from disk each time rather than held in a
 * constant -- the owner curates these folders by hand and a stale list would
 * quietly stop offering a folder they just made.
 *
 * Sorted, and hidden directories are skipped so `.git`-style entries never
 * become a filing option.
 */
export function listThemes(knowledgeDir) {
  try {
    return fs.readdirSync(knowledgeDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    // A knowledge base that does not exist yet has no themes; the caller then
    // offers none and the user creates one deliberately.
    return [];
  }
}

/** Longest note name we will write. Well under any filesystem limit, and short
 *  enough to stay readable in a directory listing. */
const MAX_FILENAME = 120;

/** Lowercase, punctuation collapsed to single dashes, no separators. */
function slug(value, max) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

/**
 * `author_title.md` -- author first, which is the convention the owner follows
 * by hand (charlotte-jarden_..., nick-norwitz-...) and which the page has been
 * ignoring in favour of a title slug plus a video id.
 *
 * The video id is the last resort rather than a suffix: a human-readable name is
 * the point, and collisions inside one theme folder are rare enough to be worth
 * that trade. A caller that needs uniqueness checks the disk.
 */
export function kbNoteFilename({ author, title, videoId } = {}) {
  const a = slug(author, 40);
  const t = slug(title, 70);
  if (a && t) return `${a}_${t}`.slice(0, MAX_FILENAME - 3) + '.md';
  if (t) return `${t}.md`;
  if (a) return `${a}.md`;
  const id = slug(videoId, 20);
  return id ? `${id}.md` : 'untitled.md';
}

/**
 * The theme a model named, if it named one on its own line.
 *
 * Anchored to the start of a line so the word "theme:" inside prose does not
 * become a filing decision.
 */
export function parseThemeSuggestion(text) {
  const m = String(text || '').match(/^[ \t]*THEME:[ \t]*([A-Za-z0-9 _-]+?)[ \t]*$/im);
  if (!m) return null;
  const value = m[1].trim().toLowerCase();
  return value || null;
}

/** A suggestion, but only if it names a theme that already exists. */
export function resolveTheme(suggested, themes) {
  if (!suggested) return null;
  const want = String(suggested).trim().toLowerCase();
  if (!want) return null;
  return themes.find((t) => t.toLowerCase() === want) || null;
}

/**
 * The directory a note goes in. THROWS on anything not in the known list --
 * including a traversal that happens to start with a real theme name.
 */
export function safeThemePath(knowledgeDir, theme, themes) {
  const resolved = resolveTheme(theme, themes);
  if (!resolved) throw new Error(`Unknown theme: ${theme}`);
  const dir = path.join(knowledgeDir, resolved);
  // Belt and braces: a theme that passed the whitelist still must not escape.
  const rel = path.relative(knowledgeDir, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unknown theme: ${theme}`);
  }
  return dir;
}

/**
 * The note itself: provenance, then the SUMMARY, then the transcript.
 *
 * Summary first because it is what gets read; the transcript is the evidence
 * underneath it. The old note had no summary at all.
 */
export function buildKbNote({ url, videoId, title, author, savedAt, summary, transcript }) {
  const hasSummary = !!(summary && summary.trim());
  const hasTranscript = !!(transcript && transcript.trim());
  if (!hasSummary && !hasTranscript) throw new Error('Nothing to save: no summary and no transcript');

  const lines = ['---', `source: ${url}`, `video_id: ${videoId}`];
  if (author) lines.push(`author: ${author}`);
  if (title) lines.push(`title: ${title}`);
  lines.push(`saved: ${savedAt}`, '---', '', `# ${title || url}`, '');

  if (hasSummary) lines.push('## Summary', '', summary.trim(), '');
  if (hasTranscript) lines.push('## Transcript', '', transcript.trim(), '');
  return lines.join('\n');
}
