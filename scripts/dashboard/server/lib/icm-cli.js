/**
 * The dashboard's ONLY door onto ICM flows and runs: spawn the
 * `exsecai-ralph-icm` skill's `icm.py` and hand back its JSON.
 *
 * The server never parses an ICM file itself (D2 in the skill's
 * `docs/VISION.md`): `inspect` and `library` already
 * resolve pieces, segments, ticks and drift, and a second reader here would be
 * a second copy of the format that starts to disagree with the first. Listing
 * reads directory NAMES only, and `readText` returns a markdown file verbatim.
 *
 * Every caller-supplied path must sit inside the skill repo or the data root,
 * checked with `core/safe-path.js#resolveWithin` (realpath on both sides, so a
 * junction cannot hide an escape).
 *
 * The spawn is modelled on `google-cli.js#runGoogleBatch`: `uv` with an argv
 * LIST and no shell, so a path with spaces stays one argument.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { killTree as posixKillTree } from '../../../core/kill-tree.js';

import { resolveWithin, PathEscapeError } from '../../../core/safe-path.js';
import { ServiceError } from '../../../core/service-error.js';

const TIMEOUT_MS = 60_000;
/** How deep under `RALPH/` a `runs/` folder may sit: RALPH/<series>/<project>/runs/<run>. */
const RUN_SEARCH_DEPTH = 4;

/**
 * Exit 3: the file's sha is no longer the one the caller read (`current.sha256` is the new one), or, with
 * `exists` (`new-flow`), the kit is already there.
 */
export class IcmConflictError extends ServiceError {
  constructor(sha256, exists = false) {
    super(exists ? 'already exists' : 'changed on disk since it was read', 409);
    this.current = exists ? { sha256, exists: true } : { sha256 };
  }
}

/** A write the CLI refused as invalid (exit 1). `current.errors` are its validation errors. */
export class IcmInvalidError extends ServiceError {
  constructor(errors, extra = {}) {
    super(`invalid: ${errors.join('; ')}`, 422);
    this.current = { errors, ...extra };
  }
}

/** What a refused `copy-step` or `rename-flow` adds beside its errors (`projects`, `runs`: what uses the flow), so the page can offer the fix without a second call. */
const INVALID_EXTRAS = ['missing_params', 'source_defaults', 'suggest', 'projects', 'runs'];

/** The CLI ran and failed, or answered with something that is not JSON. 502: the fault is upstream of the route. */
export class IcmCliError extends ServiceError {
  constructor(message) {
    super(message, 502);
  }
}

/**
 * @param {{ skillDir: string, dataRoot: string, spawnImpl?: typeof spawn, timeoutMs?: number }} opts
 */
