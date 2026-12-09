import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { ensureDir, atomicWrite, readJsonFile } from '../../../core/file-ops.js';

/**
 * Terminal checkpoint persistence: `<terminalsDir>/<sessionId>/checkpoint.json`.
 *
 * Pure I/O over a `terminalsDir` the caller resolves (from `WorkspaceContext`,
 * never hardcoded here -- see root AGENTS.md "Data root model"). One session
 * per subdirectory so a corrupt or partial write to one session's checkpoint
 * can never touch another's.
 *
 * @typedef {Object} TerminalCheckpoint
 * @property {string} name
 * @property {string | null} workspaceId
 * @property {string} cwd
 * @property {number} cols
 * @property {number} rows
 * @property {string | null} lastCommandLine - the last line the shell accepted as a command (OSC 133 C)
 * @property {number} savedAt
 * @property {string} [snapshotAnsi] - the NORMAL-buffer history, serialized by the
 *   session's emulator (terminal-emulator.js), SGR reset after it. Written by every
 *   checkpoint since 2026-10-16.
 * @property {{ kind: 'claude', command: string } | null} [resume] - set when Claude Code
 *   was the running command; `command` is typed into the new shell on a resume start
 * @property {'exit' | null} [endedBy] - null while the shell lives or when it was interrupted
 *   (host lost, kill, host shutdown); 'exit' when it ended on its own. ABSENT in a checkpoint
 *   written before this key existed: unknown, never auto-resumed.
 * @property {string} [scrollbackBase64] - LEGACY raw byte ring; read only to restore a
 *   checkpoint saved before snapshotAnsi, never written any more
 */

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function dirFor(terminalsDir, sessionId) {
  return path.join(terminalsDir, sessionId);
}

function filePathFor(terminalsDir, sessionId) {
  return path.join(dirFor(terminalsDir, sessionId), 'checkpoint.json');
}

/**
 * Write a session's checkpoint atomically. Creates the session's subdirectory
 * if needed.
 * @param {string} terminalsDir
 * @param {string} sessionId
 * @param {TerminalCheckpoint} data
 */
export function writeCheckpoint(terminalsDir, sessionId, data) {
  ensureDir(dirFor(terminalsDir, sessionId));
  atomicWrite(filePathFor(terminalsDir, sessionId), JSON.stringify(data));
}

/**
 * Read one session's checkpoint. Returns null when absent or unreadable.
 * @param {string} terminalsDir
 * @param {string} sessionId
 * @returns {TerminalCheckpoint | null}
 */
export function readCheckpoint(terminalsDir, sessionId) {
  return readJsonFile(filePathFor(terminalsDir, sessionId), null);
}

/**
 * Read one session's checkpoint without blocking (request and event paths).
 * Null when absent; an unparsable file is logged and read as null, like
 * listCheckpoints does, since a crash mid-write is a trust boundary.
 * @param {string} terminalsDir
 * @param {string} sessionId
 * @returns {Promise<TerminalCheckpoint | null>}
 */
export async function readCheckpointAsync(terminalsDir, sessionId) {
  let text;
  try {
    text = await fsp.readFile(filePathFor(terminalsDir, sessionId), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    console.error(`[TerminalCheckpoint] Unreadable checkpoint ${sessionId}: ${err.message}`);
    return null;
  }
}

/**
 * Delete a session's checkpoint directory (and everything in it). Returns
 * true when a checkpoint existed and was removed.
 * @param {string} terminalsDir
 * @param {string} sessionId
 * @returns {boolean}
 */
export function deleteCheckpoint(terminalsDir, sessionId) {
  const dir = dirFor(terminalsDir, sessionId);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * List every checkpoint under `terminalsDir`. A subdirectory whose
 * checkpoint.json fails to parse is skipped and logged loudly (disk
 * corruption from a real crash mid-write is a trust boundary, not a code
 * path to paper over) rather than aborting the whole listing.
 * @param {string} terminalsDir
 * @returns {Array<TerminalCheckpoint & { sessionId: string }>}
 */
export function listCheckpoints(terminalsDir) {
  if (!fs.existsSync(terminalsDir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(terminalsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sessionId = entry.name;
    const cp = readCheckpoint(terminalsDir, sessionId);
    if (!cp) {
      console.error(`[TerminalCheckpoint] Skipping unreadable checkpoint: ${sessionId}`);
      continue;
    }
    out.push({ ...cp, sessionId });
  }
  return out;
}

/**
 * Delete every checkpoint older than `maxAgeMs` (by `savedAt`), except those
 * `isExempt(sessionId)` keeps -- a terminal still in the registry is removed
 * only by closing it, never by age. Returns the sessionIds removed.
 * @param {string} terminalsDir
 * @param {number} [maxAgeMs=SEVEN_DAYS_MS]
 * @param {number} [now=Date.now()]
 * @param {(sessionId: string) => boolean} [isExempt]
 * @returns {string[]}
 */
export function pruneOldCheckpoints(terminalsDir, maxAgeMs = SEVEN_DAYS_MS, now = Date.now(), isExempt = () => false) {
  const removed = [];
  for (const cp of listCheckpoints(terminalsDir)) {
    if (isExempt(cp.sessionId)) continue;
    const savedAt = typeof cp.savedAt === 'number' ? cp.savedAt : 0;
    if (now - savedAt > maxAgeMs) {
      deleteCheckpoint(terminalsDir, cp.sessionId);
      removed.push(cp.sessionId);
    }
  }
  return removed;
}
