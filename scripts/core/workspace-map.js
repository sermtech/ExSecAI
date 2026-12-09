/**
 * workspace-map.js -- what every agent knows about the OTHER workspaces.
 *
 * Design: docs/plans/2026-12-07-workspace-map.md. Pure functions over the registry in its file
 * shape `{ workspaces: { <id>: record } }` (CONFIG/workspaces.json, written by
 * dashboard/server/lib/workspace-manager.js). This file is the ONE definition site for:
 *   - the two map fields on a record: `description` (what it holds) and `related`
 *     (`[{id, why}]`, stored once on one side, shown from both sides);
 *   - parent/child between workspaces, derived from folder nesting (never stored);
 *   - the `[Workspaces]` block a workspace agent, thread or council sees;
 *   - the rule line telling an agent where to save what it learns.
 *
 * `private` (core/workspace-owners.js) has no enforcement anywhere; here it means: inside ANOTHER
 * workspace's block a private workspace shows its name and id only, and it is never listed as a
 * parent or child. The owner's own tools (app_index) show it in full.
 */

export const WORKSPACE_DESCRIPTION_MAX = 160;
export const WORKSPACE_WHY_MAX = 80;
/** Hard cap on the [Workspaces] block. About 250 tokens is the usual size; this is the ceiling. */
export const WORKSPACE_MAP_MAX_CHARS = 2500;

/** The rule line every [Workspaces] block ends with (owner decision 2026-12-07). */
export const WORKSPACE_WRITE_RULE = 'Save information in the workspace that owns its subject, even if it is not this one. '
  + 'Before writing there, read its AGENTS.md rules (app_index kind=workspace id=X lists them). '
  + 'Tell the owner the file you wrote. Ask first when the subject\'s home is unclear, when the target is private, '
  + 'or when the path is under a vault/ folder. Add new files or append to existing notes; ask before rewriting '
  + 'another workspace\'s files (another agent may be working there).';

/**
 * Normalise a directory for COMPARISON only -- never for filesystem access. Separators folded,
 * trailing ones dropped, lower-cased (the registry holds both `E:/PROJECTS` and `e:/projects`).
 * @param {unknown} dir
 * @returns {string|null} null when there is nothing to compare
 */
export function dirKey(dir) {
  if (typeof dir !== 'string') return null;
  const key = dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return key === '' ? null : key;
}

/** @param {{ workspaces?: Record<string, any> } | null | undefined} registry */
function records(registry) {
  return Object.values(registry?.workspaces || {});
}

/**
 * Why `data`'s map fields cannot be written to workspace `selfId`, or null. Only keys present in
 * `data` are checked; `null` clears a field and is always allowed.
 * @param {{ description?: unknown, related?: unknown }} data
 * @param {{ workspaces?: Record<string, any> }} registry
 * @param {string} selfId
 * @returns {string|null}
 */
export function workspaceMapProblem(data, registry, selfId) {
  const d = data.description;
  if (d !== undefined && d !== null) {
    if (typeof d !== 'string') return `description must be text, got ${JSON.stringify(d)}`;
    if (d.length > WORKSPACE_DESCRIPTION_MAX) return `description is ${d.length} characters; the limit is ${WORKSPACE_DESCRIPTION_MAX}`;
  }
  const rel = data.related;
  if (rel === undefined || rel === null) return null;
  if (!Array.isArray(rel)) return 'related must be a list of {id, why}';
  const seen = new Set();
  for (const link of rel) {
    if (!link || typeof link !== 'object' || typeof link.id !== 'string') return 'related: each link needs an id';
    if (typeof link.why !== 'string') return `related ${link.id}: why must be text`;
    if (link.why.length > WORKSPACE_WHY_MAX) return `related ${link.id}: why is ${link.why.length} characters; the limit is ${WORKSPACE_WHY_MAX}`;
    if (link.id === selfId) return 'related: a workspace cannot link to itself';
    if (!registry?.workspaces?.[link.id]) return `related: no workspace with id "${link.id}"`;
    if (seen.has(link.id)) return `related: "${link.id}" is listed twice`;
    seen.add(link.id);
  }
  return null;
}

/**
 * Links of workspace `id` in both directions. A link stored on both sides is shown once, as 'out'.
 * Links to a workspace that is no longer registered are skipped.
 * @param {{ workspaces?: Record<string, any> }} registry
 * @param {string} id
 * @returns {Array<{ws: any, why: string, direction: 'out'|'in'}>}
 */
export function relatedOf(registry, id) {
  const all = registry?.workspaces || {};
  const self = all[id];
  if (!self) throw new Error(`No workspace with id "${id}"`);
  /** @type {Array<{ws: any, why: string, direction: 'out'|'in'}>} */
  const out = [];
  const seen = new Set();
  for (const l of Array.isArray(self.related) ? self.related : []) {
    if (!all[l.id] || seen.has(l.id)) continue;
    seen.add(l.id);
    out.push({ ws: all[l.id], why: l.why || '', direction: /** @type {const} */ ('out') });
  }
  for (const w of records(registry)) {
    if (w.id === id || seen.has(w.id) || !Array.isArray(w.related)) continue;
    const l = w.related.find((/** @type {any} */ x) => x && x.id === id);
    if (!l) continue;
    seen.add(w.id);
    out.push({ ws: w, why: l.why || '', direction: /** @type {const} */ ('in') });
  }
  return out;
}

