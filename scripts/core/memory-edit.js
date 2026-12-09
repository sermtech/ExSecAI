/**
 * memory-edit.js -- the pure text edits behind `memory_write` scope self/project: text in,
 * text out, the clock injected as `now`. No disk, no locks (the caller, memory-scoped-write.js,
 * does those). Every function throws on a missing section or a bad argument: a write that
 * cannot land where it was aimed must say so, never land somewhere else.
 *
 * Shape and rules: ~/.claude/skills/owner-claudemd-v2/references/memory-schema.md. Section
 * titles come from agent-memory.js (AGENT_MEMORY_SECTIONS); a project's MEMORY.md has sections
 * 1-5 of the same list. New entries go FIRST in their section (newest first). The line ending
 * of the input (LF or CRLF) is kept.
 */
import { AGENT_MEMORY_SECTIONS } from './agent-memory.js';
import { isPlainSegment } from './safe-path.js';

/** Section 7 keeps this many entries; older ones roll over into MEMORY/journal/<YYYY-MM>.md. */
export const JOURNAL_MAX_ENTRIES = 10;

const pad = (n) => String(n).padStart(2, '0');
/** @param {Date} d local YYYY-MM-DD */
export const dateStamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** @param {Date} d local YYYY-MM-DD HH:MM */
const dateTimeStamp = (d) => `${dateStamp(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** @param {string} text */
const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
/** @param {string} text */
const toLines = (text) => text.split(/\r?\n/);

/** A one-line, non-empty string, trimmed. @param {unknown} v @param {string} what */
function oneLine(v, what) {
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`${what} is empty`);
  if (/[\r\n]/.test(v)) throw new Error(`${what} must be one line`);
  return v.trim();
}

/**
 * The text of a dated entry, one line, refused when it starts with a date: the stamp is added
 * here, and a model that also writes one doubles it (seen live 2026-11-18, then copied run after run).
 * @param {unknown} v
 */
function entryBody(v) {
  const body = oneLine(v, 'entry text');
  if (/^\d{4}-\d{2}-\d{2}/.test(body)) throw new Error('entry text starts with a date: leave it out, the date is added for you');
  return body;
}

/** @param {unknown} s a real calendar date, YYYY-MM-DD */
function assertIsoDate(s) {
  const d = typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
  const ok = d !== null && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  if (!ok) throw new Error(`"${s}" is not a real date (YYYY-MM-DD)`);
  return /** @type {string} */ (s);
}

/** @param {unknown} topic */
function assertTopic(topic) {
  if (!isPlainSegment(topic)) throw new Error(`topic "${topic}" is not a plain name (letters, digits, . _ -)`);
  return /** @type {string} */ (topic);
}

/**
 * Where section `n` sits: its heading line and the index of the next heading (or the end).
 * @param {string[]} ls @param {number} n
 */
function findSection(ls, n) {
  const title = AGENT_MEMORY_SECTIONS[n - 1];
  if (!Number.isInteger(n) || !title) throw new Error(`no section ${n} (sections are 1-8)`);
  const at = ls.findIndex((l) => l.startsWith(`## ${title}`));
  if (at === -1) throw new Error(`missing section ${n} ("## ${title}") in this MEMORY.md`);
  let end = ls.findIndex((l, i) => i > at && l.startsWith('## '));
  if (end === -1) end = ls.length;
  return { at, end };
}

/**
 * Replace the lines between a heading and the next one, keeping the blank line(s) that
 * separated them (or the file's final newline).
 * @param {string[]} ls @param {number} at heading index @param {number} end next heading index
 * @param {string[]} body
 */
function replaceBody(ls, at, end, body) {
  let keep = 0;
  while (end - 1 - keep > at && ls[end - 1 - keep] === '') keep++;
  if (end < ls.length) keep = Math.max(keep, 1);
  ls.splice(at + 1, end - at - 1, ...body, ...Array(keep).fill(''));
}

/** @param {string[]} ls @param {number} n @param {string} entry insert as the first line of section n */
function insertFirst(ls, n, entry) {
  const { at } = findSection(ls, n);
  ls.splice(at + 1, 0, entry);
}

