import fs from 'fs';
import path from 'path';
import { readJsonFile, atomicWrite, ensureDir } from '../../../core/file-ops.js';
import { listPacks } from '../../../core/agent-pack.js';
import { ownershipProblem, ownerError, writeOwnersBlock } from '../../../core/workspace-owners.js';
import { dirKey, workspaceMapProblem } from '../../../core/workspace-map.js';

// Default context.md content for new workspaces
const DEFAULT_CONTEXT = `# Workspace Context

Add any context the AI agent should know about this workspace here.
This file is read at the start of each chat session.
`;


/**
 * What a workspace's Changes panel tracks: 'code' = the git working-copy diff,
 * 'documents' = the files the agent's write/edit tools touched (no git). A
 * record WITHOUT `kind` is resolved from git at read time by
 * thread-diff-service.js#resolveWorkspaceKind -- the one place that decides.
 */
export const WORKSPACE_KINDS = Object.freeze(['code', 'documents']);

/**
 * The side panel's per-workspace flags: `pinned` (Pin to top) and `hidden` (Hide from panel).
 * They live on the workspace record, beside `private` and `color`: one definition site, read by
 * every device, gone with the workspace. A flag is stored only as `true`; the key is ABSENT
 * otherwise, so a record from before the flags reads as not pinned and not hidden.
 */
export const PANEL_FLAGS = Object.freeze(['pinned', 'hidden']);

/**
 * Why `data`'s panel flags cannot be written, or null. A flag that is present must be a boolean.
 * @param {Record<string, unknown>} data
 * @returns {string | null}
 */
export function panelFlagProblem(data) {
  for (const key of PANEL_FLAGS) {
    if (data[key] !== undefined && typeof data[key] !== 'boolean') {
      return `${key} must be true or false, not ${JSON.stringify(data[key])}`;
    }
  }
  return null;
}

/** Record fields that carry ownership (core/workspace-owners.js). `owner: null` clears it. */
const OWNERSHIP_FIELDS = ['owner', 'private', 'visitors'];

/**
 * WorkspaceManager: manages workspace definitions
 * stored in CONFIG/workspaces.json and initializes .exsecai/
 * directories inside each workspace folder.
 */
export class WorkspaceManager {
  /**
   * @param {string} configPath - Absolute path to workspaces.json
   * @param {{ agentsDir?: string, routingFile?: string }} [opts]
   *   agentsDir: the data root's AGENTS/, where an owner or visitor pack must exist (an
   *   ownership write without it is refused). routingFile: MEMORY/routing.md, whose
   *   owners block is rewritten after every ownership change.
   *
   * The registry is read from disk on EVERY call and written atomically: this class
   * caches nothing, so a second writer (scripts/workspace-owner.js) is not overwritten
   * by a stale copy, only by the usual read-modify-write window of one call.
   */
  constructor(configPath, { agentsDir, routingFile } = {}) {
    this.configPath = configPath;
    this.agentsDir = agentsDir;
    this.routingFile = routingFile;
  }

  /** The registry in its file shape, `{ workspaces: { <id>: record } }`. */
  registry() {
    return this._readConfig();
  }

  /** @returns {Promise<string[]>} slugs of the installed packs; refuses when no agentsDir was given */
  async _packs() {
    if (!this.agentsDir) throw new Error('This WorkspaceManager has no agents folder, so owners cannot be checked');
    return listPacks(this.agentsDir);
  }

  /**
   * list() with `ownerError` on every row: null, or why the owner is not a real pack.
   * Computed per call. A workspace whose owner pack is gone still lists as a normal project.
   */
  async listWithOwnerError() {
    const list = this.list();
    const packs = list.some((w) => w.owner) ? await this._packs() : [];
    return list.map((w) => ({ ...w, ownerError: ownerError(w, packs) }));
  }

  /** get() with `ownerError`; null when the workspace does not exist. */
  async getWithOwnerError(id) {
    const ws = this.get(id);
    if (!ws) return null;
    return { ...ws, ownerError: ownerError(ws, ws.owner ? await this._packs() : []) };
  }

  /** Read all workspaces from config. */
  _readConfig() {
    return readJsonFile(this.configPath, { workspaces: {} });
  }

  /** Write config atomically. */
  _writeConfig(config) {
    atomicWrite(this.configPath, JSON.stringify(config, null, 2) + '\n');
  }

