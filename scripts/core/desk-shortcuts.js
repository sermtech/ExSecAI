/**
 * desk-shortcuts.js -- the desk TERMINAL shortcuts: press a chord anywhere in
 * Windows and a Windows Terminal opens in a project directory, running plain
 * cmd or a coding agent. Design: docs/plans/2026-10-16-desk-terminal-shortcuts.md.
 * Modelled on Butler's `daemon/shortcuts.py` (E:/PROJECTS/butler).
 *
 * This is the ONE validator: the route calls it on save and the desk service
 * calls it again (through readShortcuts) before arming, so a hand-edited
 * `CONFIG/desk-shortcuts.json` is checked too. Chord semantics are NOT decided
 * here -- `desk-hotkeys.js#parseHotkey` is the one chord grammar.
 *
 * THE AGENT TABLE IS CLOSED. A row names a KEY of TERMINAL_AGENTS and never a
 * command line, so neither the file nor a request can make this a way to run
 * an arbitrary program.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteAsync } from './file-ops.js';
import { parseHotkey } from './desk-hotkeys.js';

export const DESK_SHORTCUTS_FILE = 'desk-shortcuts.json';

/**
 * What runs inside the terminal, per agent. Each flag is its OWN element: a
 * spawned argv element containing a space is quoted, so "claude --flag" as one
 * element makes cmd look for a program with that literal name. claude starts
 * with --dangerously-skip-permissions (owner, 2026-10-16, matching Butler).
 */
export const TERMINAL_AGENTS = Object.freeze({
  cmd: Object.freeze([]),
  pi: Object.freeze(['pi']),
  claude: Object.freeze(['claude', '--dangerously-skip-permissions']),
  opencode: Object.freeze(['opencode']),
});

// wt.exe parses `;` in its own command line as a sub-command separator, and
// the cmd it starts would read & | ^ < > % as operators. Control characters
// have no place in a path. Spaces are fine: spawn quotes the element.
// eslint-disable-next-line no-control-regex
const UNSAFE_PATH = /[;&|^<>"%\u0000-\u001f]/;

export class ShortcutError extends Error {}

const newId = () => `ds-${crypto.randomBytes(6).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '0').slice(0, 8)}`;

/**
 * One row, shape-checked and normalised. Collisions are checked by the caller,
 * which sees every row. Throws ShortcutError naming the row.
 * @param {any} row
 * @returns {{id: string, label: string, path: string, agent: string, chord: string}}
 */
function validateRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    throw new ShortcutError('each shortcut must be an object {label, path, agent, chord}');
  }
  const label = typeof row.label === 'string' ? row.label.trim() : '';
  const name = label ? `"${label}"` : 'a shortcut';
  const id = row.id === undefined || row.id === null || row.id === '' ? newId() : row.id;
  if (typeof id !== 'string' || !/^ds-[a-z0-9]{8}$/.test(id)) {
    throw new ShortcutError(`${name} has a malformed id ${JSON.stringify(id)}`);
  }
  const dir = typeof row.path === 'string' ? row.path.trim() : '';
  if (!dir) throw new ShortcutError(`${name} needs a directory path`);
  if (UNSAFE_PATH.test(dir)) {
    throw new ShortcutError(`${name}: the path may not contain any of ; & | ^ < > " % or control characters`);
  }
  if (!path.win32.isAbsolute(dir) || !/^[A-Za-z]:[\\/]|^\\\\/.test(dir)) {
    throw new ShortcutError(`${name}: the path must be absolute, such as E:/PROJECTS/app`);
  }
  if (typeof row.agent !== 'string' || !Object.hasOwn(TERMINAL_AGENTS, row.agent)) {
    throw new ShortcutError(`${name}: the agent ${JSON.stringify(row.agent)} is not one of ${Object.keys(TERMINAL_AGENTS).join(', ')}`);
  }
  let chord;
  try {
    chord = parseHotkey(row.chord).canonical;
  } catch (err) {
    throw new ShortcutError(`${name}: ${err.message}`);
  }
  return { id, label, path: dir, agent: row.agent, chord };
}

/**
 * Validate a whole document. Throws ShortcutError on the first problem.
 * @param {any} doc
 * @param {{ dictationHotkey?: string | null, chatHotkey?: string | null }} [opts] - the dictation and
 *   desk chat chords (null while that binding is off), which no row may reuse
 * @returns {{ enabled: boolean, rows: Array<{id: string, label: string, path: string, agent: string, chord: string}> }}
 */