export function createIcmCli({ skillDir, dataRoot, spawnImpl = spawn, timeoutMs = TIMEOUT_MS }) {
  /**
   * @param {string[]} args
   * @param {{ input?: string, write?: boolean, invalidOk?: boolean }} [opts] - `input` goes to stdin;
   *   `write` maps the write commands' exit codes (3 conflict 409, 1 invalid 422, 2 config 500).
   *   `invalidOk`: exit 1 with `{"ok": false, ...}` on stdout is an ANSWER, not a failure --
   *   `inspect` reports an invalid flow that way, with everything it could still resolve.
   */
  function run(args, { input, write = false, invalidOk = false } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawnImpl('uv', ['run', '--project', skillDir, 'python', '-X', 'utf8', path.join(skillDir, 'icm.py'), ...args], {
        cwd: skillDir,
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      });
      // Not spawn's own `timeout`: it kills `uv` only, and the Python child can
      // live on and finish its os.replace after the route has answered 502.
      const timer = setTimeout(() => {
        killTree(child);
        reject(new IcmCliError(`icm.py ${args[0]} timed out after ${timeoutMs}ms and was killed`
          + (write ? '; the write may have landed, re-inspect before retrying' : '')));
      }, timeoutMs);
      if (input !== undefined) {
        // icm.py can exit before reading (a bad argument), and an unheard pipe error crashes the server.
        child.stdin.on('error', (err) => reject(new IcmCliError(`icm.py ${args[0]} did not take its input: ${err.message}`)));
        child.stdin.write(input);
        child.stdin.end();
      }
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', (err) => { clearTimeout(timer); reject(new IcmCliError(`icm.py could not start: ${err.message}`)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (write && (code === 1 || code === 3)) {
          let body;
          try { body = JSON.parse(stdout); } catch {
            return reject(new IcmCliError(`icm.py ${args[0]} exited ${code} without JSON: ${(stderr || stdout).trim().slice(0, 2000)}`));
          }
          if (code === 3) return reject(new IcmConflictError(body.sha256, body.exists === true));
          const extra = Object.fromEntries(INVALID_EXTRAS.filter((k) => k in body).map((k) => [k, body[k]]));
          return reject(new IcmInvalidError(body.errors ?? [], extra));
        }
        if (write && code === 2) {
          return reject(new ServiceError(`icm.py ${args[0]} config error: ${(stderr || stdout).trim().slice(0, 2000)}`, 500));
        }
        if (invalidOk && code === 1) {
          let body = null;
          try { body = JSON.parse(stdout); } catch { /* not JSON: falls through to the error below */ }
          if (body && body.ok === false) return resolve(body);
        }
        if (code !== 0) {
          return reject(new IcmCliError(`icm.py ${args[0]} exited ${code}: ${(stderr || stdout).trim().slice(0, 2000)}`));
        }
        try { resolve(JSON.parse(stdout)); } catch {
          reject(new IcmCliError(`icm.py ${args[0]} output is not JSON: ${stdout.slice(0, 200)}`));
        }
      });
    });
  }

  /** Kill `uv` AND its Python child: on Windows killing the parent leaves the child running. */
  function killTree(child) {
    if (process.platform === 'win32') {
      // An argv list straight to CreateProcess: no shell, so no MSYS path rewriting of /T.
      const killer = spawnImpl('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
      killer.on('error', () => child.kill('SIGKILL'));
    } else {
      posixKillTree(child.pid).catch((err) => {
        console.error(`[icm-cli] stopping the process tree of pid ${child.pid} failed: ${err.message}`);
      });
    }
  }

  // One promise chain per target file: `icm.py` checks the sha, validates (slow),
  // then replaces the file, so two writes in flight could both pass the check.
  const writeChains = new Map();
  function serialized(file, fn) {
    const prev = writeChains.get(file) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    writeChains.set(file, tail);
    tail.then(() => { if (writeChains.get(file) === tail) writeChains.delete(file); });
    return next;
  }

  // Real paths, because `inspect` reports pieces by REAL path while the skill is
  // usually reached through a `.pi/skills` junction.
  let realRoots = null;

  /** The absolute path, if it lies inside the skill repo or the data root; else a 400. */
  async function bound(p) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) {
      throw new PathEscapeError('path must be an absolute path inside the ICM skill or the data root');
    }
    realRoots ??= await Promise.all([skillDir, dataRoot].map((r) => fs.realpath(r)));
    for (const root of new Set([skillDir, dataRoot, ...realRoots])) {
      const rel = path.relative(root, p);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return resolveWithin(root, rel);
    }
    throw new PathEscapeError(`"${p}" is outside the ICM skill and the data root`);
  }

  /**
   * `file`'s path segments below `<skill or data root>/<sub>`, or null when it
   * is not inside. `file` is already bounded, so either spelling of a root works.
   */
  function segmentsUnder(file, which, sub) {
    const roots = which === 'skill' ? [skillDir, realRoots[0]] : [dataRoot, realRoots[1]];
    for (const root of new Set(roots)) {
      const rel = path.relative(path.join(root, sub), file);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep);
    }
    return null;
  }

  /** `file` (already bounded) is a `kits/<kit>/FLOW.md`. */
  function isKitFlow(file) {
    const kit = segmentsUnder(file, 'skill', 'kits');
    return !!kit && kit.length === 2 && kit[1] === 'FLOW.md';
  }

  /** A `.md` under the skill's `kits/` or `library/`: all the node view reads. */
  async function boundPiece(p) {
    const file = await bound(p);
    if (path.extname(file).toLowerCase() !== '.md') throw new PathEscapeError('only .md files can be read');
    if (segmentsUnder(file, 'skill', 'kits') || segmentsUnder(file, 'skill', 'library')) return file;
    throw new PathEscapeError(`"${p}" is not under the ICM skill's kits/ or library/`);
  }

  /** What `inspect` takes: a `kits/<kit>/FLOW.md`, or a run folder `RALPH/**\/runs/<run>`. */
  async function boundInspect(p) {
    const file = await bound(p);
    if (isKitFlow(file)) return file;
    const run = segmentsUnder(file, 'data', 'RALPH');
    if (run && run.length >= 2 && run[run.length - 2] === 'runs') return file;
    throw new PathEscapeError(`"${p}" is not a kit FLOW.md or a run folder`);
  }

  /**
   * A path the write commands may touch: a `.md` under the skill's `kits/` or
   * `library/`, or a `PROJECT.md` under the data root.
   */
  async function boundWrite(p) {
    const file = await bound(p);
    if (path.extname(file).toLowerCase() !== '.md') throw new PathEscapeError('only .md files can be written');
    if (segmentsUnder(file, 'skill', 'kits') || segmentsUnder(file, 'skill', 'library')) return file;
    if (path.basename(file) === 'PROJECT.md' && segmentsUnder(file, 'data', '')) return file;
    throw new PathEscapeError(`"${p}" is not a kit, library piece or PROJECT.md`);
  }

  /** A `kits/<kit>/FLOW.md`: what the structure writers take. */
  async function boundKitFlow(p) {
    const file = await boundWrite(p);
    if (!isKitFlow(file)) throw new PathEscapeError('this takes a kit FLOW.md');
    return file;
  }

  async function listKits() {
    const kitsDir = path.join(skillDir, 'kits');
    const entries = await fs.readdir(kitsDir, { withFileTypes: true });
    const flows = [];
    for (const e of entries.filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(kitsDir, e.name, 'FLOW.md');
      if (await exists(file)) flows.push({ name: e.name, path: file });
    }
    return flows;
  }

  const ralphRoot = () => path.join(dataRoot, 'RALPH');

  /** Every `runs/<run>/` holding a `run.json`, under `<dataRoot>/RALPH`. */
  async function listRuns() {
    const ralph = ralphRoot();
    if (!(await exists(ralph))) return [];
    const runs = [];
    async function walk(dir, depth) {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const e of entries.filter((d) => d.isDirectory())) {
        const sub = path.join(dir, e.name);
        if (e.name === 'runs') {
          for (const r of (await fs.readdir(sub, { withFileTypes: true })).filter((d) => d.isDirectory())) {
            const runPath = path.join(sub, r.name);
            if (await exists(path.join(runPath, 'run.json'))) {
              runs.push({ name: r.name, project: path.relative(ralph, dir).split(path.sep).join('/'), path: runPath });
            }
          }
        } else if (depth < RUN_SEARCH_DEPTH && !e.name.startsWith('.')) {
          await walk(sub, depth + 1);
        }
      }
    }
    await walk(ralph, 1);
    // Newest first: run folder names start with their date.
    return runs.sort((a, b) => b.name.localeCompare(a.name) || a.project.localeCompare(b.project));
  }

  return {
    async listFlows() {
      return { flows: await listKits(), runs: await listRuns() };
    },
    /** @param {string} p - a FLOW.md or a run folder */
    async inspect(p) {
      return run(['inspect', '--json', '--', await boundInspect(p)], { invalidOk: true });
    },
    library() {
      return run(['library', '--json']);
    },
    /**
     * `icm.py edit`: one frontmatter change to a FLOW.md under `kits/`.
     * @param {{ path: string, op: string, step: string, value?: string, use?: string, to?: number, expectSha: string }} e
     */
    async edit({ path: p, op, step, value, use, to, expectSha }) {
      if (!EDIT_OPS.has(op)) throw new PathEscapeError(`op must be one of ${[...EDIT_OPS].join(', ')}`);
      requireString(step, 'step');
      requireString(expectSha, 'expectSha');
      const file = await boundWrite(p);
      if (path.basename(file) !== 'FLOW.md') throw new PathEscapeError('edit takes a FLOW.md');
      // `--name=value` and the file after `--`: a value starting with `-` can never be read as an option.
      const args = ['edit', `--op=${op}`, `--step=${step}`];
      if (value !== undefined) args.push(`--value=${value}`);
      if (use !== undefined) args.push(`--use=${use}`);
      if (to !== undefined) args.push(`--to=${to}`);
      return serialized(file, () => run([...args, `--expect-sha=${expectSha}`, '--json', '--', file], { write: true }));
    },
    /**
     * `icm.py write-section`: replace one step's section of a FLOW.md or
     * PROJECT.md, or (`target: 'body'`) a library piece's body. The text goes on stdin.
     * Anything under the skill repo (a kit's FLOW.md, a library piece) is a template
     * shared by every run of it, so it takes `shared: true`, which the client sends
     * only from the kit view (and for a piece, only after its unlock). A run's
     * PROJECT.md never needs it (VISION C7).
     * @param {{ path: string, target: string, text: string, expectSha: string, shared?: boolean }} w
     */
    async writeSection({ path: p, target, text, expectSha, shared }) {
      requireString(target, 'target');
      requireString(expectSha, 'expectSha');
      if (typeof text !== 'string') throw new PathEscapeError('text must be a string');
      const file = await boundWrite(p);
      if ((segmentsUnder(file, 'skill', 'kits') || segmentsUnder(file, 'skill', 'library')) && shared !== true) {
        throw new PathEscapeError('a kit FLOW.md or library piece is a shared template: send shared: true to write it');
      }
      return serialized(file, () => run(['write-section', `--expect-sha=${expectSha}`, '--json', '--', file, target], { input: text, write: true }));
    },
    /**
     * `icm.py refresh` (owner only): rebuild a run's open checklists after its
     * PROJECT.md changed. Exit 1 (refused: another file drifted) is a 422.
     * @param {{ path: string }} r - a run folder
     */
    async refresh({ path: p }) {
      const runDir = await boundInspect(p);
      if (path.basename(runDir) === 'FLOW.md') throw new PathEscapeError('refresh takes a run folder');
      return serialized(runDir, () => run(['refresh', '--json', '--', runDir], { write: true }));
    },
    /**
     * `icm.py new-flow`: create `kits/<slug>/FLOW.md`, or copy kit `from` under a new id. It writes the
     * skill repo, so it takes `shared: true`. The slugs are checked here only because they reach argv;
     * the CLI's own check is the authority (exit 1), and an existing kit is its exit 3 (409, `exists`).
     * @param {{ slug: string, from?: string, shared?: boolean }} f
     */
    async newFlow({ slug, from, shared }) {
      requireShared(shared);
      requireSlug(slug, 'slug');
      if (from !== undefined) requireSlug(from, 'from');
      const args = ['new-flow', ...(from !== undefined ? [`--from=${from}`] : []), '--json', '--', slug];
      return serialized(path.join(skillDir, 'kits', slug), () => run(args, { write: true }));
    },
    /**
     * `icm.py refs` (read-only): the PROJECT.md files and run folders that name kit `slug`. `--root` is
     * the server's own `<dataRoot>/RALPH`, never caller-supplied.
     * @param {{ slug: string }} r
     */
    async refs({ slug }) {
      requireSlug(slug, 'slug');
      return run(['refs', `--root=${ralphRoot()}`, '--json', '--', slug]);
    },
    /**
     * `icm.py delete-flow`: move `kits/<slug>` to the skill's `.trash/`. Shared template, so `shared: true`.
     * Refused like `renameFlow` while a project or run uses it, unless `force`.
     * @param {{ slug: string, expectSha: string, force?: boolean, shared?: boolean }} d
     */
    async deleteFlow({ slug, expectSha, force, shared }) {
      requireShared(shared);
      requireSlug(slug, 'slug');
      requireString(expectSha, 'expectSha');
      if (force !== undefined && typeof force !== 'boolean') throw new PathEscapeError('force must be a boolean');
      const args = ['delete-flow', `--root=${ralphRoot()}`, ...(force ? ['--force'] : []), `--expect-sha=${expectSha}`, '--json', '--', slug];
      return serialized(path.join(skillDir, 'kits', slug), () => run(args, { write: true }));
    },
    /**
     * `icm.py rename-flow`: rename `kits/<from>` to `<to>`. The CLI refuses (exit 1, 422 with `projects` and
     * `runs`) while a project or a run under RALPH uses `from`, unless `force`; it never edits either. Exit 3: `to`
     * exists, or the folder is held open (busy).
     * @param {{ from: string, to: string, expectSha: string, force?: boolean, shared?: boolean }} r
     */
    async renameFlow({ from, to, expectSha, force, shared }) {
      requireShared(shared);
      requireSlug(from, 'from');
      requireSlug(to, 'to');
      requireString(expectSha, 'expectSha');
      if (force !== undefined && typeof force !== 'boolean') throw new PathEscapeError('force must be a boolean');
      const args = ['rename-flow', `--root=${ralphRoot()}`, ...(force ? ['--force'] : []), `--expect-sha=${expectSha}`, '--json', '--', from, to];
      return serialized(path.join(skillDir, 'kits', from), () => run(args, { write: true }));
    },
    /**
     * `icm.py copy-step`: add a step using another (or this) kit's step's piece, optionally with its
     * section (`section: true`) and new param defaults (`params`, strings). A kit FLOW.md only.
     * @param {{ path: string, from: string, as?: string, to?: number, section?: boolean,
     *   params?: Record<string, string>, expectSha: string, shared?: boolean }} c
     */
    async copyStep({ path: p, from, as, to, section, params, expectSha, shared }) {
      requireShared(shared);
      requireString(expectSha, 'expectSha');
      const [kit, step, ...rest] = typeof from === 'string' ? from.split('/') : [];
      if (rest.length) throw new PathEscapeError('from must be <kit>/<step>');
      requireSlug(kit, 'from kit');
      requireSlug(step, 'from step');
      if (as !== undefined) requireSlug(as, 'as');
      if (to !== undefined && !(Number.isInteger(to) && to >= 0)) throw new PathEscapeError('to must be a non-negative integer');
      const entries = Object.entries(params ?? {});
      for (const [name, value] of entries) {
        if (!/^[A-Za-z_]\w*$/.test(name)) throw new PathEscapeError(`param name ${JSON.stringify(name)} is not a value name`);
        if (typeof value !== 'string') throw new PathEscapeError(`param ${name} must be a string`);
      }
      const file = await boundKitFlow(p);
      const args = ['copy-step', `--from=${from}`];
      if (as !== undefined) args.push(`--as=${as}`);
      if (to !== undefined) args.push(`--to=${to}`);
      if (section === true) args.push('--section');
      for (const [name, value] of entries) args.push(`--param=${name}=${value}`);
      return serialized(file, () => run([...args, `--expect-sha=${expectSha}`, '--json', '--', file], { write: true }));
    },
    /**
     * `icm.py promote-section`: a step's piece plus its section become the new draft piece `as`
     * (`story/<name>`), the step uses it and the section goes. Writes a kit FLOW.md and the library.
     * @param {{ path: string, step: string, as: string, why: string, expectSha: string, shared?: boolean }} r
     */
    async promote({ path: p, step, as, why, expectSha, shared }) {
      requireShared(shared);
      requireString(expectSha, 'expectSha');
      requireSlug(step, 'step');
      if (typeof as !== 'string' || !as.startsWith('story/')) throw new PathEscapeError('as must be story/<name>');
      requireSlug(as.slice('story/'.length), 'as');
      if (typeof why !== 'string' || !why.trim()) throw new PathEscapeError('why is required');
      const file = await boundKitFlow(p);
      return serialized(file, () => run(['promote-section', `--as=${as}`, `--why=${why}`, `--expect-sha=${expectSha}`, '--json', '--', file, step], { write: true }));
    },
    /** A markdown file under `kits/` or `library/` (a library piece), verbatim. */
    async readText(p) {
      return fs.readFile(await boundPiece(p), 'utf8');
    },
  };
}

const EDIT_OPS = new Set(['move', 'gate', 'module', 'add', 'remove']);

/** A 400 (PathEscapeError is the module's bad-request error) for a missing or empty string field. */
function requireString(v, name) {
  if (typeof v !== 'string' || !v) throw new PathEscapeError(`${name} is required`);
}

/** The ICM slug (`[a-z0-9]+(-[a-z0-9]+)*`, skill `docs/FORMAT.md`): checked because it reaches argv and a path. */
export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
function requireSlug(v, name) {
  if (typeof v !== 'string' || !SLUG.test(v)) throw new PathEscapeError(`${name} must be a lowercase slug`);
}

/** Every write into the skill repo is a shared template (VISION C7): the client sends `shared: true` only from a kit. */
function requireShared(shared) {
  if (shared !== true) throw new PathEscapeError('this writes the shared ICM skill repo: send shared: true');
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}