/**
 * Insert `- <date>: <text>` as the FIRST line of section 3, 4 or 7 (newest first). Section 7
 * gets `YYYY-MM-DD HH:MM`. The other sections have their own op.
 * @param {string} memoryText @param {number} sectionNumber @param {string} text @param {Date} now
 */
export function appendEntry(memoryText, sectionNumber, text, now) {
  const own = {
    1: 'section 1 is durable: it is not appended to',
    2: 'section 2 is rewritten, not appended to: use rewrite_state',
    5: 'section 5 is the topic index: use open_topic',
    6: 'section 6 holds what the owner said to remember: use remember',
    8: 'section 8 is deadlines: use add_deadline',
  };
  if (own[sectionNumber]) throw new Error(own[sectionNumber]);
  const body = entryBody(text);
  const ls = toLines(memoryText);
  const stamp = sectionNumber === 7 ? dateTimeStamp(now) : dateStamp(now);
  insertFirst(ls, sectionNumber, `- ${stamp}: ${body}`);
  return ls.join(eolOf(memoryText));
}

/**
 * Replace the body of section 2 ("Current state"), the only section that is rewritten.
 * @param {string} memoryText @param {number} sectionNumber @param {string} text
 */
export function rewriteSection(memoryText, sectionNumber, text) {
  if (sectionNumber !== 2) throw new Error(`only section 2 (Current state) is rewritten; section ${sectionNumber} takes dated entries`);
  if (typeof text !== 'string' || text.trim() === '') throw new Error('state text is empty');
  const ls = toLines(memoryText);
  const { at, end } = findSection(ls, 2);
  replaceBody(ls, at, end, toLines(text.trim()));
  return ls.join(eolOf(memoryText));
}

const DEADLINE_LINE = /^- (\d{4}-\d{2}-\d{2}): /;

/**
 * Add `- <isoDate>: <what> -- <source>` to section 8, soonest first (equal dates keep
 * the older line first).
 * @param {string} memoryText @param {string} isoDate @param {string} what @param {string} source
 */
export function addDeadline(memoryText, isoDate, what, source) {
  assertIsoDate(isoDate);
  const line = `- ${isoDate}: ${oneLine(what, 'what')} -- ${oneLine(source, 'source')}`;
  const ls = toLines(memoryText);
  const { at, end } = findSection(ls, 8);
  let insertAt = at + 1;
  for (let i = at + 1; i < end; i++) {
    const m = DEADLINE_LINE.exec(ls[i]);
    if (!m) continue;
    if (m[1] > isoDate) { insertAt = i; break; }
    insertAt = i + 1;
  }
  ls.splice(insertAt, 0, line);
  return ls.join(eolOf(memoryText));
}

/**
 * Remove the section 8 line for this date and what.
 * @param {string} memoryText @param {string} isoDate @param {string} what
 */
export function removeDeadline(memoryText, isoDate, what) {
  assertIsoDate(isoDate);
  const prefix = `- ${isoDate}: ${oneLine(what, 'what')} -- `;
  const ls = toLines(memoryText);
  const { at, end } = findSection(ls, 8);
  const i = ls.findIndex((l, idx) => idx > at && idx < end && l.startsWith(prefix));
  if (i === -1) throw new Error(`no deadline "${isoDate}: ${what}" in section 8`);
  ls.splice(i, 1);
  return ls.join(eolOf(memoryText));
}

/**
 * Section 6: `- YYYY-MM-DD: "<the owner's words>"`, word for word, newest first.
 * @param {string} memoryText @param {string} ownerWords @param {Date} now
 */
export function remember(memoryText, ownerWords, now) {
  const words = oneLine(ownerWords, 'the owner\'s words');
  const ls = toLines(memoryText);
  insertFirst(ls, 6, `- ${dateStamp(now)}: "${words}"`);
  return ls.join(eolOf(memoryText));
}

/**
 * Entries past the tenth in section 7 (the oldest, as the list is newest first) are taken
 * out; `moved` groups them by the month in their own stamp, for MEMORY/journal/<YYYY-MM>.md.
 * @param {string} memoryText @param {number} [max]
 * @returns {{ text: string, moved: Array<{ month: string, lines: string[] }> }}
 */
