/**
 * chat-activity-store.js -- the chat-activity marks that survive a restart.
 *
 * Plan docs/plans/2026-11-06-chat-nav-findability.md (AC14). The navigator makes
 * unread and error the brightest marks in the list, so a restart that silently
 * cleared them would erase exactly what the owner relies on. Only those two
 * states are kept: a running or queued row from before a restart is false the
 * moment the process is gone (nothing is running any more).
 *
 * One JSON file, `DataContext.chatActivityPath`
 * (`<DATA_ROOT>/CONFIG/.chat-activity.json`), shaped
 * `{ v: 1, marks: [{ workspaceId, chatId, state, errorText, harness, title }] }`.
 *
 * Same rule as capabilities/card-store.js and telegram-ask-store.js: a corrupt
 * file THROWS, naming the file (the boot refuses, loudly). Starting empty would
 * silently do exactly what this file exists to prevent.
 *
 * Writes are debounced (DEFAULT_DEBOUNCE_MS) and atomic (tmp + rename), and an
 * unchanged set writes nothing. What a crash can lose is the marks set in the
 * last window plus the write itself -- see the scripts/dashboard/server/lib
 * AGENTS.md entry for the measured figure.
 */
import fsp from 'fs/promises';
import { atomicWriteAsync } from '../../../core/file-ops.js';

/** The states that survive a restart. */
const KEPT = new Set(['unread', 'error']);

/** How long a burst of activity changes is gathered before one write. */
export const DEFAULT_DEBOUNCE_MS = 500;

const str = (v) => typeof v === 'string' && v.length > 0;
const strOrNull = (v) => v === null || v === undefined || typeof v === 'string';

/**
 * The file's document for a `chat-activity` topic snapshot
 * (chat-activity.js#computeChatActivity): its unread and error rows only.
 * @param {{chats: Record<string, object>}} snapshot
 */
export function marksFromSnapshot(snapshot) {
  const marks = [];
  for (const r of Object.values(snapshot.chats)) {
    if (!KEPT.has(r.state)) continue;
    marks.push({
      workspaceId: r.workspaceId, chatId: r.chatId, state: r.state,
      errorText: r.errorText ?? null, harness: r.harness ?? null, title: r.title ?? null,
    });
  }
  marks.sort((a, b) => (a.workspaceId + '/' + a.chatId).localeCompare(b.workspaceId + '/' + b.chatId));
  return { v: 1, marks };
}

/**
 * The marks saved by the last run. A missing file is none; a file that does not
 * parse, or holds an entry this module never writes, THROWS.
 * @param {string} file
 * @returns {Promise<Array<{workspaceId:string, chatId:string, state:'unread'|'error', errorText:string|null, harness:string|null, title:string|null}>>}
 */
export async function loadChatActivityMarks(file) {
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const corrupt = (why) => new Error(
    `chat activity marks file is corrupt: ${file} (${why}). Delete it to start with no unread or error marks.`,
  );
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw corrupt(err.message);
  }
  if (!doc || doc.v !== 1 || !Array.isArray(doc.marks)) throw corrupt('expected { v: 1, marks: [] }');
  return doc.marks.map((m, i) => {
    if (!m || !str(m.workspaceId) || !str(m.chatId) || !KEPT.has(m.state)
      || !strOrNull(m.errorText) || !strOrNull(m.harness) || !strOrNull(m.title)) {
      throw corrupt(`marks[${i}] is not an unread or error mark`);
    }
    return {
      workspaceId: m.workspaceId, chatId: m.chatId, state: m.state,
      errorText: m.errorText ?? null, harness: m.harness ?? null, title: m.title ?? null,
    };
  });
}

/**
 * The saved marks that must be HELD rather than dropped: their workspace still
 * exists but its folder cannot be reached right now (an unmounted share at boot),
 * so the holder could not restore them. Without this the next write would erase
 * them for good. A deleted workspace, and General, are never held.
 * @param {Array<{workspaceId: string}>} marks
 * @param {{ wsManager: { get: (id: string) => ({ directory?: string } | null | undefined) } }} deps
 */
export async function heldMarks(marks, { wsManager }) {
  const held = [];
  for (const m of marks) {
    const dir = wsManager.get(m.workspaceId)?.directory;
    if (!dir) continue;
    try { await fsp.access(dir); } catch { held.push(m); }
  }
  return held;
}

/**
 * Keeps the file in step with the live marks. `schedule()` on every activity
 * change; `flush()` writes now (shutdown) and resolves when it is on disk.
 * @param {object} opts
 * @param {string} opts.file
 * @param {() => {chats: Record<string, object>}} opts.snapshot - the topic payload
 * @param {Array<object>} [opts.held] - marks kept as saved (heldMarks); a live row
 *   for the same chat wins
 * @param {number} [opts.debounceMs]
 * @param {(doc: object) => void} [opts.onWrite] - test seam: called after each write
 * @param {(message: string) => void} [opts.log]
 */
export function createChatActivityPersister({
  file, snapshot, held = [], debounceMs = DEFAULT_DEBOUNCE_MS, onWrite = () => {}, log = (m) => console.error(m),
}) {
  let timer = null;
  let last = null;      // the serialized document last written (or read as current)
  let writing = Promise.resolve();

  async function write() {
    timer = null;
    const doc = marksFromSnapshot(snapshot());
    const live = new Set(doc.marks.map((m) => `${m.workspaceId}/${m.chatId}`));
    doc.marks = [...doc.marks, ...held.filter((m) => !live.has(`${m.workspaceId}/${m.chatId}`))]
      .sort((a, b) => (a.workspaceId + '/' + a.chatId).localeCompare(b.workspaceId + '/' + b.chatId));
    const body = JSON.stringify(doc, null, 2) + '\n';
    if (body === last) return;
    await atomicWriteAsync(file, body);
    last = body;
    onWrite(doc);
  }

  function run() {
    writing = writing.then(write).catch((err) => log(`[ChatActivity] could not save unread/error marks to ${file}: ${err.message}`));
    return writing;
  }

  return {
    schedule() {
      if (timer) return;
      timer = setTimeout(run, debounceMs);
      timer.unref?.();
    },
    flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      return run();
    },
  };
}
