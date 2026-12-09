/**
 * capture-organizer.js -- turn a capture's raw transcript into notes, and a
 * range of captures into a digest.
 *
 * The pass is INCREMENTAL, and that is the whole design. A 16-hour capture is
 * roughly 190k tokens of transcript; handing it to an agent in one call is slow,
 * expensive, and produces worse notes than several focused ones. So the work is
 * bounded twice -- by a per-call span and by a per-tick call count -- and its
 * progress is recorded in `organizedThroughMs`, exactly mirroring the
 * `transcribedThroughMs` watermark it follows.
 *
 * ORDERING IS DELIBERATE: notes are appended BEFORE the watermark moves. A crash
 * between the two re-organizes that span on the next tick, producing a visible
 * duplicate block. The other order loses the span silently. A duplicate a user
 * can see and delete beats a hole they cannot.
 *
 * The agent is injected (`{ run(prompt): Promise<string> }`) so every rule here
 * is testable without a model.
 */
import fs from 'fs';
import path from 'path';
import {
  readCapture, listCaptures, updateCapture, readTranscriptRows,
} from './capture-store.js';

/** Transcript minutes per agent call. About 6k tokens of speech. */
export const DEFAULT_CHUNK_MS = 30 * 60 * 1000;

/** Agent calls per tick. Bounds catch-up so one tick cannot run for an hour. */
export const DEFAULT_MAX_CALLS = 4;

/** How much of the existing notes the next call sees, so it can continue a topic. */
const NOTES_TAIL_CHARS = 2000;

const TRACK_TERMINAL = new Set(['stopped', 'interrupted']);

/**
 * How far organizing may go: the point beyond which some lane has not been
 * transcribed yet. Organizing past it would silently omit one side of a
 * conversation, which is worse than being behind.
 *
 * A track that has ENDED and been transcribed all the way to its end imposes NO
 * cap. This matters more than it looks: when a screen share stops at 30 minutes
 * while the microphone runs to 60, a naive `min(transcribedThroughMs)` pins the
 * ceiling at 30 minutes FOREVER, because the system lane's watermark can never
 * advance again -- so the last half hour of a meeting would never be organized.
 * A finished, fully-transcribed lane has nothing left to contribute and should
 * stop voting.
 *
 * @param {object} capture
 * @returns {number}
 */
export function organizeCeilingMs(capture) {
  const tracks = capture.tracks || [];
  if (!tracks.length) return 0;

  const caps = [];
  for (const t of tracks) {
    const through = t.transcribedThroughMs ?? 0;
    const done = TRACK_TERMINAL.has(t.status) && through >= (t.endedAtMs ?? 0);
    if (!done) caps.push(through);
  }
  // Every lane is finished and fully transcribed: organize the whole thing.
  if (!caps.length) {
    return Math.max(...tracks.map(t => t.endedAtMs ?? t.transcribedThroughMs ?? 0));
  }
  return Math.min(...caps);
}

/**
 * Split the un-organized span into bounded calls.
 *
 * @param {Array<{t0: number, t1: number, text: string}>} rows - merged, time-sorted
 * @param {{fromMs: number, toMs: number, chunkMs?: number, maxCalls?: number}} opts
 * @returns {Array<{fromMs: number, toMs: number, rows: object[]}>}
 */
export function planOrganizeChunks(rows, opts) {
  const chunkMs = opts.chunkMs ?? DEFAULT_CHUNK_MS;
  const maxCalls = opts.maxCalls ?? DEFAULT_MAX_CALLS;
  const { fromMs, toMs } = opts;
  if (!(toMs > fromMs)) return [];

  const chunks = [];
  for (let start = fromMs; start < toMs && chunks.length < maxCalls; start += chunkMs) {
    const end = Math.min(start + chunkMs, toMs);
    chunks.push({
      fromMs: start,
      toMs: end,
      rows: (rows || []).filter(r => r.t0 >= start && r.t0 < end),
    });
  }
  return chunks;
}

function notesPath(capturesDir, id) {
  return path.join(capturesDir, id, 'notes.md');
}

function readNotesTail(capturesDir, id) {
  const file = notesPath(capturesDir, id);
  if (!fs.existsSync(file)) return '';
  const all = fs.readFileSync(file, 'utf8');
  return all.length > NOTES_TAIL_CHARS ? all.slice(-NOTES_TAIL_CHARS) : all;
}

