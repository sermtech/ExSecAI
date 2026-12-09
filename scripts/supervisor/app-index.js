/**
 * app-index.js -- the SINGLE definition site for "what app entities exist and
 * where". Every kind reuses an existing reader (see the per-kind comments
 * below); this module adds no new storage and no new registry -- only a
 * uniform {id, name, status, signal, path} view over readers that already
 * exist, plus the char-capped prompt block (`buildAppMap`) that is meant to be
 * injected whole into a system prompt.
 *
 * Design: docs/plans/2026-09-16-agent-self-knowledge.md (step 2). This module
 * implements the four query functions the plan calls `app_index`; wiring it
 * into the shared tool set and into bootstrap-context.js is NOT done here.
 *
 * Robustness contract: one broken or missing registry must not take out the
 * whole index. Every per-kind reader below is called through a try/catch --
 * a kind whose directory is missing or whose file is corrupt reports count 0
 * (and, from `listKinds`, an `error` string on that kind only); every other
 * kind keeps working.
 */

import fs from 'fs';
import path from 'path';

import { createWorkspaceContext } from '../dashboard/server/lib/workspace-context.js';
import { scanTasks } from '../core/task-scanner.js';
import { forEachPromptFile, parsePromptFromFile } from '../core/prompt-catalog.js';
import { parseTaskField } from '../core/parse-task.js';
import { parseAgentFile } from '../core/agent-file.js';
import { agentFile, isPackFolder } from '../core/agent-pack.js';
import { WorkspaceManager } from '../dashboard/server/lib/workspace-manager.js';
import { listThreads, threadsDirOf } from '../dashboard/server/lib/thread-store.js';
import { relatedOf, parentsOf, childrenOf } from '../core/workspace-map.js';

/** Order here is the order every rendered listing uses. */
export const KIND_NAMES = [
  'task', 'prompt', 'agent', 'workspace', 'thread',
  'ralph', 'automation', 'workflow', 'council', 'chat',
];

const APP_MAP_MAX_CHARS = 1500;
const DEFAULT_LIMIT = 40;

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