  /** Generate a unique workspace ID with collision check. */
  _generateId() {
    const config = this._readConfig();
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (let attempt = 0; attempt < 5; attempt++) {
      let id = 'fw-';
      for (let i = 0; i < 8; i++) {
        id += chars[Math.floor(Math.random() * chars.length)];
      }
      if (!config.workspaces[id]) return id;
    }
    throw new Error('Failed to generate unique workspace ID');
  }

  /** List all workspaces (sorted by lastOpenedAt descending). */
  list() {
    const config = this._readConfig();
    return Object.values(config.workspaces)
      .sort((a, b) => (b.lastOpenedAt || b.createdAt).localeCompare(a.lastOpenedAt || a.createdAt));
  }

  /** Get a single workspace by ID. Returns null if not found. */
  get(id) {
    const config = this._readConfig();
    return config.workspaces[id] || null;
  }

  /**
   * The workspace registered at a directory, or null.
   *
   * Comparison is normalised because the registry is NOT: `create()` folds
   * separators but never case, so the live file holds
   * `E:/data/projects/alpha` beside `e:/projects/beta`,
   * and a hand-typed `directory:` in agent frontmatter uses backslashes. An
   * exact string compare would report a registered workspace as unregistered.
   * Case folding is correct here and only here: this is a Windows-only project
   * and these are Windows paths.
   *
   * @param {string|null|undefined} directory
   * @returns {object|null}
   */
  findByDirectory(directory) {
    const key = dirKey(directory);
    if (key === null) return null;
    return this.list().find((w) => dirKey(w.directory) === key) || null;
  }

  /**
   * Create a new folder workspace.
   * @param {{ name: string, directory: string, model?: string|null, agent?: string|null, color?: string }} data
   * @returns {object} The created workspace
   */
  create(data) {
    const { name, directory, model, agent, color } = data;

    if (!name || !name.trim()) {
      throw new Error('Workspace name is required');
    }
    if (!directory || !directory.trim()) {
      throw new Error('Workspace directory is required');
    }

    // Ensure directory exists (auto-create if needed)
    const resolvedDir = path.resolve(directory);
    ensureDir(resolvedDir);

    const config = this._readConfig();
    const id = this._generateId();
    const now = new Date().toISOString();

    const workspace = {
      id,
      name: name.trim(),
      directory: resolvedDir.replace(/\\/g, '/'),
      createdAt: now,
      lastOpenedAt: now,
      model: model || null,
      agent: agent || null,
      color: color || '#3b82f6',
    };

    config.workspaces[id] = workspace;
    this._writeConfig(config);

    // Initialize .exsecai/ directory in the workspace folder
    this._initExsecaiDir(resolvedDir);

    return workspace;
  }

  /**
   * Update workspace fields.
   * @param {string} id
   * @param {object} data - Fields to update (name, model, agent, color, kind, owner,
   *   private, visitors). `kind` must be one of WORKSPACE_KINDS; anything else throws.
   *   `owner` is a pack slug that exists in agentsDir, or null to clear; `visitors` an
   *   array of such slugs; `private` a boolean; `pinned` and `hidden` (PANEL_FLAGS) booleans,
   *   where false removes the key. An invalid value throws naming it and
   *   NOTHING is written. (`agent` stays the harness, pi or claude.)
   * @returns {Promise<object>} The updated workspace
   */
  async update(id, data) {
    if (!this.get(id)) throw new Error('Workspace not found');
    if (data.kind !== undefined && !WORKSPACE_KINDS.includes(data.kind)) {
      throw new Error(`Invalid workspace kind ${JSON.stringify(data.kind)}: expected one of ${WORKSPACE_KINDS.join(', ')}`);
    }

    const flagProblem = panelFlagProblem(data);
    if (flagProblem) throw new Error(flagProblem);
    const touchesOwnership = OWNERSHIP_FIELDS.some((k) => data[k] !== undefined);
    if (touchesOwnership) {
      const needsPacks = (data.owner !== undefined && data.owner !== null) || data.visitors !== undefined;
      const problem = ownershipProblem(data, needsPacks ? await this._packs() : []);
      if (problem) throw new Error(problem);
    }

    // Read AFTER the awaits above: the read-modify-write below is synchronous.
    const config = this._readConfig();
    const ws = config.workspaces[id];
    if (!ws) throw new Error('Workspace not found');
    // The map fields (core/workspace-map.js): checked against THIS read of the registry.
    const mapProblem = workspaceMapProblem(data, config, id);
    if (mapProblem) throw new Error(mapProblem);
    const allowedFields = ['name', 'model', 'agent', 'color', 'kind', 'private', 'visitors'];
    for (const key of allowedFields) {
      if (data[key] !== undefined) {
        ws[key] = data[key];
      }
    }
    // A map field is stored only when set; null clears it (the key is absent).
    for (const key of ['description', 'related']) {
      if (data[key] === null) delete ws[key];
      else if (data[key] !== undefined) ws[key] = data[key];
    }
    for (const key of PANEL_FLAGS) {
      if (data[key] === true) ws[key] = true;
      else if (data[key] === false) delete ws[key];
    }
    // Unowned is the ABSENCE of the key (or null in an old record): clearing deletes it.
    if (data.owner === null) delete ws.owner;
    else if (data.owner !== undefined) ws.owner = data.owner;

    this._writeConfig(config);
    if (touchesOwnership && this.routingFile) await writeOwnersBlock(this.routingFile, config);
    return ws;
  }

