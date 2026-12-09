import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import os from 'os';
import { createRequire } from 'module';
import { agentFile } from './agent-pack.js';
import { parseAgentFile } from './agent-file.js';
import { slugProblem } from './agent-pack-validate.js';

// archiver ships CommonJS; load it through createRequire for reliable ESM interop.
// Under some loaders (tsx) require returns a namespace object, so normalize to
// the callable factory.
const require = createRequire(import.meta.url);
const archiverMod = require('archiver');

// archiver v8 exports format classes (ZipArchive, ...) rather than a callable
// default. Older versions export a vending function. Support both shapes.
function newArchive(opts) {
  if (typeof archiverMod.ZipArchive === 'function') return new archiverMod.ZipArchive(opts);
  if (typeof archiverMod === 'function') return archiverMod('zip', opts);
  if (typeof archiverMod.create === 'function') return archiverMod.create('zip', opts);
  if (typeof archiverMod.default === 'function') return archiverMod.default('zip', opts);
  throw new Error('archiver: no usable export found');
}

/**
 * Shared read-side catalog for skills and agents, spanning app-local and global
 * roots (Global Pi, Global Claude, Claude plugin marketplaces). Powers the
 * Skills/Agents list endpoints and the download endpoints.
 *
 * Design notes:
 * - Skills are FOLDERS containing SKILL.md; many app entries are Windows
 *   junctions into Global Pi, so `absDir` is always realpath'd -- a downloaded
 *   zip must carry the real target's files, not a dangling link.
 * - App agents are pack folders AGENTS/<slug>/agent.md (editable); global
 *   "agents" are flat Claude Code plugin .md files (read-only, `external`).
 * - Dedup: skills by folder name (first root wins), agents by composite id.
 * - Download endpoints resolve names ONLY against this catalog (never by joining
 *   a raw URL param into a path), which is the traversal boundary.
 */

// Directories never worth shipping in a portable zip.
const IGNORE_DIRS = new Set(['node_modules', '.git', '.venv', '__pycache__']);

/**
 * A description is ONE line in a list. Plugin agents write "Use this agent ...\n\n<example>..."
 * as a quoted YAML scalar whose backslash-n stays LITERAL here, so cut at the first literal
 * backslash-n, real newline or <example>, and drop the scalar's own quotes.
 */