/** JSON.parse that returns `fallback` on a missing or corrupt file, never throws. */
function tryReadJson(filePath, fallback) {
  try {
    return readJson(filePath);
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Per-kind readers. Each returns Array<{id, name, status, signal, path, ...}>.
// ---------------------------------------------------------------------------

/** `task` -> scripts/core/task-scanner.js#scanTasks, which already walks every
 * registered project subfolder under TASKS/. Reused whole, not reimplemented. */
function listTasks(ctx) {
  return scanTasks(ctx.tasksDir, ctx.configDir).map((t) => ({
    id: t.name,
    name: t.title || t.name,
    status: t.status || 'Unknown',
    signal: [t.type, t.schedule ? `schedule:${t.schedule}` : null].filter(Boolean).join(' ')
      || t.priority || '',
    path: t.filePath,
  }));
}

/** `prompt` -> scripts/core/prompt-catalog.js#forEachPromptFile + parsePromptFromFile
 * (both already exported). Not `readPromptFiles` directly because that helper
 * does not carry the file's own absolute path, which every row here needs. */
function listPrompts(ctx) {
  const rows = [];
  forEachPromptFile(ctx.tasksDir, (filePath, fileName, content) => {
    if (parseTaskField(content, 'Type') !== 'prompt') return;
    const p = parsePromptFromFile(filePath, fileName, content);
    if (!p) return;
    rows.push({
      id: p.id,
      name: p.title,
      status: p.status || 'Unknown',
      signal: p.description || (p.tags?.length ? p.tags.join(', ') : ''),
      path: filePath,
    });
  });
  return rows;
}

/** `agent` -> AGENTS/<slug>/agent.md pack folders (paths from core/agent-pack.js), parsed
 * by scripts/core/agent-file.js#parseAgentFile. A pack that fails to read is skipped
 * rather than failing the whole listing. */
function listAgents(ctx) {
  if (!fs.existsSync(ctx.agentsDir)) return [];
  const rows = [];
  const dirs = fs.readdirSync(ctx.agentsDir, { withFileTypes: true }).filter(isPackFolder);
  for (const d of dirs) {
    try {
      const filePath = agentFile(ctx.agentsDir, d.name);
      const raw = fs.readFileSync(filePath, 'utf8');
      const { frontmatter, body } = parseAgentFile(raw);
      const id = d.name;
      rows.push({
        id,
        name: frontmatter.name || id,
        status: frontmatter.status || 'active',
        signal: frontmatter.description || (body.split(/\r?\n/)[0] || '').slice(0, 80),
        path: filePath,
      });
    } catch {
      continue;
    }
  }
  return rows;
}

/** `workspace` -> scripts/dashboard/server/lib/workspace-manager.js#WorkspaceManager.list().
 * Constructing it has no side effects (no timers, no watchers -- it only holds
 * a config path), and `list()` goes through `readJsonFile`, which already
 * returns the default `{workspaces:{}}` on a corrupt file rather than
 * throwing -- so a broken registry naturally reports 0 workspaces here. */
function listWorkspaces(ctx) {
  const mgr = new WorkspaceManager(path.join(ctx.configDir, 'workspaces.json'));
  return mgr.list().map((w) => ({
    id: w.id,
    name: w.name,
    status: 'active',
    // The description rides in signal so the list shows it and `query` matches it.
    signal: w.description ? `${w.directory} -- ${w.description}` : w.directory,
    path: w.directory,
    description: w.description ?? null,
    owner: w.owner ?? null,
    private: w.private === true,
    related: Array.isArray(w.related) ? w.related.map((/** @type {any} */ l) => l.id) : [],
  }));
}

/** Files an agent should read first in a workspace, in this order, when they exist. */
const WORKSPACE_ENTRY_FILES = ['AGENTS.md', 'CLAUDE.md', 'MEMORY.md', 'memory.md', 'INDEX.md', '.exsecai/context.md'];
const CONTEXT_HEAD_LINES = 40;

/** @param {string} p */
function fileSize(p) {
  try {
    const st = fs.statSync(p);
    return st.isFile() ? st.size : null;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * The rules files that govern `dir`: in each folder from the drive root down to `dir`, its
 * AGENTS.md, or its CLAUDE.md when it has no AGENTS.md. Broad to specific.
 * @param {string} dir
 */
function rulesChain(dir) {
  const folders = [];
  let cur = path.resolve(dir);
  for (;;) {
    folders.unshift(cur);
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  const chain = [];
  for (const f of folders) {
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const p = path.join(f, name);
      const bytes = fileSize(p);
      if (bytes !== null) { chain.push({ path: p.replace(/\\/g, '/'), bytes }); break; }
    }
  }
  return chain;
}

/**
 * The full card for one workspace (app_index kind=workspace id=X): every registry field, its
 * related workspaces in both directions with why, parent and child workspaces, the entry files
 * that exist with sizes, the first lines of .exsecai/context.md and the rules chain. Private
 * workspaces are shown in full: this is the owner's own tool (plan, finding 3).
 * @param {any} ctx
 * @param {string} id
 */
function workspaceCard(ctx, id) {
  const mgr = new WorkspaceManager(path.join(ctx.configDir, 'workspaces.json'));
  const registry = mgr.registry();
  const w = registry.workspaces?.[id];
  if (!w) return null;
  /** @param {any} x */
  const brief = (x) => ({ id: x.id, name: x.name, path: x.directory, private: x.private === true, description: x.description ?? null });
  let directoryExists = false;
  try { directoryExists = fs.statSync(w.directory).isDirectory(); } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') throw e;
  }
  const entryFiles = [];
  let contextHead = null;
  let rules = [];
  if (directoryExists) {
    // Names are matched against the real listing: Windows would report MEMORY.md for memory.md.
    const present = new Set(fs.readdirSync(w.directory));
    for (const name of WORKSPACE_ENTRY_FILES) {
      if (!name.includes('/') && !present.has(name)) continue;
      const bytes = fileSize(path.join(w.directory, name));
      if (bytes !== null) entryFiles.push({ name, bytes });
    }
    if (entryFiles.some((f) => f.name === '.exsecai/context.md')) {
      contextHead = fs.readFileSync(path.join(w.directory, '.exsecai', 'context.md'), 'utf8')
        .split(/\r?\n/).slice(0, CONTEXT_HEAD_LINES).join('\n');
    }
    rules = rulesChain(w.directory);
  }
  return {
    ...w,
    status: 'active',
    path: w.directory,
    directoryExists,
    related: relatedOf(registry, id).map((r) => ({ ...brief(r.ws), why: r.why, direction: r.direction })),
    parents: parentsOf(registry, id).map(brief),
    children: childrenOf(registry, id).map(brief),
    entryFiles,
    contextHead,
    rules,
  };
}

/** `thread` -> scripts/dashboard/server/lib/thread-store.js#listThreads, fanned
 * out across every registered workspace (no cross-workspace index exists
 * there, and per the design doc the fan-out belongs here, not in
 * thread-store.js). One workspace whose directory is gone is skipped, not
 * fatal to the rest. */
function listThreadsAcrossWorkspaces(ctx) {
  const rows = [];
  for (const w of listWorkspaces(ctx)) {
    try {
      for (const t of listThreads(w.path)) {
        rows.push({
          id: t.id,
          name: t.title,
          status: t.status,
          signal: `${t.mode} | ws:${w.name}`,
          path: path.join(threadsDirOf(w.path), t.id),
        });
      }
    } catch {
      continue;
    }
  }
  return rows;
}

/** `ralph` -> the thin pointer files RalphLoopService itself reads
 * (`CONFIG/ralph-loops/<id>.json` -> `{directory}/ralph-loop.json`). Read
 * directly rather than instantiating RalphLoopService, per the task brief's
 * preference for reading files over constructing the service -- though in
 * fact this service starts no timers, so instantiating it would also be
 * safe. (Note: the pointer directory is `CONFIG/ralph-loops`, not
 * `ctx.ralphDir` -- `ctx.ralphDir` is where a loop's own working files live,
 * confirmed against `ralph-loop-service.js`'s constructor.) */
function listRalphLoops(ctx) {
  const loopsDir = path.join(ctx.configDir, 'ralph-loops');
  if (!fs.existsSync(loopsDir)) return [];
  const rows = [];
  for (const f of fs.readdirSync(loopsDir).filter((f) => f.endsWith('.json'))) {
    const pointer = tryReadJson(path.join(loopsDir, f), null);
    if (!pointer || !pointer.directory) continue;
    const dir = path.isAbsolute(pointer.directory)
      ? pointer.directory
      : path.resolve(ctx.dataRoot, pointer.directory);
    const full = tryReadJson(path.join(dir, 'ralph-loop.json'), {});
    rows.push({
      id: pointer.id,
      name: full.name || pointer.id,
      status: full.status || 'unknown',
      signal: full.mode || 'prd',
      path: dir,
    });
  }
  return rows;
}

/** `automation` -> ctx.automationsDir. Two of the three forms per the root
 * AGENTS.md: `<name>.ts` (module) and `<name>/graph.json` (split); the third
 * form, a host workflow, is reported under the `workflow` kind instead
 * (`WORKFLOWS/<name>/workflow.json`), matching the kind split the task asked
 * for. `engine.ts` is the generated scaffold shim and is never a real entry. */
function listAutomations(ctx) {
  const dir = ctx.automationsDir;
  if (!fs.existsSync(dir)) return [];
  const rows = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && e.name.endsWith('.ts')) {
      const id = e.name.replace(/\.ts$/, '');
      if (id === 'engine') continue;
      rows.push({ id, name: id, status: 'defined', signal: 'module', path: path.join(dir, e.name) });
    } else if (e.isDirectory()) {
      const graphPath = path.join(dir, e.name, 'graph.json');
      if (!fs.existsSync(graphPath)) continue;
      const graph = tryReadJson(graphPath, {});
      rows.push({
        id: e.name,
        name: graph.label || e.name,
        status: 'defined',
        signal: 'split',
        path: path.join(dir, e.name),
      });
    }
  }
  return rows;
}

/** `workflow` -> ctx.workflowsDir. `.templates` is the shipped-template seed
 * directory (ensure-workspace.js), never a workflow, and is excluded. */
function listWorkflows(ctx) {
  const dir = ctx.workflowsDir;
  if (!fs.existsSync(dir)) return [];
  const rows = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === '.templates') continue;
    const wfPath = path.join(dir, e.name, 'workflow.json');
    if (!fs.existsSync(wfPath)) continue;
    const wf = tryReadJson(wfPath, null);
    if (!wf) continue;
    const state = tryReadJson(path.join(dir, e.name, 'workflow-state.json'), {});
    rows.push({
      id: e.name,
      name: wf.name || e.name,
      status: state.status || 'not_started',
      signal: `${(wf.phases || []).length} phases`,
      path: path.join(dir, e.name),
    });
  }
  return rows;
}