export function validateShortcuts(doc, { dictationHotkey = null, chatHotkey = null } = {}) {
  return { enabled: doc.enabled, rows: collect(doc, dictationHotkey, chatHotkey, false).rows };
}

/**
 * The shared walk. `lenient` skips a bad row and names it in `problems` (a
 * hand-edited file: one lost row beats no shortcuts at all); otherwise the
 * first problem throws.
 * @param {any} doc
 * @param {string | null} dictationHotkey
 * @param {string | null} chatHotkey
 * @param {boolean} lenient
 */
function collect(doc, dictationHotkey, chatHotkey, lenient) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new ShortcutError('the shortcuts document must be an object {enabled, rows}');
  }
  if (typeof doc.enabled !== 'boolean') throw new ShortcutError('enabled must be true or false');
  if (!Array.isArray(doc.rows)) throw new ShortcutError('rows must be a list');
  const dictation = dictationHotkey ? parseHotkey(dictationHotkey).canonical : null;
  const chat = chatHotkey ? parseHotkey(chatHotkey).canonical : null;
  /** @type {Map<string, string>} chord -> label of its owner */
  const owners = new Map();
  const ids = new Set();
  const rows = [];
  const problems = [];
  for (const raw of doc.rows) {
    try {
      const row = validateRow(raw);
      if (ids.has(row.id)) throw new ShortcutError(`"${row.label}" repeats the id ${row.id}`);
      if (dictation && row.chord === dictation) {
        throw new ShortcutError(`${row.chord} already starts dictation; pick another chord for "${row.label}"`);
      }
      if (chat && row.chord === chat) {
        throw new ShortcutError(`${row.chord} already talks to the agent (desk chat); pick another chord for "${row.label}"`);
      }
      const owner = owners.get(row.chord);
      if (owner !== undefined) {
        throw new ShortcutError(`${row.chord} already opens "${owner}"; pick another chord for "${row.label}"`);
      }
      owners.set(row.chord, row.label);
      ids.add(row.id);
      rows.push(row);
    } catch (err) {
      if (!lenient || !(err instanceof ShortcutError)) throw err;
      problems.push(`skipped a shortcut in ${DESK_SHORTCUTS_FILE}: ${err.message}`);
    }
  }
  return { rows, problems };
}

/**
 * The argv for `wt.exe`. Measured in Butler (2026-09-09): `wt.exe -d <cwd> cmd
 * /k <agent>` gives ONE window with the agent running, where a cmd in
 * CREATE_NEW_CONSOLE gave an empty frame plus a bare cmd.
 * @param {{path: string, agent: string}} row - an already-validated row
 * @returns {string[]}
 */
export function terminalArgv(row) {
  const extra = TERMINAL_AGENTS[row.agent];
  if (!extra) throw new ShortcutError(`unknown agent ${JSON.stringify(row.agent)}`);
  return ['-d', row.path, 'cmd', ...(extra.length ? ['/k', ...extra] : [])];
}

/**
 * Read `CONFIG/desk-shortcuts.json`. A missing file is an empty, enabled table;
 * a bad ROW is skipped and named in `problems`; an unreadable or unparseable
 * FILE throws, because reading it as empty would silently drop every shortcut.
 * @param {string} configDir
 * @param {{ dictationHotkey?: string | null, chatHotkey?: string | null }} [opts]
 */
export async function readShortcuts(configDir, { dictationHotkey = null, chatHotkey = null } = {}) {
  const file = path.join(configDir, DESK_SHORTCUTS_FILE);
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { enabled: true, rows: [], problems: [] };
    throw err;
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(`${DESK_SHORTCUTS_FILE} is not valid JSON: ${err.message}`);
  }
  const { rows, problems } = collect(doc, dictationHotkey, chatHotkey, true);
  return { enabled: doc.enabled, rows, problems };
}

/**
 * Validate and write the whole document (temp file + rename). Returns what was
 * stored, ids assigned.
 * @param {string} configDir
 * @param {any} doc
 * @param {{ dictationHotkey?: string | null, chatHotkey?: string | null }} [opts]
 */
export async function writeShortcuts(configDir, doc, opts = {}) {
  const clean = validateShortcuts(doc, opts);
  const file = path.join(configDir, DESK_SHORTCUTS_FILE);
  await atomicWriteAsync(file, `${JSON.stringify(clean, null, 2)}\n`);
  return clean;
}