export function rolloverJournal(memoryText, max = JOURNAL_MAX_ENTRIES) {
  const ls = toLines(memoryText);
  const { at, end } = findSection(ls, 7);
  const entryIdx = [];
  for (let i = at + 1; i < end; i++) if (ls[i].startsWith('- ')) entryIdx.push(i);
  if (entryIdx.length <= max) return { text: memoryText, moved: [] };
  const out = entryIdx.slice(max);
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const i of out) {
    const m = /^- (\d{4}-\d{2})-\d{2} \d{2}:\d{2}: /.exec(ls[i]);
    if (!m) throw new Error(`section 7 line "${ls[i].slice(0, 40)}" has no "YYYY-MM-DD HH:MM:" stamp, so it cannot be filed by month`);
    groups.set(m[1], [...(groups.get(m[1]) || []), ls[i]]);
  }
  for (const i of [...out].reverse()) ls.splice(i, 1);
  return { text: ls.join(eolOf(memoryText)), moved: [...groups].map(([month, lines]) => ({ month, lines })) };
}

/**
 * An archive file (`header`, a blank line, then dated `- ` entries) with `lines` (newest first)
 * at the top of its entries; `existing` null starts the file.
 * @param {string | null} existing @param {string} header @param {string[]} lines
 */
function entriesFileText(existing, header, lines) {
  if (existing === null) return `${header}\n\n${lines.join('\n')}\n`;
  const eol = eolOf(existing);
  const ls = toLines(existing);
  let at = ls.findIndex((l) => l.startsWith('- '));
  if (at === -1) {
    at = ls.length;
    while (at > 0 && ls[at - 1] === '') at--;
  }
  ls.splice(at, 0, ...lines);
  const text = ls.join(eol);
  return text.endsWith(eol) ? text : text + eol;
}

/**
 * A MEMORY/journal/<month>.md with `lines` (newest first) at the top of its entries;
 * `existing` null starts the file.
 * @param {string | null} existing @param {string} month YYYY-MM @param {string[]} lines
 */
export function journalFileText(existing, month, lines) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`"${month}" is not a month (YYYY-MM)`);
  return entriesFileText(existing, `# Journal -- ${month}`, lines);
}

/** Section 3 keeps this many entries; older ones move into MEMORY/archive/lessons-<YYYY>.md (memory schema). */
export const LESSONS_MAX_ENTRIES = 20;

/**
 * Entries past the twentieth in section 3 (the oldest, as the list is newest first) are taken
 * out; `moved` groups them by the year in their own `- YYYY-MM-DD:` stamp, for
 * MEMORY/archive/lessons-<YYYY>.md. The caller (the memory keeper) runs this, not memory_write.
 * @param {string} memoryText @param {number} [max]
 * @returns {{ text: string, moved: Array<{ year: string, lines: string[] }> }}
 */
export function rolloverLessons(memoryText, max = LESSONS_MAX_ENTRIES) {
  const ls = toLines(memoryText);
  const { at, end } = findSection(ls, 3);
  const entryIdx = [];
  for (let i = at + 1; i < end; i++) if (ls[i].startsWith('- ')) entryIdx.push(i);
  if (entryIdx.length <= max) return { text: memoryText, moved: [] };
  const out = entryIdx.slice(max);
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const i of out) {
    const m = /^- (\d{4})-\d{2}-\d{2}: /.exec(ls[i]);
    if (!m) throw new Error(`section 3 line "${ls[i].slice(0, 40)}" has no "YYYY-MM-DD:" stamp, so it cannot be filed by year`);
    groups.set(m[1], [...(groups.get(m[1]) || []), ls[i]]);
  }
  for (const i of [...out].reverse()) ls.splice(i, 1);
  return { text: ls.join(eolOf(memoryText)), moved: [...groups].map(([year, lines]) => ({ year, lines })) };
}

/**
 * A MEMORY/archive/lessons-<year>.md with `lines` (newest first) at the top of its entries;
 * `existing` null starts the file.
 * @param {string | null} existing @param {string} year YYYY @param {string[]} lines
 */
export function lessonsFileText(existing, year, lines) {
  if (!/^\d{4}$/.test(year)) throw new Error(`"${year}" is not a year (YYYY)`);
  return entriesFileText(existing, `# Lessons -- ${year}`, lines);
}

