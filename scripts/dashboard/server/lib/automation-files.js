/**
 * automation-files.js -- the authored files of an automation folder (`rules/`,
 * `templates/`, `data/`) and the files a run produced (`runs/<id>/work/`), for the
 * canvas's Files and Runs panels.
 *
 * ---------------------------------------------------------------------------
 * TWO SEPARATE SURFACES, ONE PATH RULE
 * ---------------------------------------------------------------------------
 *
 * AUTHORED FILES are what the owner (or a node's `{{ file "x" }}`) reads and edits:
 * text only, never the wiring or code (`graph.json`, `layout.json`, `*.ts`), never
 * `runs/` or `state/` (those have their own routes and belong to the engine).
 * The list, the read and the write share ONE predicate, so a file the list hides
 * cannot be read or written by naming it.
 *
 * RUN FILES are everything under a run's own folder -- `work/` (what an agent or a
 * `file` node produced) beside `run.json`, `run-record.json` and
 * `node-outputs.json` -- of any type, read-only, paths relative to the RUN folder
 * (`work/index.html`), and served with headers that make an agent-written HTML page
 * safe to open in a tab (below).
 *
 * Both take a client-supplied relative path, which is a trust boundary. The rule:
 *   1. the string is checked segment by segment (no `..`, no dot-entries, no `:`,
 *      no `~`, no trailing dot or space, no Windows device names) -- because on
 *      Windows `graph.json.`, `graph.json::$DATA` and `GRAPH~1.JSO` all name
 *      `graph.json`, and a name comparison alone would not see it;
 *   2. it is resolved through `core/safe-path.js#resolveWithin`, which realpaths
 *      both sides, so a junction inside the folder that points outside is refused;
 *   3. a listing never follows a link.
 *
 * ---------------------------------------------------------------------------
 * SERVING AGENT-WRITTEN HTML
 * ---------------------------------------------------------------------------
 *
 * A page an agent wrote is untrusted code, and this server also answers the
 * dashboard's own API from the same origin. Every run file is sent with
 * `Content-Security-Policy: sandbox allow-scripts`, which gives the page an opaque
 * origin: its scripts run (a three.js game works) but it cannot read the
 * dashboard's storage or the API's responses. `nosniff` stops a `.txt` being
 * reinterpreted as script; anything not on the content-type list is sent as an
 * attachment.
 */

import fs from 'fs';
import path from 'path';

import { atomicWrite } from '../../../core/file-ops.js';
import { PathEscapeError, resolveWithin } from '../../../core/safe-path.js';
import { AutomationError } from './automation-error.js';

/** Extensions an AUTHORED file may have: text a person edits. Code is deliberately absent. */
const TEXT_EXTENSIONS = new Set(['.md', '.txt', '.csv', '.tsv', '.json', '.yaml', '.yml', '.html', '.htm', '.css', '.xml']);
/** Names an authored file may never be, anywhere in the folder (compared lower-case). */
const PROTECTED_BASENAMES = new Set(['graph.json', 'layout.json']);
/** Top-level folders that belong to the engine. */
const ENGINE_DIRS = new Set(['runs', 'state']);

/** The size cap for reading or writing one authored file. */
export const MAX_TEXT_BYTES = 1024 * 1024;
/** The size cap for serving one run file. */
export const MAX_RUN_FILE_BYTES = 25 * 1024 * 1024;
const MAX_LIST_FILES = 5000;
const MAX_LIST_DEPTH = 8;
const MAX_PATH_CHARS = 300;

const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/**
 * Validate a client-supplied RELATIVE path (forward slashes) and return its
 * segments. Throws a 400 naming the rule.
 */
function segmentsOf(rel, what) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > MAX_PATH_CHARS) {
    throw new AutomationError(`${what} must be a relative path of at most ${MAX_PATH_CHARS} characters`, 400);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(rel)) {
    throw new AutomationError(`${what} may not hold control characters or backslashes (use "/")`, 400);
  }
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) {
    throw new AutomationError(`${what} "${rel}" is absolute; paths are relative to the folder`, 400);
  }
  const segments = rel.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new AutomationError(`${what} "${rel}" has an empty, "." or ".." segment`, 400);
    }
    if (seg.startsWith('.')) throw new AutomationError(`${what} "${rel}": names starting with "." are never served`, 400);
    if (seg.includes(':') || seg.includes('~') || /[. ]$/.test(seg) || DEVICE_NAME.test(seg)) {
      throw new AutomationError(`${what} "${rel}": "${seg}" is not a portable file name (no ":", "~", trailing "." or space, or device names)`, 400);
    }
  }
  return segments;
}

