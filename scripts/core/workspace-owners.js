/**
 * workspace-owners.js -- what an agent OWNS, computed from the workspace registry.
 *
 * ONE definition site: a workspace record in CONFIG/workspaces.json carries
 * `owner: <agent pack slug>`, optional `private: boolean` and `visitors: [<slug>]`.
 * (Its `agent` field is the HARNESS, pi or claude; never an owner.) A record with no
 * owner is UNOWNED -- no `owner` key or `owner: null` -- and that is a decided meaning.
 * Agent packs hold no machine paths: "my projects" is `ownedWorkspaces` over the registry.
 *
 * `registry` below is the file shape `{ workspaces: { <id>: record } }`.
 * Writing the owners block into MEMORY/routing.md lives here too, so the route and
 * the CLI (both through WorkspaceManager.update) share one renderer.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { slugProblem } from './agent-pack-validate.js';

export const OWNERS_BEGIN = '<!-- owners:begin -->';
export const OWNERS_END = '<!-- owners:end -->';

/** @param {{ workspaces?: Record<string, any> } | null | undefined} registry */
function records(registry) {
  return Object.values(registry?.workspaces || {});
}

/**
 * The workspaces an agent owns, sorted by name.
 * @param {{ workspaces?: Record<string, any> }} registry
 * @param {string} slug
 * @returns {any[]}
 */
export function ownedWorkspaces(registry, slug) {
  return records(registry)
    .filter((w) => typeof w.owner === 'string' && w.owner === slug)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/**
 * Why an ownership write is refused, or null. Checks shape, slug rule and that each
 * named pack exists. Only the keys present in `data` are checked.
 * @param {{ owner?: unknown, private?: unknown, visitors?: unknown }} data
 * @param {Set<string> | string[]} packs slugs of the installed packs
 * @returns {string | null}
 */
export function ownershipProblem(data, packs) {
  const known = new Set(packs);
  /** @param {unknown} slug @param {string} what */
  const check = (slug, what) => {
    if (typeof slug !== 'string') return `${what} must be a pack name, got ${JSON.stringify(slug)}`;
    const bad = slugProblem(slug);
    if (bad) return `${what}: ${bad}`;
    if (!known.has(slug)) return `${what}: no agent pack named "${slug}"`;
    return null;
  };
  if (data.owner !== undefined && data.owner !== null) {
    const p = check(data.owner, 'owner');
    if (p) return p;
  }
  if (data.private !== undefined && typeof data.private !== 'boolean') {
    return `private must be true or false, got ${JSON.stringify(data.private)}`;
  }
  if (data.visitors !== undefined) {
    if (!Array.isArray(data.visitors)) return 'visitors must be an array of pack names';
    for (const v of data.visitors) {
      const p = check(v, 'visitors');
      if (p) return p;
    }
  }
  return null;
}

/**
 * The reference check for one record: non-null when its owner names a pack that is gone.
 * @param {{ owner?: unknown }} ws
 * @param {Set<string> | string[]} packs
 * @returns {string | null}
 */
export function ownerError(ws, packs) {
  if (ws.owner === undefined || ws.owner === null) return null;
  const owner = String(ws.owner);
  return new Set(packs).has(owner) ? null : `owner "${owner}" has no agent pack`;
}

/** One line of text: newlines and runs of blanks folded. @param {unknown} s */
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();

/**
 * The generated owners block, markers included, joined with `\n`. Lists only owned
 * workspaces; an unowned project has no line.
 * @param {{ workspaces?: Record<string, any> }} registry
 * @returns {string}
 */
export function renderOwnersBlock(registry) {
  const owned = records(registry)
    .filter((w) => typeof w.owner === 'string' && w.owner)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const lines = [
    OWNERS_BEGIN,
    'Owners -- generated from CONFIG/workspaces.json; do not edit. A project listed here has an owner agent; a project not listed is unowned.',
    '',
  ];
  if (!owned.length) lines.push('(no project has an owner)');
  for (const w of owned) {
    let line = `- ${oneLine(w.name)} | workspace/${w.id} | owner ${w.owner}`;
    if (w.private === true) line += ' | private';
    if (Array.isArray(w.visitors) && w.visitors.length) line += ` | visitors ${w.visitors.join(', ')}`;
    lines.push(line);
  }
  lines.push(OWNERS_END);
  return lines.join('\n');
}

/**
 * Put the owners block into routing.md text: replace what sits between the markers,
 * or append the markers at the end when absent. Everything outside is untouched and
 * the file's line ending (CRLF or LF) is kept.
 * @param {string} text
 * @param {{ workspaces?: Record<string, any> }} registry
 * @returns {string}
 */
export function applyOwnersBlock(text, registry) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const block = renderOwnersBlock(registry).split('\n').join(eol);
  const begin = text.indexOf(OWNERS_BEGIN);
  const end = text.indexOf(OWNERS_END);
  if (begin !== -1 && end > begin) {
    return text.slice(0, begin) + block + text.slice(end + OWNERS_END.length);
  }
  if (begin !== -1 || end !== -1) {
    throw new Error(`routing file has only one of ${OWNERS_BEGIN} / ${OWNERS_END}; fix it by hand`);
  }
  if (text === '') return block + eol;
  const sep = text.endsWith('\n') ? eol : eol + eol;
  return text + sep + block + eol;
}

/**
 * Rewrite the owners block in a routing file (created, with just the block, when absent).
 * @param {string} routingFile
 * @param {{ workspaces?: Record<string, any> }} registry
 */
export async function writeOwnersBlock(routingFile, registry) {
  let text = '';
  try {
    text = await fs.readFile(routingFile, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') throw e;
    await fs.mkdir(path.dirname(routingFile), { recursive: true });
  }
  await fs.writeFile(routingFile, applyOwnersBlock(text, registry), 'utf8');
}

/**
 * Where Chief's routing file lives: `routing.md` in the data root's MEMORY folder.
 * @param {string} memoryDir the data context's memoryDir
 */
export const routingFilePath = (memoryDir) => path.join(memoryDir, 'routing.md');
