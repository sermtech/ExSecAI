/**
 * JSONL (JSON Lines) read/append helpers and dated-subdirectory scanning.
 */
import fs from 'fs';
import path from 'path';

/**
 * Read a JSONL file and return an array of parsed objects.
 * Skips blank and malformed lines. Returns [] if file is missing.
 * @param {string} filePath
 * @returns {object[]}
 */
export function readJsonl(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  return parseJsonl(raw);
}

/**
 * Parse JSONL text: the ONE line rule (trim, skip blank, skip malformed),
 * shared by `readJsonl` and the async readers that read the text themselves.
 * @param {string} raw
 * @returns {object[]}
 */
export function parseJsonl(raw) {
  const results = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try { results.push(JSON.parse(trimmed)); } catch { /* skip malformed */ }
  }
  return results;
}

/**
 * Append a single JSON object as a new line to a JSONL file.
 * @param {string} filePath
 * @param {object} entry
 */
export function appendJsonl(filePath, entry) {
  fs.appendFileSync(filePath, JSON.stringify(entry) + '\n');
}

// ---------------------------------------------------------------------------
// Dated subdirectory helpers
// ---------------------------------------------------------------------------

/**
 * Return date-stamped subdirectories (YYYY-MM-DD) sorted most-recent-first.
 * @param {string} dir - Parent directory to scan
 * @returns {import('fs').Dirent[]}
 */
export function getDatedSubdirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

/** Pi's session file name: `<ISO time with - for :>Z_<uuid>.jsonl`. */
const PI_SESSION_FILE = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_[0-9a-f-]+\.jsonl$/;

/**
 * A run traced before `session_start` carried `sessionFile` is matched by time:
 * Pi names the file when the session is created, a few seconds before the trace
 * logs session_start (measured on the live root, 703 pairs: median 1.6s, p99 56s).
 */
const LEGACY_MATCH_WINDOW_MS = 120_000;

function piSessionTime(name) {
  const m = PI_SESSION_FILE.exec(name);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : null;
}

function newestPiSession(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return null; }
  const found = names.filter((f) => PI_SESSION_FILE.test(f)).sort((a, b) => b.localeCompare(a))[0];
  return found ? path.join(dir, found) : null;
}

/**
 * The Pi session file of a task's LATEST run, or null when that run has none
 * on disk. Used by the task page, the chat's task card and the live task stream.
 *
 * An output dir holds more than the session: `trace.jsonl`, `runs.jsonl`, and
 * data files the agent wrote (`tasks_2001Z.jsonl`), all of which sort after a
 * timestamp. And Pi writes NOTHING to its session file until the first assistant
 * reply, so early in a run every session file on disk belongs to an EARLIER run.
 * So the run names its own file: the supervisor records it as `sessionFile` in
 * the trace's `session_start`. The latest run is the newest dated subdir holding
 * a trace, else the root (the layout `getDatedSubdirs` already defines).
 *
 * - Latest session_start declares `sessionFile`: that file, or null until Pi writes it.
 * - It declares none (traced before the field existed): the Pi-named file created
 *   within LEGACY_MATCH_WINDOW_MS before it, or null (e.g. a claude-code run).
 * - No trace anywhere: the newest Pi-named file, dated subdirs first.
 *
 * `startedAfter` (an ISO time) is for a task that is RUNNING: only a run whose
 * session_start is later counts. Pass `finishedRunStart(outputDir)` taken when the
 * reader STARTS watching -- a task reads In Progress seconds before its run logs
 * session_start, and in that gap the latest run is the finished previous one. It
 * is decided once, not per poll: a one-reply run can write its file and log
 * session_end within the same second.
 * @param {string} outputDir
 * @param {{ startedAfter?: string|null }} [opts]
 * @returns {string|null}
 */
export function findRunSessionFile(outputDir, { startedAfter = null } = {}) {
  const { locations, runDir, trace, startIdx } = latestRun(outputDir);
  if (!runDir || startIdx === -1) {
    if (startedAfter) return null;
    for (const d of runDir ? [runDir] : locations) {
      const found = newestPiSession(d);
      if (found) return found;
    }
    return null;
  }

  const start = trace[startIdx];
  if (startedAfter && !(Date.parse(start.ts) > Date.parse(startedAfter))) return null;
  if (start.sessionFile) {
    const declared = path.join(runDir, path.basename(start.sessionFile));
    return fs.existsSync(declared) ? declared : null;
  }
  const startMs = Date.parse(start.ts);
  let names;
  try { names = fs.readdirSync(runDir); } catch { return null; }
  const match = names
    .filter((f) => {
      const t = piSessionTime(f);
      return t !== null && t <= startMs && startMs - t <= LEGACY_MATCH_WINDOW_MS;
    })
    .sort((a, b) => b.localeCompare(a))[0];
  return match ? path.join(runDir, match) : null;
}

/**
 * The session_start time of the latest run IF that run has already ended
 * (`session_end` after it), else null. The `startedAfter` for findRunSessionFile.
 * @param {string} outputDir
 * @returns {string|null}
 */
export function finishedRunStart(outputDir) {
  const { trace, startIdx } = latestRun(outputDir);
  if (!trace || startIdx === -1) return null;
  return trace.slice(startIdx).some((e) => e.type === 'session_end') ? trace[startIdx].ts : null;
}

/** The latest run's location (newest dated subdir holding a trace, else the root) and its trace. */
function latestRun(outputDir) {
  const locations = [...getDatedSubdirs(outputDir).map((e) => path.join(outputDir, e.name)), outputDir];
  const runDir = locations.find((d) => fs.existsSync(path.join(d, 'trace.jsonl')));
  if (!runDir) return { locations, runDir: null, trace: null, startIdx: -1 };
  const trace = readJsonl(path.join(runDir, 'trace.jsonl'));
  return { locations, runDir, trace, startIdx: trace.findLastIndex((e) => e.type === 'session_start') };
}

/**
 * Find the newest .jsonl file across date-stamped subdirectories.
 * Checks dated subdirs first (most recent), then root.
 * @param {string} outputDir
 * @returns {string|null} Full path to the file, or null
 */
export function findNewestJsonlFile(outputDir) {
  // Check date-stamped subdirs first
  for (const entry of getDatedSubdirs(outputDir)) {
    try {
      const subDir = path.join(outputDir, entry.name);
      const jsonlFiles = fs.readdirSync(subDir)
        .filter(f => f.endsWith('.jsonl'))
        .sort((a, b) => b.localeCompare(a));
      if (jsonlFiles.length > 0) {
        return path.join(subDir, jsonlFiles[0]);
      }
    } catch { /* skip unreadable subdir */ }
  }

  // Check root output dir
  try {
    const jsonlFiles = fs.readdirSync(outputDir)
      .filter(f => f.endsWith('.jsonl'))
      .sort((a, b) => b.localeCompare(a));
    if (jsonlFiles.length > 0) {
      return path.join(outputDir, jsonlFiles[0]);
    }
  } catch { /* skip */ }

  return null;
}