  /**
   * Remove a workspace from config. Does NOT delete the .exsecai/ directory.
   * @param {string} id
   */
  remove(id) {
    const config = this._readConfig();
    if (!config.workspaces[id]) throw new Error('Workspace not found');
    delete config.workspaces[id];
    this._writeConfig(config);
  }

  /**
   * Update lastOpenedAt timestamp.
   * @param {string} id
   */
  touch(id) {
    const config = this._readConfig();
    const ws = config.workspaces[id];
    if (!ws) throw new Error('Workspace not found');
    ws.lastOpenedAt = new Date().toISOString();
    this._writeConfig(config);
    return ws;
  }

  /**
   * Initialize .exsecai/ directory inside a workspace folder.
   * @param {string} directory - Absolute path to the workspace folder
   */
  _initExsecaiDir(directory) {
    const exsecaiDir = path.join(directory, '.exsecai');
    ensureDir(exsecaiDir);

    // Create default context.md if it doesn't exist
    const contextPath = path.join(exsecaiDir, 'context.md');
    if (!fs.existsSync(contextPath)) {
      atomicWrite(contextPath, DEFAULT_CONTEXT);
    }

    // Create chat-history directory
    ensureDir(path.join(exsecaiDir, 'chat-history'));
  }

  /**
   * Read the context.md file for a workspace.
   * @param {string} id
   * @returns {string} The context content
   */
  readContext(id) {
    const ws = this.get(id);
    if (!ws) throw new Error('Workspace not found');

    const contextPath = path.join(ws.directory, '.exsecai', 'context.md');
    if (!fs.existsSync(contextPath)) {
      return '';
    }
    return fs.readFileSync(contextPath, 'utf8');
  }

  /**
   * Write the context.md file for a workspace.
   * @param {string} id
   * @param {string} content
   */
  writeContext(id, content) {
    const ws = this.get(id);
    if (!ws) throw new Error('Workspace not found');

    const exsecaiDir = path.join(ws.directory, '.exsecai');
    ensureDir(exsecaiDir);
    atomicWrite(path.join(exsecaiDir, 'context.md'), content);
  }

  /**
   * List chat history sessions for a workspace.
   * @param {string} id
   * @returns {Array<{ filename: string, startedAt: string, size: number }>}
   */
  listChatHistory(id) {
    const ws = this.get(id);
    if (!ws) throw new Error('Workspace not found');

    const historyDir = path.join(ws.directory, '.exsecai', 'chat-history');
    if (!fs.existsSync(historyDir)) return [];

    const files = fs.readdirSync(historyDir).filter(f => f.endsWith('.jsonl'));
    return files.map(f => {
      const filePath = path.join(historyDir, f);
      const stat = fs.statSync(filePath);
      // Extract timestamp from filename: session-{timestamp}.jsonl
      const match = f.match(/^session-(\d+)/);
      const startedAt = match ? new Date(parseInt(match[1])).toISOString() : stat.birthtime.toISOString();
      return {
        filename: f,
        startedAt,
        size: stat.size,
      };
    }).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
}
