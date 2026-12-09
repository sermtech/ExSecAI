/**
 * agent-context.js -- context-injection levels for the workspace agent.
 *
 * The workspace agent can run at one of four context-injection levels. Before
 * each turn the manager asks buildAgentContextPrefix() for a prefix string to
 * prepend to the user's prompt. The level -> sources mapping is:
 *
 *   none     -> nothing injected ('')
 *   minimal  -> workspace context.md block only
 *   standard -> minimal + a [Relevant memory] block (memorySearch(query))
 *   full     -> minimal + a larger [Relevant memory] block (memorySearch(query, { full:true }))
 *
 * The memory lookup is INJECTED (the `memorySearch` fn) so this module stays
 * pure and testable: the manager wires the real shared memory index by default;
 * tests pass a fake. When memorySearch is absent or returns nothing, the memory
 * block is simply omitted (the workspace context.md block still applies).
 *
 * The returned prefix, when non-empty, ends with a separator so the user's
 * prompt reads as a distinct [Task] section. '' is returned when there is
 * nothing to inject.
 */
import fs from 'fs';
import path from 'path';
import { buildWorkspaceMap, workspaceByDir } from '../../../core/workspace-map.js';
import { createWorkspaceContext } from './workspace-context.js';
import { WorkspaceManager } from './workspace-manager.js';

/** Valid context-injection levels, lowest -> highest. */
export const CONTEXT_LEVELS = ['none', 'minimal', 'standard', 'full'];

/** Cap on how many memory results we fold into the prefix per level. */
const MEMORY_RESULTS_STANDARD = 6;
const MEMORY_RESULTS_FULL = 12;

/**
 * Read <wsDir>/.exsecai/context.md and return a `[Workspace Context]...[Task]`
 * block, or '' when the file is missing or empty. Delegated threads use this
 * reader too (thread-manager.js#_contextPrefix), so both see the same block.
 * @param {string} wsDir
 * @returns {string}
 */
export function readContextBlock(wsDir) {
  const contextPath = path.join(wsDir, '.exsecai', 'context.md');
  let content;
  try {
    content = fs.readFileSync(contextPath, 'utf8').trim();
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
  if (!content) return '';
  return `[Workspace Context]\n${content}\n\n[Task]\n`;
}

/** @param {string} dataRoot */
function readRegistry(dataRoot) {
  return new WorkspaceManager(path.join(createWorkspaceContext(dataRoot).configDir, 'workspaces.json')).registry();
}

/**
 * The [Workspaces] block (core/workspace-map.js) for registered workspace `workspaceId`, read
 * fresh from the data root's registry. '' when the id is not registered: the map describes
 * registered workspaces only.
 * @param {string} dataRoot
 * @param {string} workspaceId
 * @returns {string}
 */
export function workspaceMapFor(dataRoot, workspaceId) {
  const registry = readRegistry(dataRoot);
  if (!registry.workspaces?.[workspaceId]) return '';
  return buildWorkspaceMap(registry, workspaceId);
}

/**
 * The same block for the workspace registered at folder `dir` (councils hold only a folder).
 * '' when no workspace is registered there.
 * @param {string} dataRoot
 * @param {string} dir
 * @returns {string}
 */
export function workspaceMapForDir(dataRoot, dir) {
  const registry = readRegistry(dataRoot);
  const ws = workspaceByDir(registry, dir);
  return ws ? buildWorkspaceMap(registry, ws.id) : '';
}

/**
 * Build the Excalidraw drawings grounding note: a SOFT-DEFAULT standing
 * instruction telling the workspace agent where drawings meant for this
 * workspace should land, so they surface in the Draw tab / are linkable from a
 * lesson. It is a DEFAULT, not a lock -- the agent may still export elsewhere.
 * The Excalidraw skill itself is untouched (portable); this note is workspace
 * context layered on top, and the manager only asks for it when the skill is
 * actually present (skill-gated), so a portable/other-agent use is unaffected.
 * @param {string} wsDir
 * @returns {string} A note block ending with a blank-line separator.
 */
export function buildDrawingGroundingNote(wsDir) {
  const drawingsPath = path.join(wsDir, '.exsecai', 'drawings').replace(/\\/g, '/');
  return [
    '[Drawings]',
    'You have the Excalidraw skill (CLI: `npx -y mcp-excalidraw-server`). When a drawing is',
    `meant for THIS workspace, export it BY DEFAULT to ${drawingsPath}/<name>.excalidraw`,
    '(name = letters, digits, spaces, hyphen or underscore; no file extension in the name and no',
    'path separators) so it appears in the workspace Draw tab and can be linked from a lesson. You',
    'may still export elsewhere when a task requires it. Do not use the `share` command (uploads to',
    'excalidraw.com) for local work.',
    '',
    '',
  ].join('\n');
}

/**
 * Normalize one memory result into a single line of text. Results may carry
 * `text` or `content`; anything else is ignored.
 * @param {{text?:string, content?:string}} r
 * @returns {string}
 */
function resultLine(r) {
  if (!r) return '';
  let raw = '';
  if (r.text != null) raw = r.text;
  else if (r.content != null) raw = r.content;
  return String(raw).trim();
}

/**
 * Build a `[Relevant memory]` block from a list of memory results. Returns ''
 * when there is nothing usable.
 * @param {Array<{text?:string, content?:string}>} results
 * @param {number} limit
 * @returns {string}
 */
function memoryBlock(results, limit) {
  if (!Array.isArray(results) || results.length === 0) return '';
  const lines = results
    .slice(0, limit)
    .map(resultLine)
    .filter(Boolean);
  if (lines.length === 0) return '';
  return `[Relevant memory]\n${lines.map((l) => `- ${l}`).join('\n')}\n\n`;
}

/**
 * Build the context-injection prefix for the workspace agent.
 *
 * @param {string} wsDir       Workspace directory.
 * @param {string} level       One of CONTEXT_LEVELS (unknown -> treated as 'none').
 * @param {string} query       The user's prompt text (drives the memory lookup).
 * @param {object} [deps]
 * @param {(query:string, opts?:{full?:boolean}) => (Array|Promise<Array>)} [deps.memorySearch]
 *   Returns memory results ({text|content,...}[]). Absent => no memory block.
 * @param {boolean} [deps.hasDrawingSkill] When true, prepend the Excalidraw
 *   drawings grounding note (a standing soft-default). Skill-gated by the caller.
 *   Suppressed at level 'none' (which means: inject nothing at all).
 * @returns {Promise<string>} The prefix to prepend ('' when nothing to inject).
 */
export async function buildAgentContextPrefix(wsDir, level, query, { memorySearch, hasDrawingSkill } = {}) {
  if (level === 'none' || !CONTEXT_LEVELS.includes(level)) return '';

  // Standing capability note (a soft default), independent of context.md/memory.
  const grounding = hasDrawingSkill ? buildDrawingGroundingNote(wsDir) : '';

  const contextBlock = readContextBlock(wsDir);
  if (level === 'minimal') return grounding + contextBlock;

  // standard / full: workspace context + a memory block.
  let memBlock = '';
  if (typeof memorySearch === 'function') {
    const full = level === 'full';
    const limit = full ? MEMORY_RESULTS_FULL : MEMORY_RESULTS_STANDARD;
    const results = await memorySearch(query, { full });
    memBlock = memoryBlock(results, limit);
  }

  return grounding + memBlock + contextBlock;
}