/** `council` -> ctx.councilsDir, one subdirectory per council holding
 * `council.json`. No shared reader exists for this today (checked
 * council-service.js -- it is lifecycle/CRUD, not a directory scan), so this
 * is the one kind with no precedent to reuse. */
function listCouncils(ctx) {
  const dir = ctx.councilsDir;
  if (!fs.existsSync(dir)) return [];
  const rows = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const cPath = path.join(dir, e.name, 'council.json');
    const c = tryReadJson(cPath, null);
    if (!c) continue;
    rows.push({
      id: e.name,
      name: c.name || e.name,
      status: c.status || 'unknown',
      signal: c.question || '',
      path: path.join(dir, e.name),
    });
  }
  return rows;
}

/** `chat` -> ctx.chatSessionsDir, one JSON file per session. */
function listChats(ctx) {
  const dir = ctx.chatSessionsDir;
  if (!fs.existsSync(dir)) return [];
  const rows = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const c = tryReadJson(path.join(dir, f), null);
    if (!c) continue;
    rows.push({
      id: c.id || f.replace(/\.json$/, ''),
      name: c.title || c.id || f,
      status: c.archived ? 'archived' : 'active',
      signal: `${(c.messages || []).length} messages`,
      path: path.join(dir, f),
    });
  }
  return rows;
}

