/**
 * agent-scorecard.js -- the pure counting behind `scripts/agent-scorecard.js` (plan step 23,
 * success measure in interviews/agents-as-individuals.md): from one agent's runs/INDEX.md and
 * runs/ratings.md, over the last N ISO weeks, the numbers that say whether the agent earns its keep.
 *
 * INDEX line: `- <iso> | <kind> | <status> | <SILENT or text>` (agent-wake.js#indexLine).
 * ratings line: `- <week> | rating <1-5> | used <u>/<t> | <note>` (memory-edit.js#ratingLine).
 * No file system, no clock (the caller passes `now`). A line it cannot read becomes a WARN line.
 */
import { isoWeekKey, isSilent, SKIPPED_BUDGET } from './agent-wake.js';

/** Under this share of answered suggestions used, with at least MIN_ANSWERED of them, an agent is up for review. */
const MIN_ACTED_ON = 0.5;
const MIN_ANSWERED = 4;
/** A mean rating under this is up for review. */
const MIN_MEAN_RATING = 3;

/**
 * The last `weeks` ISO week keys, oldest first, the week of `now` last.
 * @param {Date} now @param {number} weeks
 */
export function weekWindow(now, weeks) {
  const out = [];
  for (let i = weeks - 1; i >= 0; i--) {
    out.push(isoWeekKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7 * i)));
  }
  return out;
}

const INDEX_RE = /^- (\S+) \| ([^|]+?) \| ([^|]+?) \|(.*)$/;
const RATING_RE = /^- (\d{4}-W\d{2}) \| rating ([1-5]) \| used (\d+)\/(\d+) \|/;

/** @param {string | null} text @returns {Array<{ n: number, line: string }>} the non-blank, non-heading lines with their line numbers */
function entryLines(text) {
  return String(text || '').split(/\r?\n/)
    .map((line, i) => ({ n: i + 1, line }))
    .filter(({ line }) => line.trim() !== '' && !line.startsWith('#'));
}

/**
 * One agent's scorecard block.
 * @param {{ slug: string, indexText: string | null, ratingsText: string | null, now: Date, weeks: number }} o
 *   indexText / ratingsText: the file's text, null when the agent has none yet
 * @returns {{ lines: string[], review: string | null }} lines include the REVIEW line (last) when there is one
 */
export function scoreAgent({ slug, indexText, ratingsText, now, weeks }) {
  const window = weekWindow(now, weeks);
  const inWindow = new Set(window);
  const warns = [];
  const warn = (file, n, line) => warns.push(`WARN ${slug}: runs/${file} line ${n} not understood: ${JSON.stringify(line.slice(0, 60))}`);

  let runs = 0, suggestions = 0, asks = 0, skipped = 0, failed = 0;
  for (const { n, line } of entryLines(indexText)) {
    const m = INDEX_RE.exec(line);
    const at = m ? new Date(m[1]) : null;
    if (!m || Number.isNaN(at.getTime())) { warn('INDEX.md', n, line); continue; }
    if (!inWindow.has(isoWeekKey(at))) continue;
    const status = m[3];
    const text = m[4].trim();
    if (status.startsWith('skipped')) {
      if (status === SKIPPED_BUDGET) skipped++;
      continue;
    }
    runs++;
    if (status === 'Failed') { failed++; continue; }
    if (/(^|\s)ASK:/.test(text)) asks++;
    if (text !== '' && !isSilent(text) && !text.startsWith('ASK:')) suggestions++;
  }

  const ratings = [];
  for (const { n, line } of entryLines(ratingsText)) {
    const m = RATING_RE.exec(line);
    if (!m) { warn('ratings.md', n, line); continue; }
    if (inWindow.has(m[1])) ratings.push({ week: m[1], rating: Number(m[2]), used: Number(m[3]), total: Number(m[4]), note: line.split(' | ').slice(3).join(' | ') });
  }
  const used = ratings.reduce((a, r) => a + r.used, 0);
  const total = ratings.reduce((a, r) => a + r.total, 0);
  const mean = ratings.length ? ratings.reduce((a, r) => a + r.rating, 0) / ratings.length : null;

  const lines = [
    `${slug}  (last ${weeks} week${weeks === 1 ? '' : 's'}: ${window[0]} to ${window[window.length - 1]})`,
    `  wake runs: ${runs}`,
    `  suggestions: ${suggestions}  ASKs: ${asks}  skipped by budget: ${skipped}  failed: ${failed}`,
    ...ratings.map((r) => `  ${r.week} rating ${r.rating} used ${r.used}/${r.total}${r.note && r.note !== '-' ? ` (${r.note})` : ''}`),
    `  mean rating: ${mean === null ? 'none yet' : mean.toFixed(1)}`,
    `  acted-on: ${total === 0 ? 'no answers yet' : `${used}/${total} = ${Math.round((100 * used) / total)}%`}`,
    ...warns.map((w) => `  ${w}`),
  ];

  const reasons = [];
  if (total >= MIN_ANSWERED && used / total < MIN_ACTED_ON) reasons.push(`acted-on ${used}/${total} (${Math.round((100 * used) / total)}%) is under ${MIN_ACTED_ON * 100}%`);
  if (mean !== null && mean < MIN_MEAN_RATING) reasons.push(`mean rating ${mean.toFixed(1)} is under ${MIN_MEAN_RATING}`);
  const review = reasons.length ? `REVIEW: ${slug} -- ${reasons.join('; ')}` : null;
  if (review) lines.push(review);
  return { lines, review };
}