function cutDescription(desc) {
  const quote = /^["']/.test(desc) ? desc[0] : '';
  const body = quote ? desc.slice(1) : desc;
  const end = body.search(/\\n|\n|<example>/);
  const cut = end === -1 ? body : body.slice(0, end);
  return (quote && cut.endsWith(quote) ? cut.slice(0, -1) : cut).trim();
}

function firstMeaningfulLine(raw) {
  // Normalize CRLF so frontmatter and heading anchors match on Windows files.
  const content = raw.replace(/\r\n/g, '\n');
  // Prefer YAML frontmatter `description:`; else first line under `## Instructions`
  // or `## Role`; else the first non-empty, non-heading line.
  const fm = content.match(/^---\n([\s\S]*?)\n---/);
  if (fm) {
    // Capture the description value including YAML block-scalar continuation
    // lines (indented), then strip a leading `>`/`|` indicator and collapse.
    const m = fm[1].match(/^description:[ \t]*(.*(?:\n[ \t]+.*)*)/m);
    if (m) {
      const desc = m[1]
        .replace(/^[|>][-+0-9]*[ \t]*/, '')
        .split('\n').map(s => s.trim()).filter(Boolean).join(' ').trim();
      if (desc) return cutDescription(desc);
    }
  }
  const section = content.match(/## (?:Instructions|Role)\n([^\n]+)/);
  if (section) return section[1].trim();
  // Fallback: first meaningful line of the BODY (frontmatter block stripped so we
  // never surface a raw `name:`/`tools:` field).
  const body = content.replace(/^---\n[\s\S]*?\n---\n?/, '');
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (t && !t.startsWith('#')) return t;
  }
  return '';
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

/**
 * Resolve the ordered skill roots. App roots come first so anything the app
 * already surfaces stays editable (matching current behavior); global-only
 * skills are appended read-only.
 * @param {{ appSkillDirs?: string[], homedir?: string }} opts
 * @returns {Array<{dir:string, source:string, editable:boolean}>}
 */
export function resolveSkillRoots({ appSkillDirs = [], homedir = os.homedir() } = {}) {
  const roots = [];
  for (const dir of appSkillDirs) {
    const norm = dir.replace(/\\/g, '/');
    const source = norm.includes('/.pi/') ? 'App (.pi)' : norm.includes('/.claude/') ? 'App (.claude)' : 'App';
    roots.push({ dir, source, editable: true });
  }
  roots.push({ dir: path.join(homedir, '.pi', 'agent', 'skills'), source: 'Global Pi', editable: false });
  roots.push({ dir: path.join(homedir, '.claude', 'skills'), source: 'Global Claude', editable: false });
  return roots;
}

/**
 * Scan resolved roots for skills (folders with SKILL.md). Deduped by folder
 * name, first root wins. Gating on SKILL.md (not Dirent type) so junctions and
 * symlinks are handled transparently.
 * @param {Array<{dir:string, source:string, editable:boolean}>} roots
 */
export function listSkillsFromRoots(roots) {
  const out = [];
  const seen = new Set();
  for (const { dir, source, editable } of roots) {
    let names;
    try {
      if (!fs.existsSync(dir)) continue;
      names = fs.readdirSync(dir);
    } catch { continue; }
    for (const name of names) {
      if (seen.has(name)) continue;
      const entryDir = path.join(dir, name);
      const skillMd = path.join(entryDir, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;
      let absDir;
      try { absDir = fs.realpathSync(entryDir); } catch { absDir = entryDir; }
      let raw = '';
      try { raw = fs.readFileSync(skillMd, 'utf8'); } catch { /* keep '' */ }
      out.push(skillEntry({ name, source, editable, absDir, raw }));
      seen.add(name);
    }
  }
  return out;
}

/**
 * The ONE place a skill entry is shaped. Both scanners (sync and async) feed it
 * raw I/O results and nothing else, so they cannot drift apart.
 */
function skillEntry({ name, source, editable, absDir, raw }) {
  return { name, source, editable, absDir, oneLiner: firstMeaningfulLine(raw) };
}

async function pathExists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

/**
 * Async twin of listSkillsFromRoots: same result, no event-loop blocking. Roots
 * are walked in order (first root wins on a name clash); the entries inside one
 * root are read concurrently.
 */
export async function listSkillsFromRootsAsync(roots) {
  const out = [];
  const seen = new Set();
  for (const { dir, source, editable } of roots) {
    let names;
    try { names = await fsp.readdir(dir); } catch { continue; }
    const fresh = names.filter(name => !seen.has(name));
    const found = await Promise.all(fresh.map(async (name) => {
      const entryDir = path.join(dir, name);
      const skillMd = path.join(entryDir, 'SKILL.md');
      if (!(await pathExists(skillMd))) return null;
      let absDir;
      try { absDir = await fsp.realpath(entryDir); } catch { absDir = entryDir; }
      let raw = '';
      try { raw = await fsp.readFile(skillMd, 'utf8'); } catch { /* keep '' */ }
      return skillEntry({ name, source, editable, absDir, raw });
    }));
    for (const entry of found) {
      if (entry) { out.push(entry); seen.add(entry.name); }
    }
  }
  return out;
}

export function listSkills(opts = {}) {
  return listSkillsFromRoots(resolveSkillRoots(opts));
}

export function findSkillInRoots(roots, name) {
  if (!name || typeof name !== 'string') return null;
  return listSkillsFromRoots(roots).find(s => s.name === name) || null;
}

export function findSkill(name, opts = {}) {
  return findSkillInRoots(resolveSkillRoots(opts), name);
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

/**
 * Resolve agent roots: the app AGENTS/ dir (editable) plus one flat root per
 * Claude plugin that ships agents, discovered under
 * <claudePluginsRoot>/marketplaces/<mp>/plugins/<plugin>/agents. Pi global
 * agents (~/.pi/agent/agents) are included if present.
 * @param {{ agentsDir?:string, homedir?:string, claudePluginsRoot?:string }} opts
 */
export function resolveAgentRoots({ agentsDir, homedir = os.homedir(), claudePluginsRoot } = {}) {
  const roots = [];
  if (agentsDir) roots.push({ dir: agentsDir, source: 'App', editable: true });

  const piAgents = path.join(homedir, '.pi', 'agent', 'agents');
  if (fs.existsSync(piAgents)) roots.push({ dir: piAgents, source: 'Global Pi', editable: false });

  const marketplaces = marketplacesDir(homedir, claudePluginsRoot);
  if (fs.existsSync(marketplaces)) {
    for (const mp of safeReaddir(marketplaces)) {
      const pluginsDir = path.join(marketplaces, mp, 'plugins');
      if (!fs.existsSync(pluginsDir)) continue;
      for (const plugin of safeReaddir(pluginsDir)) {
        const agentsSubdir = path.join(pluginsDir, plugin, 'agents');
        if (fs.existsSync(agentsSubdir)) {
          roots.push({ dir: agentsSubdir, source: plugin, editable: false });
        }
      }
    }
  }
  return roots;
}

function safeReaddir(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

async function safeReaddirAsync(dir) {
  try { return await fsp.readdir(dir); } catch { return []; }
}

function marketplacesDir(homedir, claudePluginsRoot) {
  return path.join(claudePluginsRoot || path.join(homedir, '.claude', 'plugins'), 'marketplaces');
}

/** Async twin of resolveAgentRoots: same roots in the same order. */
export async function resolveAgentRootsAsync({ agentsDir, homedir = os.homedir(), claudePluginsRoot } = {}) {
  const roots = [];
  if (agentsDir) roots.push({ dir: agentsDir, source: 'App', editable: true });

  const piAgents = path.join(homedir, '.pi', 'agent', 'agents');
  if (await pathExists(piAgents)) roots.push({ dir: piAgents, source: 'Global Pi', editable: false });

  const marketplaces = marketplacesDir(homedir, claudePluginsRoot);
  for (const mp of await safeReaddirAsync(marketplaces)) {
    const pluginsDir = path.join(marketplaces, mp, 'plugins');
    const plugins = await safeReaddirAsync(pluginsDir);
    const withAgents = await Promise.all(plugins.map(async (plugin) => {
      const agentsSubdir = path.join(pluginsDir, plugin, 'agents');
      return (await pathExists(agentsSubdir)) ? { dir: agentsSubdir, source: plugin, editable: false } : null;
    }));
    roots.push(...withAgents.filter(Boolean));
  }
  return roots;
}

/**
 * Merge agents across roots. The App root lists PACK folders (`<slug>/agent.md`);
 * plugin/global roots list flat `.md` files and are `external` (read-only). App agents
 * get id === name; external agents get id `<source>:<name>`. Deduped by id (first wins).
 * @param {Array<{dir:string, source:string, editable:boolean}>} roots
 */
export function listAgentsFromRoots(roots) {
  const out = [];
  const seen = new Set();
  for (const { dir, source, editable } of roots) {
    for (const entryName of safeReaddir(dir)) {
      const head = agentHead(entryName, { dir, source, editable });
      if (!head || seen.has(head.id)) continue;
      let raw = '';
      try {
        raw = fs.readFileSync(head.absFile, 'utf8');
      } catch (e) {
        if (isNotAPack(e, editable)) continue;
        /* external file: keep '' */
      }
      out.push(agentEntry(head, raw));
      seen.add(head.id);
    }
  }
  return out;
}

/** An editable-root entry with no readable agent.md (a flat file, a stray folder) is not a pack. */
function isNotAPack(e, editable) {
  return editable && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
}

/**
 * Pure: the identity of an agent, or null when the entry is not one. In the editable
 * (App) root an entry is a pack FOLDER whose agent.md the caller then reads; in an
 * external root it is a flat `.md` file.
 */
function agentHead(entryName, { dir, source, editable }) {
  if (editable) {
    if (slugProblem(entryName)) return null; // also `_archive` and dot folders (isPackFolderName)
    return {
      id: entryName, name: entryName, source, editable: true, external: false,
      absFile: agentFile(dir, entryName), fileName: 'agent.md',
    };
  }
  if (!entryName.endsWith('.md')) return null;
  const name = entryName.replace(/\.md$/, '');
  if (name.toUpperCase() === 'README') return null;
  return {
    id: `${source}:${name}`, name, source, editable: false, external: true,
    absFile: path.join(dir, entryName), fileName: entryName,
  };
}

/** The ONE place an agent entry is shaped; shared by the sync and async scanners. */
function agentEntry(head, raw) {
  if (!head.editable) return { ...head, oneLiner: firstMeaningfulLine(raw) };
  // A pack: agent.md has ONE parser (agent-file.js); its description is a required key, and a
  // pack without one (a broken pack) shows the first line of its body instead.
  const { frontmatter, body } = parseAgentFile(raw);
  return { ...head, oneLiner: frontmatter.description ? cutDescription(frontmatter.description) : firstMeaningfulLine(body) };
}

/** Async twin of listAgentsFromRoots: same result, files within a root read concurrently. */
export async function listAgentsFromRootsAsync(roots) {
  const out = [];
  const seen = new Set();
  for (const { dir, source, editable } of roots) {
    const heads = [];
    for (const entryName of await safeReaddirAsync(dir)) {
      const head = agentHead(entryName, { dir, source, editable });
      if (head && !seen.has(head.id) && !heads.some(h => h.id === head.id)) heads.push(head);
    }
    const entries = await Promise.all(heads.map(async (head) => {
      let raw = '';
      try {
        raw = await fsp.readFile(head.absFile, 'utf8');
      } catch (e) {
        if (isNotAPack(e, editable)) return null;
        /* external file: keep '' */
      }
      return agentEntry(head, raw);
    }));
    for (const entry of entries) { if (entry) { out.push(entry); seen.add(entry.id); } }
  }
  return out;
}

export function listAgents(opts = {}) {
  return listAgentsFromRoots(resolveAgentRoots(opts));
}

export function findAgentInRoots(roots, id) {
  if (!id || typeof id !== 'string') return null;
  return listAgentsFromRoots(roots).find(a => a.id === id) || null;
}

export function findAgent(id, opts = {}) {
  return findAgentInRoots(resolveAgentRoots(opts), id);
}

// ---------------------------------------------------------------------------
// Catalog cache (keeps the scan off the request path)
// ---------------------------------------------------------------------------

/**
 * Cache one async catalog listing.
 * - The first get() awaits `load`; concurrent get()s share that single call. A
 *   failed first load rejects (there is no stale value to fall back on) and the
 *   next get() tries again.
 * - Within `maxAgeMs` get() returns the cached value without calling `load`.
 * - Past it, get() returns the stale value AT ONCE and starts ONE background
 *   reload. If that reload fails it is logged with console.error and the stale
 *   value stays; every later get() starts another attempt, so a broken
 *   scan is retried and reported rather than served silently forever.
 * - invalidate() (call it after every write) drops the value: the next get()
 *   awaits a fresh load. A load already in flight when invalidate() runs may
 *   have read before the write, so its result is discarded.
 * No filesystem watcher on purpose: the global roots are junction trees and a
 * watcher holds one OS handle per entry.
 * @template T
 * @param {{ load: () => Promise<T>, maxAgeMs?: number, now?: () => number }} opts
 */
export function createCatalogCache({ load, maxAgeMs = 30_000, now = Date.now }) {
  let value;
  let hasValue = false;
  let loadedAt = 0;
  let inflight = null;
  let generation = 0;

  function reload() {
    const gen = generation;
    const p = Promise.resolve().then(load).then((v) => {
      if (gen === generation) { value = v; hasValue = true; loadedAt = now(); }
      return v;
    });
    inflight = p;
    const clear = () => { if (inflight === p) inflight = null; };
    p.then(clear, clear);
    return p;
  }

  return {
    async get() {
      if (hasValue && now() - loadedAt < maxAgeMs) return value;
      if (hasValue) {
        if (!inflight) {
          reload().catch((err) => {
            console.error('[catalog-cache] background reload failed:', err && err.message);
          });
        }
        return value;
      }
      return inflight || reload();
    },
    invalidate() {
      generation += 1;
      hasValue = false;
      value = undefined;
      inflight = null;
    },
  };
}

// ---------------------------------------------------------------------------
// Zip helpers (archiver; caller pipes to res)
// ---------------------------------------------------------------------------

/**
 * Recursively list the files that should be shipped for a folder, skipping
 * IGNORE_DIRS. Pure and testable. `statSync` follows symlinks/junctions so a
 * junctioned skill's real contents are collected.
 * @param {string} absDir
 * @param {string} [prefix] entry-name prefix (usually the skill folder name)
 * @returns {Array<{abs:string, name:string}>}
 */
export function collectFolderEntries(absDir, prefix = '') {
  const entries = [];
  const walk = (dir, rel) => {
    for (const name of safeReaddir(dir)) {
      if (IGNORE_DIRS.has(name)) continue;
      const abs = path.join(dir, name);
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      const relPath = rel ? `${rel}/${name}` : name;
      if (st.isDirectory()) walk(abs, relPath);
      else if (st.isFile()) entries.push({ abs, name: prefix ? `${prefix}/${relPath}` : relPath });
    }
  };
  walk(absDir, '');
  return entries;
}

/**
 * Build a zip archive of one or more folders. Each item's real folder contents
 * are placed under `name/`, excluding IGNORE_DIRS. Returns an un-finalized
 * archiver instance; caller does archive.pipe(res) then archive.finalize().
 * @param {Array<{absDir:string, name:string}>} items
 */
export function createFolderZip(items) {
  const archive = newArchive({ zlib: { level: 6 } });
  for (const { absDir, name } of items) {
    for (const e of collectFolderEntries(absDir, name)) archive.file(e.abs, { name: e.name });
  }
  return archive;
}

/**
 * Build a zip archive of individual files packed under given entry names.
 * @param {Array<{abs:string, name:string}>} files
 */
export function createFileZip(files) {
  const archive = newArchive({ zlib: { level: 6 } });
  for (const { abs, name } of files) {
    archive.file(abs, { name });
  }
  return archive;
}

/**
 * Stream a (not-yet-finalized) archiver instance to an Express response as a
 * downloadable zip, cleaning up on error. finalize() rejections surface via the
 * 'error' listener, so its promise is swallowed to avoid an unhandled rejection.
 * @param {import('express').Response} res
 * @param {import('archiver').Archiver} archive
 * @param {string} filename
 */
export function streamZip(res, archive, filename) {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  archive.on('error', (err) => {
    console.error('zip error:', err.message);
    if (!res.headersSent) res.status(500).json({ error: 'zip failed' });
    else res.destroy(err);
  });
  archive.pipe(res);
  archive.finalize().catch(() => {});
}