/** hh:mm of an offset into the capture, for the block heading. */
function clock(capture, offsetMs) {
  const d = new Date((capture.startedAtMs ?? 0) + offsetMs);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function buildPrompt(capture, chunk, notesTail) {
  const lines = chunk.rows.map(r => `[${r.lane}] ${r.text}`).join('\n');
  const sibling = capture.groupId
    ? '\nThis capture is grouped with others covering the same event; their notes may overlap.\n'
    : '';
  return [
    'You are organizing a recorded transcript into durable notes.',
    'Extract only what is worth keeping: ideas, decisions, tasks, questions,',
    'and what a meeting concluded. Ignore filler and small talk.',
    'Each item gets a short title and the verbatim quote it came from.',
    // The marker tap writes what the LIVE path heard at the microphone, while
    // the mic lane also picked the same exchange up as far-field room audio. Both
    // survive in the raw record on purpose -- deleting the lane's copy would be
    // editing what was said -- so the choice between them is made HERE, once, in
    // favour of the near-field text.
    'Lines labelled [phoenix] are the voice assistant exchange, captured at the',
    'microphone. Where a [mic] or [system] line is a poorer copy of the same',
    'words, use the [phoenix] text and do not report the exchange twice. The',
    'assistant\'s own replies are not the user\'s ideas or commitments.',
    sibling,
    notesTail
      ? `Running notes so far (continue an open topic rather than restarting it):\n${notesTail}\n`
      : '',
    `Transcript for ${clock(capture, chunk.fromMs)}-${clock(capture, chunk.toMs)}:`,
    lines,
  ].filter(Boolean).join('\n');
}

/**
 * The notes a user reads, plus whatever earlier passes were archived.
 *
 * A capture that has never been organized reads as empty text rather than as an
 * error: "no notes yet" is an ordinary state for every capture between being
 * recorded and being organized, which for the default (organizing OFF) is all of
 * them.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @returns {{text: string, archives: string[]}}
 */
export function readNotes(capturesDir, id) {
  const dir = path.join(capturesDir, id);
  const file = notesPath(capturesDir, id);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';

  const archives = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter(name => /^notes-[0-9]+\.md$/.test(name))
    // Numeric, not lexical: notes-10.md must not sort between notes-1 and notes-2.
    .sort((a, b) => parseInt(a.slice(6), 10) - parseInt(b.slice(6), 10));

  return { text, archives };
}

/** Move notes.md aside to the next free notes-N.md. Returns the archive name. */
function archiveNotes(capturesDir, id) {
  const file = notesPath(capturesDir, id);
  if (!fs.existsSync(file)) return null;
  for (let n = 1; n < 1000; n++) {
    const target = path.join(capturesDir, id, `notes-${n}.md`);
    if (fs.existsSync(target)) continue;
    fs.renameSync(file, target);
    return `notes-${n}.md`;
  }
  throw new Error('too many archived note files');
}

/**
 * Bring a capture's notes up to date, one bounded step at a time.
 *
 * `fromScratch` is the destructive variant, and it ARCHIVES first -- the default
 * path must never be able to destroy notes the user has read.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @param {{agent: {run: (p: string) => Promise<string>}, chunkMs?: number,
 *          maxCalls?: number, fromScratch?: boolean, now?: number}} opts
 * @returns {Promise<{calls: number, organizedThroughMs: number, archived: string|null}>}
 */
export async function organizeCapture(capturesDir, id, opts) {
  const { agent } = opts;
  if (!agent || typeof agent.run !== 'function') {
    throw new Error('organizeCapture needs an agent with a run(prompt) method');
  }
  const nowMs = opts.now ?? Date.now();
  let capture = readCapture(capturesDir, id);
  if (!capture) throw new Error(`capture not found: ${id}`);

  let archived = null;
  if (opts.fromScratch) {
    archived = archiveNotes(capturesDir, id);
    capture = updateCapture(capturesDir, id, { organizedThroughMs: 0 }, nowMs);
  }

  const ceiling = organizeCeilingMs(capture);
  // The MERGED view, Phoenix markers included. buildPrompt tells the model to
  // prefer a [phoenix] line over the mic lane's far-field copy of the same
  // exchange; read without includeEvents, no such line ever reached the prompt
  // and that instruction was about input that did not exist -- the notes kept
  // the muddy far-field transcription of every Phoenix exchange instead.
  const rows = readTranscriptRows(capturesDir, capture, { includeEvents: true });
  const chunks = planOrganizeChunks(rows, {
    fromMs: capture.organizedThroughMs ?? 0,
    toMs: ceiling,
    chunkMs: opts.chunkMs,
    maxCalls: opts.maxCalls,
  });

  let calls = 0;
  for (const chunk of chunks) {
    const text = await agent.run(buildPrompt(capture, chunk, readNotesTail(capturesDir, id)));
    calls += 1;
    // Notes FIRST, then the watermark. See the header: the reverse loses a span
    // silently, this one at worst repeats a visible block.
    const heading = `\n## ${clock(capture, chunk.fromMs)}-${clock(capture, chunk.toMs)}\n`;
    fs.appendFileSync(notesPath(capturesDir, id), heading + (text || '').trim() + '\n');
    capture = updateCapture(capturesDir, id, {
      organizedThroughMs: chunk.toMs, organizedAt: new Date(nowMs).toISOString(),
    }, nowMs);
  }

  return { calls, organizedThroughMs: capture.organizedThroughMs, archived };
}

/**
 * A digest over a range of captures.
 *
 * Composes over NOTES, never raw transcript. The notes are already the distilled
 * form; re-reading hours of transcript here would be the expensive mistake the
 * incremental organizer exists to avoid, and would produce a worse summary.
 *
 * A capture whose notes lag behind its transcript is NAMED in the output rather
 * than blocking it: a digest that never arrives is less useful than one that
 * says which part of the day it could not see.
 *
 * It NEVER organizes as a side effect. An earlier version took a `catchUp`
 * option -- defaulting to TRUE -- whose branch called organizeCapture directly,
 * bypassing the shared organize lock both real callers go through, so a digest
 * could collide with a user's Organize click on the same capture and append the
 * same span twice. Both shipped callers passed `catchUp: false` explicitly; the
 * dangerous default was reachable only by a future caller omitting it. Removed
 * outright: a digest is a READ of what the notes already say, and the organize
 * schedule (or the button) is what catches notes up.
 *
 * @param {string} capturesDir
 * @param {{agent: object, fromMs: number, toMs: number, now?: number}} opts
 * @returns {Promise<{text: string, incomplete: string[], captures: string[]}>}
 */
export async function buildDigest(capturesDir, opts) {
  const { agent, fromMs, toMs } = opts;
  if (!agent || typeof agent.run !== 'function') {
    throw new Error('buildDigest needs an agent with a run(prompt) method');
  }

  const inRange = listCaptures(capturesDir).filter((c) => {
    const start = c.startedAtMs ?? 0;
    const end = c.endedAtMs ?? Number.MAX_SAFE_INTEGER;
    return start <= toMs && end >= fromMs;
  });

  const incomplete = [];
  const parts = [];
  const ids = [];

  for (const listed of inRange) {
    const capture = readCapture(capturesDir, listed.id);
    if (!capture) continue;

    const behindMs = organizeCeilingMs(capture) - (capture.organizedThroughMs ?? 0);
    if (behindMs > 0) {
      incomplete.push(
        `${capture.deviceName} (notes incomplete, behind by ${Math.round(behindMs / 60000)}m)`);
    }

    const file = notesPath(capturesDir, capture.id);
    if (!fs.existsSync(file)) continue;
    ids.push(capture.id);
    parts.push(`### ${capture.deviceName} -- ${capture.startedAt}\n${fs.readFileSync(file, 'utf8')}`);
  }

  const prompt = [
    'Write a digest of the following capture notes.',
    'Draw out the themes, the decisions taken, the open questions, and anything',
    'the user committed to. Be concise and do not invent anything.',
    incomplete.length
      ? `Note that these captures are only partly organized: ${incomplete.join('; ')}.`
      : '',
    ...parts,
  ].filter(Boolean).join('\n\n');

  const text = await agent.run(prompt);
  return { text, incomplete, captures: ids };
}