/**
 * How many topics section 5 lists as active (lines `- <date>: \`MEMORY/<topic>.md\` -- active -- ...`).
 * @param {string} memoryText
 */
export function countActiveTopics(memoryText) {
  const ls = toLines(memoryText);
  const { at, end } = findSection(ls, 5);
  return ls.slice(at + 1, end).filter((l) => l.startsWith('- ') && / -- active -- /.test(l)).length;
}

/** ISO week key `YYYY-Www` (weeks 01-53), as agent-wake.js#isoWeekKey writes it. */
export const WEEK_KEY_RE = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;

/**
 * One runs/ratings.md line: `- <week> | rating <1-5> | used <u>/<t> | <note>` (note `-` when none).
 * @param {{ week?: unknown, rating?: unknown, used?: unknown, total?: unknown, note?: unknown }} r
 */
export function ratingLine({ week, rating, used, total, note }) {
  if (typeof week !== 'string' || !WEEK_KEY_RE.test(week)) throw new Error(`week "${week}" is not an ISO week (YYYY-Www, e.g. 2026-W47)`);
  if (!Number.isInteger(rating) || Number(rating) < 1 || Number(rating) > 5) throw new Error(`rating "${rating}" is not a whole number from 1 to 5`);
  if (!Number.isInteger(used) || Number(used) < 0) throw new Error(`used "${used}" is not a whole number of 0 or more`);
  if (!Number.isInteger(total) || Number(total) < 0) throw new Error(`total "${total}" is not a whole number of 0 or more`);
  if (Number(used) > Number(total)) throw new Error(`used ${used} is more than total ${total}`);
  const text = note === undefined || note === null || note === '' ? '-' : oneLine(note, 'note').replace(/\|/g, '/');
  return `- ${week} | rating ${rating} | used ${used}/${total} | ${text}`;
}

/**
 * The text of runs/ratings.md with `line` appended; `existing` null starts the file.
 * @param {string | null} existing @param {string} line
 */
export function ratingsFileText(existing, line) {
  if (existing === null) return `# Ratings -- the owner's weekly 1-5 rating and suggestions used (- <week> | rating <1-5> | used <u>/<t> | <note>)\n${line}\n`;
  const eol = eolOf(existing);
  return `${existing}${existing === '' || existing.endsWith('\n') ? '' : eol}${line}${eol}`;
}

// ---- topic files: MEMORY/<topic>.md ----

/**
 * The file name of a topic inside MEMORY/ (`<topic>.md`); throws on a name that is not a plain segment.
 * @param {string} topic
 */
export const topicFileName = (topic) => `${assertTopic(topic)}.md`;

/**
 * The text of a new topic file (status active, empty Entries).
 * @param {string} topic @param {string} title @param {string} summary @param {Date} now @param {string} [closes] expected end, YYYY-MM-DD
 */
export function newTopic(topic, title, summary, now, closes) {
  assertTopic(topic);
  const head = oneLine(title, 'title');
  if (typeof summary !== 'string' || summary.trim() === '') throw new Error('summary is empty');
  if (closes !== undefined && closes !== null) assertIsoDate(closes);
  const today = dateStamp(now);
  return [
    '---',
    `topic: ${topic}`,
    'status: active',
    `opened: ${today}`,
    `updated: ${today}`,
    ...(closes ? [`closes: ${closes}`] : []),
    '---',
    `# ${head}`,
    '',
    '## Summary (rewrite, 2-5 lines)',
    ...toLines(summary.trim()),
    '',
    '## Entries (dated, newest first)',
    '',
    '## Outcome (written when closed, 3 lines)',
    '',
  ].join('\n');
}

/**
 * Set one frontmatter key of a topic file in place.
 * @param {string[]} ls @param {string} key @param {string} value
 */
function setFrontmatter(ls, key, value) {
  const close = ls.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (ls[0]?.trim() !== '---' || close === -1) throw new Error('topic file has no frontmatter block');
  const i = ls.findIndex((l, idx) => idx < close && l.startsWith(`${key}:`));
  if (i === -1) throw new Error(`topic file frontmatter has no "${key}:" line`);
  ls[i] = `${key}: ${value}`;
}