const READERS = {
  task: listTasks,
  prompt: listPrompts,
  agent: listAgents,
  workspace: listWorkspaces,
  thread: listThreadsAcrossWorkspaces,
  ralph: listRalphLoops,
  automation: listAutomations,
  workflow: listWorkflows,
  council: listCouncils,
  chat: listChats,
};

function resolveCtx(dataRoot) {
  return createWorkspaceContext(dataRoot);
}

/**
 * @param {string} dataRoot
 * @returns {Array<{kind: string, count: number, error?: string}>}
 */
export function listKinds(dataRoot) {
  const ctx = resolveCtx(dataRoot);
  return KIND_NAMES.map((kind) => {
    try {
      return { kind, count: READERS[kind](ctx).length };
    } catch (e) {
      return { kind, count: 0, error: e.message };
    }
  });
}

/**
 * @param {string} dataRoot
 * @param {string} kind
 * @param {{query?: string, limit?: number}} [opts]
 * @returns {{rows: Array<{id,name,status,signal,path}>, total: number, shown: number,
 *   error?: string, validKinds?: string[]}}
 */
export function listEntities(dataRoot, kind, opts = {}) {
  const { query, limit = DEFAULT_LIMIT } = opts;
  if (!READERS[kind]) {
    return { rows: [], total: 0, shown: 0, validKinds: [...KIND_NAMES] };
  }
  const ctx = resolveCtx(dataRoot);
  let rows;
  try {
    rows = READERS[kind](ctx);
  } catch (e) {
    return { rows: [], total: 0, shown: 0, error: e.message };
  }
  if (query) {
    const q = query.toLowerCase();
    rows = rows.filter((r) => (r.name || '').toLowerCase().includes(q) || (r.signal || '').toLowerCase().includes(q));
  }
  const total = rows.length;
  const sliced = rows.slice(0, limit);
  return {
    rows: sliced.map((r) => ({ id: r.id, name: r.name, status: r.status, signal: r.signal, path: r.path })),
    total,
    shown: sliced.length,
  };
}

/**
 * @param {string} dataRoot
 * @param {string} kind
 * @param {string} id
 * @returns {object|null} the full record (including its absolute path), or null
 */
export function getEntity(dataRoot, kind, id) {
  if (!READERS[kind]) return null;
  const ctx = resolveCtx(dataRoot);
  if (kind === 'workspace') return workspaceCard(ctx, id);
  let rows;
  try {
    rows = READERS[kind](ctx);
  } catch {
    return null;
  }
  return rows.find((r) => r.id === id) || null;
}

/**
 * Build the tiny always-present orientation block meant for injection into a
 * system prompt. HARD-CAPPED at APP_MAP_MAX_CHARS; over budget, lines are
 * dropped least-important-first, but the DATA_ROOT line and the final
 * "Call app_index" line are never dropped.
 *
 * @param {string} dataRoot
 * @returns {string}
 */
export function buildAppMap(dataRoot) {
  const ctx = resolveCtx(dataRoot);
  const counts = Object.fromEntries(listKinds(dataRoot).map((k) => [k.kind, k.count]));

  const header = `--- App Map (generated ${new Date().toISOString()}, do not hand-edit) ---`;
  const rootLine = `DATA_ROOT: ${ctx.dataRoot}   Dashboard: http://127.0.0.1:3001`;
  const tasksLine = `TASKS/ ${counts.task} tasks, ${counts.prompt} saved prompts (TASKS/PROMPTS/)`;
  const midLine = `AGENTS/ ${counts.agent} roles | WORKFLOWS/ ${counts.workflow} | AUTOMATIONS/ ${counts.automation} | COUNCILS/ ${counts.council}`;
  const wsLine = `workspaces/ ${counts.workspace} (threads live in <ws>/.exsecai/threads/)`;
  const ralphLine = `RALPH/ ${counts.ralph} loops | CHAT-SESSIONS/ ${counts.chat} | MEMORY/ (search it with memory_search)`;
  const callLine = 'Call app_index to list or open any of these. Do not guess paths.';
  const footer = '--- End App Map ---';

  // Least-important-first drop order. header/rootLine/callLine/footer never drop.
  const dropOrder = [ralphLine, wsLine, midLine, tasksLine];
  let body = [header, rootLine, tasksLine, midLine, wsLine, ralphLine, callLine, footer];
  let text = body.join('\n');
  let i = 0;
  while (text.length > APP_MAP_MAX_CHARS && i < dropOrder.length) {
    const victim = dropOrder[i];
    body = body.filter((l) => l !== victim);
    text = body.join('\n');
    i++;
  }
  return text;
}