/** Is a relative path (already segment-checked) an authored, text-ish, non-engine file? */
function authoredProblem(segments) {
  const base = segments[segments.length - 1].toLowerCase();
  if (segments.length > 1 && ENGINE_DIRS.has(segments[0].toLowerCase())) {
    return `"${segments[0]}/" belongs to the engine and has its own routes`;
  }
  if (PROTECTED_BASENAMES.has(base)) return `"${base}" is the automation's wiring, saved from the canvas, not here`;
  if (base.endsWith('.ts')) return 'code (.ts) is edited from the Code tab, not here';
  if (!TEXT_EXTENSIONS.has(path.extname(base))) {
    return `only text files can be opened here (${[...TEXT_EXTENSIONS].join(' ')})`;
  }
  return null;
}

/** A `..`-free, realpath-contained absolute path, or a 400. */
function contain(root, rel) {
  try {
    return resolveWithin(root, rel);
  } catch (err) {
    if (err instanceof PathEscapeError) throw new AutomationError(err.message, 400);
    throw err;
  }
}

/** The folder of a SPLIT automation, or a 404/409. */
function folderOf(forms, name) {
  if (forms.hasModule) {
    throw new AutomationError(`"${name}" is a module automation; it has no folder of files`, 409);
  }
  if (!forms.hasSplit) throw new AutomationError(`automation "${name}" not found`, 404);
  return forms.splitDir;
}

/**
 * Walk `root` under `startRel` (forward-slash, may be ''), returning
 * `{path, size, mtimeMs}` for every regular file `accept(relSegments)` allows.
 * Never follows a link (a junction reads as a symbolic link to `readdir`), skips
 * dot-entries, and is bounded in depth and count.
 */