/** @param {string[]} ls */
function topicStatus(ls) {
  const close = ls.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (ls[0]?.trim() !== '---' || close === -1) throw new Error('topic file has no frontmatter block');
  const line = ls.slice(0, close).find((l) => l.startsWith('status:'));
  if (!line) throw new Error('topic file frontmatter has no "status:" line');
  return line.slice('status:'.length).trim().split(/\s+/)[0];
}

/** @param {string[]} ls @param {string} heading the `## <word>` a section starts with */
function topicSection(ls, heading) {
  const at = ls.findIndex((l) => l.startsWith(heading));
  if (at === -1) throw new Error(`topic file has no "${heading}" section`);
  let end = ls.findIndex((l, i) => i > at && l.startsWith('## '));
  if (end === -1) end = ls.length;
  return { at, end };
}

/**
 * A dated entry as the first line of a topic's Entries; bumps `updated:`. An entry on a
 * closed topic throws.
 * @param {string} topicText @param {string} text @param {Date} now
 */
export function appendTopicEntry(topicText, text, now) {
  const body = entryBody(text);
  const ls = toLines(topicText);
  if (topicStatus(ls) === 'closed') throw new Error('topic is closed: it takes no more entries');
  const { at } = topicSection(ls, '## Entries');
  ls.splice(at + 1, 0, `- ${dateStamp(now)}: ${body}`);
  setFrontmatter(ls, 'updated', dateStamp(now));
  return ls.join(eolOf(topicText));
}

/**
 * Status closed, `updated:` bumped, the Outcome written.
 * @param {string} topicText @param {string} outcome @param {Date} now
 */
export function closeTopic(topicText, outcome, now) {
  if (typeof outcome !== 'string' || outcome.trim() === '') throw new Error('outcome is empty');
  const ls = toLines(topicText);
  if (topicStatus(ls) === 'closed') throw new Error('topic is already closed');
  setFrontmatter(ls, 'status', 'closed');
  setFrontmatter(ls, 'updated', dateStamp(now));
  const { at, end } = topicSection(ls, '## Outcome');
  replaceBody(ls, at, end, toLines(outcome.trim()));
  return ls.join(eolOf(topicText));
}

/** @param {string} topic */
const indexMarker = (topic) => `\`MEMORY/${topic}.md\``;

/**
 * Keep the section 5 line `- YYYY-MM-DD: \`MEMORY/<topic>.md\` -- active|closed -- <one line>`:
 * replaced in place when the topic is already listed, else added first. `oneLineText` null
 * keeps the listed one-line text (so a close can flip the status alone).
 * @param {string} memoryText @param {string} topic @param {string | null} oneLineText
 * @param {'active'|'closed'} status @param {Date} now
 */
export function indexTopic(memoryText, topic, oneLineText, status, now) {
  assertTopic(topic);
  if (status !== 'active' && status !== 'closed') throw new Error(`status "${status}" is not active or closed`);
  const ls = toLines(memoryText);
  const { at, end } = findSection(ls, 5);
  const marker = indexMarker(topic);
  const i = ls.findIndex((l, idx) => idx > at && idx < end && l.startsWith('- ') && l.includes(marker));
  let desc;
  if (oneLineText === null) {
    const m = i === -1 ? null : / -- (?:active|closed) -- (.*)$/.exec(ls[i]);
    if (!m) throw new Error(`topic "${topic}" is not listed in section 5, so it needs a one-line description`);
    desc = m[1];
  } else {
    desc = oneLine(oneLineText, 'one-line description');
  }
  const line = `- ${dateStamp(now)}: ${marker} -- ${status} -- ${desc}`;
  if (i === -1) ls.splice(at + 1, 0, line);
  else ls[i] = line;
  return ls.join(eolOf(memoryText));
}

/**
 * Drop a topic's section 5 line (the topic is being archived). Throws when it is not listed.
 * @param {string} memoryText @param {string} topic
 */
export function removeTopicIndex(memoryText, topic) {
  assertTopic(topic);
  const ls = toLines(memoryText);
  const { at, end } = findSection(ls, 5);
  const marker = indexMarker(topic);
  const i = ls.findIndex((l, idx) => idx > at && idx < end && l.startsWith('- ') && l.includes(marker));
  if (i === -1) throw new Error(`no section 5 line for topic "${topic}"`);
  ls.splice(i, 1);
  return ls.join(eolOf(memoryText));
}
