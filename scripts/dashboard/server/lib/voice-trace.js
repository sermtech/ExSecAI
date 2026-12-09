/**
 * ONE FILE THAT SEES BOTH SIDES OF A VOICE TURN.
 *
 * Why this exists rather than more console.log: the owner's failing device is an
 * iPhone with no reachable JavaScript console, and the dashboard's own stdout is
 * a cmd.exe window nobody scrolls. Two investigations on 2026-08-18 stalled on
 * exactly that -- a worker sent one `stream_feed failed: ...` frame naming the
 * fault and NOTHING recorded it anywhere, and the client's 200-line voiceLog ring
 * sat unreachable on the phone. A defect you cannot see is a defect you fix by
 * guessing.
 *
 * So: server stages and the client's own trace lines land in ONE JSONL file, in
 * arrival order, each stamped with its source. Reading the turn top to bottom --
 * the client opening it, the frames arriving, the worker's partials, the verdict,
 * the final -- is the whole point; a per-side log would not have answered "which
 * side dropped it", which is the question that actually costs the time.
 *
 * DELIBERATELY NOT a general logger: it is bounded, it is per-turn-lifecycle
 * (never per audio frame -- that is 6.7 writes/second/connection and would bury
 * the signal), and a failure to write is swallowed. An instrument that can take
 * the voice path down with it is worse than no instrument.
 */
import fs from 'fs';
import path from 'path';

/** Truncate past this, so a forgotten trace cannot fill the disk. */
const MAX_LOG_BYTES = 4 * 1024 * 1024;
/** A client may not ship more than this per POST. */
export const MAX_CLIENT_LINES = 200;

/** @type {string | null} */
let logPath = null;
let warnedUnconfigured = false;

/**
 * Point the trace at `<configDir>/voice-trace.log`. Called once from index.js.
 * @param {string} configDir
 */
export function configureVoiceTrace(configDir) {
  logPath = path.join(configDir, 'voice-trace.log');
}

/** Where the trace is being written, or null when unconfigured (tests). */
export function voiceTracePath() {
  return logPath;
}

/**
 * Append one record. Never throws: this sits on the live voice path, and losing
 * a diagnostic line must never cost the user their turn.
 * @param {Record<string, unknown>} record
 */
function append(record) {
  if (!logPath) {
    // Say it ONCE. A tracer wired up nowhere is a silent lie the next
    // investigation would build on -- the exact failure mode this file exists
    // to end -- but repeating it per frame would itself become the noise.
    if (!warnedUnconfigured) {
      warnedUnconfigured = true;
      console.warn('[voice-trace] not configured -- no voice trace is being written');
    }
    return;
  }
  try {
    try {
      const st = fs.statSync(logPath);
      if (st.size > MAX_LOG_BYTES) fs.writeFileSync(logPath, '');
    } catch { /* no file yet */ }
    fs.appendFileSync(logPath, JSON.stringify(record) + '\n');
  } catch {
    /* best-effort by design -- see the header */
  }
}

/**
 * Record one SERVER stage of a voice turn.
 * @param {string} stage - short, greppable, e.g. 'stt_start' / 'final_emitted'
 * @param {Record<string, unknown>} [fields] - primitives only; this is on the hot path
 */
export function traceVoice(stage, fields) {
  append({ at: new Date().toISOString(), source: 'server', stage, ...(fields || {}) });
}

/**
 * Record trace lines shipped up from a browser that has no reachable console.
 * Bounded here as well as at the route, because the bound is the protection.
 * @param {string[]} lines
 * @param {Record<string, unknown>} [meta] - e.g. { ua, connId }
 * @returns {number} how many were written
 */
export function traceClientLines(lines, meta) {
  if (!Array.isArray(lines) || lines.length === 0) return 0;
  const capped = lines.slice(0, MAX_CLIENT_LINES);
  const at = new Date().toISOString();
  for (const line of capped) {
    if (typeof line !== 'string') continue;
    append({ at, source: 'client', line, ...(meta || {}) });
  }
  return capped.length;
}
