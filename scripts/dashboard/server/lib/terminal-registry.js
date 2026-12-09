import fs from 'fs/promises';
import path from 'path';
import { atomicWriteAsync } from '../../../core/file-ops.js';

/**
 * terminal-registry.js -- the project terminals that OUTLIVE their shells.
 *
 * `<terminalsDir>/registry.json` (a FILE beside the per-session checkpoint
 * folders; `terminal-checkpoint.js#listCheckpoints` skips files):
 *
 *   { version: 1,
 *     terminals: { [id]: { id, workspaceId, name, color, cwd, createdAt, createdBy } },
 *     layouts:   { [wsKey]: <opaque client SplitState> } }
 *
 * A terminal is listed here from creation until it is CLOSED; a dashboard
 * restart or a shell exit leaves it registered (a stopped row). The id IS the
 * PTY session id and the checkpoint folder name, so a restarted shell keeps it.
 *
 * In-memory state plus async, serialized, atomic saves. ONE writer: the
 * terminal session manager (spec docs/plans/2026-10-14-project-terminals-spec.md).
 * Saves coalesce -- a save requested while one is queued shares it, and the
 * file always receives the state AT WRITE TIME, so the last write wins and
 * two writes never interleave.
 *
 * With no directory (most tests) the registry is memory-only and save() is a no-op.
 */

export const REGISTRY_FILE = 'registry.json';
const REGISTRY_VERSION = 1;

/** The one definition of the terminal colours; the client renders them via CSS vars. */
export const TERMINAL_COLORS = Object.freeze(['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']);

/**
 * @typedef {Object} TerminalEntry
 * @property {string} id
 * @property {string | null} workspaceId
 * @property {string} name
 * @property {string | null} color
 * @property {string} cwd
 * @property {number} createdAt
 * @property {string | null} createdBy - the chat key (`<projectId>/<chatId>`) of the agent chat that
 *   opened it; null = the owner's UI, voice, or an entry from before 2026-11-04
 */

export class TerminalRegistry {
  /** @param {string | null} terminalsDir */
  constructor(terminalsDir) {
    this._dir = terminalsDir || null;
    this._file = this._dir ? path.join(this._dir, REGISTRY_FILE) : null;
    /** @type {Map<string, TerminalEntry>} insertion order = creation order */
    this._terminals = new Map();
    /** @type {Map<string, unknown>} */
    this._layouts = new Map();
    /** @type {Promise<void>} the last write in the chain, settled either way */
    this._tail = Promise.resolve();
    /** @type {Promise<void> | null} a write queued but not yet started */
    this._queued = null;
  }

  /**
   * Read the file. Absent = empty. Unparsable or the wrong shape THROWS naming
   * the file: it is written atomically, so a bad one is a real fault to look
   * at, not something to paper over by starting empty (that would silently
   * forget every terminal on the next save).
   */
  async load() {
    this._terminals.clear();
    this._layouts.clear();
    if (!this._file) return;
    let text;
    try {
      text = await fs.readFile(this._file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      throw new Error(`Terminal registry ${this._file} is not valid JSON (${err.message}); move it aside to start empty`);
    }
    if (!data || data.version !== REGISTRY_VERSION || typeof data.terminals !== 'object' || data.terminals === null) {
      throw new Error(`Terminal registry ${this._file} has an unknown shape (expected version ${REGISTRY_VERSION}); move it aside to start empty`);
    }
    for (const [id, e] of Object.entries(data.terminals)) {
      if (!e || e.id !== id || typeof e.name !== 'string' || typeof e.cwd !== 'string') {
        throw new Error(`Terminal registry ${this._file} has a malformed entry "${id}"; move it aside to start empty`);
      }
      this._terminals.set(id, {
        id,
        workspaceId: typeof e.workspaceId === 'string' ? e.workspaceId : null,
        name: e.name,
        color: TERMINAL_COLORS.includes(e.color) ? e.color : null,
        cwd: e.cwd,
        createdAt: typeof e.createdAt === 'number' ? e.createdAt : 0,
        createdBy: typeof e.createdBy === 'string' ? e.createdBy : null,
      });
    }
    for (const [key, layout] of Object.entries(data.layouts || {})) {
      this._layouts.set(key, layout);
    }
  }

  has(id) { return this._terminals.has(id); }

  /** @returns {TerminalEntry | null} */
  get(id) { return this._terminals.get(id) ?? null; }

  /** @returns {TerminalEntry[]} in creation order */
  list() { return [...this._terminals.values()]; }

  /** @param {TerminalEntry} entry */
  set(entry) { this._terminals.set(entry.id, { ...entry }); }

  delete(id) { return this._terminals.delete(id); }

  getLayout(wsKey) { return this._layouts.has(wsKey) ? this._layouts.get(wsKey) : null; }

  setLayout(wsKey, layout) {
    if (layout === null) this._layouts.delete(wsKey);
    else this._layouts.set(wsKey, layout);
  }

  /**
   * Persist the current state. Resolves when a write that includes every
   * change made before this call has landed; REJECTS when that write fails,
   * so a caller that promised "persisted" can answer an error.
   * @returns {Promise<void>}
   */
  save() {
    if (!this._file) return Promise.resolve();
    if (this._queued) return this._queued;
    const write = this._tail.then(async () => {
      this._queued = null;
      await this._writeNow();
    });
    this._queued = write;
    this._tail = write.catch(() => {});
    return write;
  }

  /** @private */
  async _writeNow() {
    const data = {
      version: REGISTRY_VERSION,
      terminals: Object.fromEntries(this._terminals),
      layouts: Object.fromEntries(this._layouts),
    };
    await fs.mkdir(this._dir, { recursive: true });
    await atomicWriteAsync(this._file, JSON.stringify(data));
  }
}

/**
 * Remove one terminal id from a client SplitState (`client/src/lib/split-tree.ts`):
 * drop it from every leaf's `tabIds` and repair `activeTabId`. A leaf left
 * empty STAYS (activeTabId null) -- collapsing leaves is the client tree's
 * rule, and a second copy of it here would drift. The client validates the
 * layout on load. Any value that is not that shape is returned unchanged.
 * Pure: returns a new object, never mutates the input.
 * @param {unknown} layout
 * @param {string} tabId
 * @returns {unknown}
 */
export function removeTabFromLayout(layout, tabId) {
  const walk = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (node.kind === 'leaf' && Array.isArray(node.tabIds)) {
      if (!node.tabIds.includes(tabId)) return node;
      const tabIds = node.tabIds.filter((t) => t !== tabId);
      const activeTabId = node.activeTabId === tabId ? (tabIds[0] ?? null) : node.activeTabId;
      return { ...node, tabIds, activeTabId };
    }
    if (node.kind === 'split' && Array.isArray(node.children)) {
      return { ...node, children: node.children.map(walk) };
    }
    return node;
  };
  if (!layout || typeof layout !== 'object' || !('root' in layout)) return layout;
  return { ...layout, root: walk(layout.root) };
}