function walk(root, startRel, accept) {
  const out = [];
  const visit = (rel, depth) => {
    if (depth > MAX_LIST_DEPTH) return;
    const dir = rel === '' ? root : path.join(root, ...rel.split('/'));
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const childRel = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name === 'node_modules') continue;
        if (rel === '' && ENGINE_DIRS.has(e.name.toLowerCase()) && accept.skipEngine) continue;
        visit(childRel, depth + 1);
      } else if (e.isFile() && accept(childRel.split('/'))) {
        if (out.length >= MAX_LIST_FILES) {
          throw new AutomationError(`more than ${MAX_LIST_FILES} files here; narrow the folder`, 413);
        }
        const st = fs.statSync(path.join(dir, e.name));
        out.push({ path: childRel, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  visit(startRel, startRel === '' ? 0 : startRel.split('/').length);
  return out;
}

/**
 * `GET /:name/files?dir=` -- authored text files, recursive under `dir` (default:
 * the whole folder), paths relative to the automation folder.
 */
export function listAutomationFiles({ forms, name, dir }) {
  const root = folderOf(forms, name);
  let startRel = '';
  if (dir !== undefined && dir !== '') {
    const segments = segmentsOf(dir, '"dir"');
    if (ENGINE_DIRS.has(segments[0].toLowerCase())) {
      throw new AutomationError(`"dir" ${dir}: "${segments[0]}/" belongs to the engine and has its own routes`, 400);
    }
    startRel = segments.join('/');
    const abs = contain(root, startRel);
    if (!fs.existsSync(abs)) return { files: [] };
    if (!fs.statSync(abs).isDirectory()) throw new AutomationError(`"dir" ${dir} is not a folder`, 400);
  }
  const accept = (segments) => authoredProblem(segments) === null;
  accept.skipEngine = true;
  return { files: walk(root, startRel, accept) };
}

/** Resolve and vet one authored file path. Returns `{root, rel, abs}`. */
function authoredTarget(forms, name, rel) {
  const root = folderOf(forms, name);
  const segments = segmentsOf(rel, '"path"');
  const problem = authoredProblem(segments);
  if (problem) throw new AutomationError(`"path" ${rel}: ${problem}`, 400);
  return { root, rel: segments.join('/'), abs: contain(root, segments.join('/')) };
}

/** `GET /:name/file?path=` -- one authored file's text. */
export function readAutomationFile({ forms, name, path: rel }) {
  const { rel: clean, abs } = authoredTarget(forms, name, rel);
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch (err) {
    if (err.code === 'ENOENT') throw new AutomationError(`no file "${clean}" in "${name}"`, 404);
    throw err;
  }
  if (!st.isFile()) throw new AutomationError(`"${clean}" is not a plain file`, 400);
  if (st.size > MAX_TEXT_BYTES) throw new AutomationError(`"${clean}" is ${st.size} bytes; the limit is ${MAX_TEXT_BYTES}`, 413);
  const buf = fs.readFileSync(abs);
  if (buf.includes(0)) throw new AutomationError(`"${clean}" is not a text file`, 415);
  return { path: clean, content: buf.toString('utf8'), size: st.size, mtimeMs: st.mtimeMs };
}

/**
 * `PUT /:name/file` -- create or replace one authored text file.
 *
 * `expectedMtimeMs`, when sent, must equal the file's current mtime (409 carrying
 * `current`, the file as it is now, otherwise); omitted, the write is
 * last-write-wins. A file that does not exist yet cannot carry one. `createOnly:
 * true` is the other guard, for a NEW file: it refuses (409) if the path already
 * exists, so two "New file" clicks on one name cannot silently replace each other.
 * The answer is the
 * file as saved plus `created`, which the route turns into 201 or 200.
 */
export function writeAutomationFile({ forms, name, input }) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new AutomationError('the request body must be {path, content, expectedMtimeMs?}', 400);
  }
  if (typeof input.content !== 'string') throw new AutomationError('"content" must be a string', 400);
  if (input.content.includes('\u0000')) throw new AutomationError('"content" may not contain NUL', 400);
  const bytes = Buffer.byteLength(input.content, 'utf8');
  if (bytes > MAX_TEXT_BYTES) throw new AutomationError(`"content" is ${bytes} bytes; the limit is ${MAX_TEXT_BYTES}`, 413);
  if (input.expectedMtimeMs !== undefined && input.expectedMtimeMs !== null
    && (typeof input.expectedMtimeMs !== 'number' || !Number.isFinite(input.expectedMtimeMs))) {
    throw new AutomationError('"expectedMtimeMs" must be a number when sent', 400);
  }
  if (input.createOnly !== undefined && typeof input.createOnly !== 'boolean') {
    throw new AutomationError('"createOnly" must be a boolean when sent', 400);
  }
  const { rel, abs } = authoredTarget(forms, name, input.path);

  let existing = null;
  try {
    existing = fs.lstatSync(abs);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (existing && !existing.isFile()) throw new AutomationError(`"${rel}" is not a plain file`, 400);
  if (existing && input.createOnly === true) {
    throw new AutomationError(`"${rel}" already exists. Nothing was written.`, 409);
  }
  if (existing === null && typeof input.expectedMtimeMs === 'number') {
    throw new AutomationError(`"${rel}" does not exist yet, so it cannot carry an expectedMtimeMs`, 409);
  }
  if (existing && typeof input.expectedMtimeMs === 'number' && existing.mtimeMs !== input.expectedMtimeMs) {
    const err = new AutomationError(`"${rel}" changed on disk since you opened it. Nothing was written.`, 409);
    err.current = readAutomationFile({ forms, name, path: rel });
    throw err;
  }

  fs.mkdirSync(path.dirname(abs), { recursive: true });
  // The folder now exists, so the containment check is repeated against what is
  // REALLY on disk: `mkdir -p` may have walked through a link.
  contain(forms.splitDir, rel);
  atomicWrite(abs, input.content);
  return { ...readAutomationFile({ forms, name, path: rel }), created: existing === null };
}

// ---------------------------------------------------------------------------
// run files
// ---------------------------------------------------------------------------

/**
 * Content types a run file is served as. Anything not listed is sent as
 * `text/plain` -- never sniffed, never executed -- so `.html` is the ONLY type a
 * browser renders as a page. Scripts, styles, JSON and images are typed so a
 * multi-file page (a game) can load its own siblings.
 */
const RUN_FILE_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
});

/**
 * `GET /:name/runs/:runId/files` -- every file under the run's folder, recursive,
 * paths relative to the RUN folder (`work/index.html`, `run.json`).
 */
export function listRunFiles({ runDir }) {
  return { files: walk(runDir, '', () => true) };
}

/**
 * One run file, ready to send: `{abs, contentType, size, name}`. `rel` is relative to
 * the RUN folder.
 */
export function resolveRunFile({ runDir, rel }) {
  const segments = segmentsOf(rel, 'the file path');
  const abs = contain(runDir, segments.join('/'));
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch (err) {
    if (err.code === 'ENOENT') throw new AutomationError(`no file "${segments.join('/')}" in this run`, 404);
    throw err;
  }
  if (st.isSymbolicLink() || !st.isFile()) throw new AutomationError(`"${segments.join('/')}" is not a plain file`, 400);
  if (st.size > MAX_RUN_FILE_BYTES) throw new AutomationError(`"${segments.join('/')}" is ${st.size} bytes; the limit is ${MAX_RUN_FILE_BYTES}`, 413);
  return {
    abs,
    contentType: RUN_FILE_TYPES[path.extname(abs).toLowerCase()] ?? 'text/plain; charset=utf-8',
    size: st.size,
    name: segments[segments.length - 1],
  };
}