/** @param {string|null} childKey @param {string|null} parentKey */
const isInside = (childKey, parentKey) => !!childKey && !!parentKey && childKey.startsWith(parentKey + '/');

/**
 * Registered workspaces whose folder holds this one, broadest first.
 * @param {{ workspaces?: Record<string, any> }} registry
 * @param {string} id
 * @returns {any[]}
 */
export function parentsOf(registry, id) {
  const self = registry?.workspaces?.[id];
  if (!self) throw new Error(`No workspace with id "${id}"`);
  const k = dirKey(self.directory);
  return records(registry)
    .filter((w) => w.id !== id && isInside(k, dirKey(w.directory)))
    .sort((a, b) => dirKey(a.directory).length - dirKey(b.directory).length);
}

/**
 * Registered workspaces directly inside this one: no other registered workspace sits between.
 * @param {{ workspaces?: Record<string, any> }} registry
 * @param {string} id
 * @returns {any[]}
 */
export function childrenOf(registry, id) {
  const self = registry?.workspaces?.[id];
  if (!self) throw new Error(`No workspace with id "${id}"`);
  const k = dirKey(self.directory);
  const inside = records(registry).filter((w) => w.id !== id && isInside(dirKey(w.directory), k));
  return inside
    .filter((w) => !inside.some((o) => o.id !== w.id && isInside(dirKey(w.directory), dirKey(o.directory))))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
const fwd = (p) => String(p).replace(/\\/g, '/');

/** One workspace line. `full`: with path and description; private others never get them. */
function line(w, { star = false, why = '', desc = true } = {}) {
  const head = `${star ? '*' : '-'} ${oneLine(w.name)} (${w.id})`;
  if (w.private === true && !star) return `${head} private${why ? ` [${oneLine(why)}]` : ''}`;
  let s = `${head} ${fwd(w.directory)}`;
  if (desc) s += ` -- ${w.description ? oneLine(w.description) : '(no description)'}`;
  if (why) s += ` [${oneLine(why)}]`;
  return s;
}

/**
 * The [Workspaces] block for an agent working in workspace `currentId`: the current workspace
 * (starred), its related workspaces with why, its parent and child workspaces, a count of the rest
 * with the app_index hint, and the write rule. Over WORKSPACE_MAP_MAX_CHARS the descriptions go
 * first (parents/children, then related), then the parent/child lines, then related lines from
 * the end (counted, pointing at the card); the current line and the rule always stay.
 * @param {{ workspaces?: Record<string, any> }} registry
 * @param {string} currentId
 * @returns {string} ends with a blank line
 */
export function buildWorkspaceMap(registry, currentId) {
  const cur = registry?.workspaces?.[currentId];
  if (!cur) throw new Error(`buildWorkspaceMap: no workspace with id "${currentId}"`);
  const related = relatedOf(registry, currentId);
  const relIds = new Set(related.map((r) => r.ws.id));
  const family = [...parentsOf(registry, currentId), ...childrenOf(registry, currentId)]
    .filter((w) => w.private !== true && !relIds.has(w.id));
  const shown = 1 + related.length + family.length;
  const others = records(registry).length - shown;

  const render = ({ relDesc, famDesc, famShown, relMax = related.length }) => {
    const out = ['[Workspaces]', 'You are working in:', line(cur, { star: true })];
    if (related.length) {
      out.push('Related:');
      for (const r of related.slice(0, relMax)) out.push(line(r.ws, { why: r.why, desc: relDesc }));
      if (relMax < related.length) out.push(`(${related.length - relMax} more related: app_index kind=workspace id=${currentId})`);
    }
    if (famShown && family.length) {
      out.push('Parent and child folders:');
      for (const w of family) out.push(line(w, { desc: famDesc }));
    }
    const hidden = famShown ? others : others + family.length;
    if (hidden > 0) out.push(`${hidden} other workspace${hidden === 1 ? '' : 's'}: call app_index kind=workspace to list them, with id=X for one.`);
    out.push(WORKSPACE_WRITE_RULE);
    return out.join('\n') + '\n\n';
  };
  for (const opts of [
    { relDesc: true, famDesc: true, famShown: true },
    { relDesc: true, famDesc: false, famShown: true },
    { relDesc: false, famDesc: false, famShown: true },
    { relDesc: false, famDesc: false, famShown: false },
  ]) {
    const text = render(opts);
    if (text.length <= WORKSPACE_MAP_MAX_CHARS) return text;
  }
  // Still over: keep as many related lines as fit; the card lists the rest.
  for (let n = related.length - 1; n >= 0; n--) {
    const text = render({ relDesc: false, famDesc: false, famShown: false, relMax: n });
    if (text.length <= WORKSPACE_MAP_MAX_CHARS) return text;
  }
  throw new Error(`buildWorkspaceMap: the block for "${currentId}" is over ${WORKSPACE_MAP_MAX_CHARS} characters with no related lines`);
}

/**
 * The registry record for the workspace whose folder is `dir`, or null.
 * @param {{ workspaces?: Record<string, any> }} registry
 * @param {string} dir
 */
export function workspaceByDir(registry, dir) {
  const k = dirKey(dir);
  if (!k) return null;
  return records(registry).find((w) => dirKey(w.directory) === k) || null;
}
