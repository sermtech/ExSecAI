import fs from 'fs';
import path from 'path';
import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import { isGitRepo } from './worktree-manager.js';
import { WORKSPACE_KINDS } from './workspace-manager.js';
import { isToolPrivate } from './tool-private-paths.js';

const execFileAsync = promisify(execFile);
const GIT_OPTS = { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true };

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { ...GIT_OPTS, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function gitAsync(cwd, args) {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], GIT_OPTS);
  return stdout;
}

/** True when `err` says the git binary itself is missing -- fail fast, never read as "not a repo". */
const gitMissing = (err) => err.code === 'ENOENT' && err.path === 'git';

/**
 * At most this many untracked files are listed. A documents folder inside a
 * repo can hold hundreds of untracked media files (measured 2026-10-01: 721
 * files, 1.33 GB); the panel lists the first UNTRACKED_LIST_CAP and reports
 * the rest as a count.
 */
export const UNTRACKED_LIST_CAP = 200;

export function parseNumstat(out) {
  const rows = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [a, r, ...rest] = line.split('\t');
    const binary = a === '-';
    rows.push({
      path: rest.join('\t'),
      added: binary ? 0 : parseInt(a, 10),
      removed: binary ? 0 : parseInt(r, 10),
      binary,
    });
  }
  return rows;
}

// Review-diff hygiene: tool-private paths are real on disk but are not part of
// the user-reviewable change (and must never be reverted by the user-facing
// revert action). One definition, shared with the merge -- see tool-private-paths.js.

/** Tag an error as a client-input rejection (HTTP 400). Git/infra failures stay
 *  untagged and surface as 500 via withErrorHandler. */
function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

export function splitPatchByFile(patch) {
  const byFile = new Map();
  let currentPath = null;
  let buf = [];
  const flush = () => { if (currentPath) byFile.set(currentPath, buf.join('\n')); };
  for (const line of patch.split('\n')) {
    const m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (m) { flush(); currentPath = m[2]; buf = [line]; }
    else if (currentPath) buf.push(line);
  }
  flush();
  return byFile;
}

/**
 * The git commands a thread diff needs. Every one runs with `-C cwd`,
 * `--relative` and a `-- .` pathspec, so a workspace that is a SUBFOLDER of a
 * repo diffs only its own subtree and every path comes back relative to the
 * workspace -- the same paths revertFile resolves against it. A worktree is a
 * repo top-level, where both are no-ops.
 */
function diffPlan(workspaceDir, thread) {
  const worktree = thread.mode === 'worktree';
  const base = worktree ? thread.baseBranch : 'HEAD';
  return {
    cwd: worktree ? thread.worktree : workspaceDir,
    base,
    intentToAdd: worktree ? ['add', '-A', '-N', '--', '.'] : null,
    numstat: ['diff', '--numstat', '--no-renames', '--relative', base, '--', '.'],
    patch: ['diff', '--no-color', '--no-renames', '--relative', base, '--', '.'],
    // Local mode lists untracked files by NAME; a worktree already sees them
    // through intent-to-add in its own index.
    untracked: worktree ? null : ['ls-files', '--others', '--exclude-standard', '--', '.'],
  };
}

function notGitError(thread, plan, workspaceDir) {
  return new Error(`Cannot diff thread ${thread.id}: ${plan.cwd || workspaceDir} is not a git repository`);
}

/** Untracked paths, tool-private ones dropped, capped at UNTRACKED_LIST_CAP. */
function splitUntracked(out) {
  const all = out.split('\n').filter(p => p && !isToolPrivate(p));
  return { listed: all.slice(0, UNTRACKED_LIST_CAP), total: all.length };
}

/**
 * Assemble a diff from git output. Untracked files are NEW files with no line
 * count (`added`/`removed` null, `status: 'untracked'`): their contents are never
 * read, because reading a folder of video and PDFs only to count lines blocked
 * the server for 40 s per model call.
 */
function assembleDiff(plan, numstatOut, patchOut, untracked, sizes) {
  const byFile = splitPatchByFile(patchOut);
  const files = parseNumstat(numstatOut)
    .filter(row => !isToolPrivate(row.path))
    .map(row => ({ ...row, patch: byFile.get(row.path) || '' }));
  const diff = { base: plan.base, files };
  if (!untracked) return diff;
  untracked.listed.forEach((p, i) => {
    files.push({ path: p, added: null, removed: null, binary: false, patch: '', status: 'untracked', size: sizes[i] });
  });
  if (untracked.total > untracked.listed.length) {
    diff.truncated = true;
    diff.untrackedTotal = untracked.total;
  }
  return diff;
}

/** Size from stat, or null when the file vanished between listing and stat. */
async function sizeOf(abs) {
  try { return (await fs.promises.stat(abs)).size; }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}
function sizeOfSync(abs) {
  try { return fs.statSync(abs).size; }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

async function isGitRepoAsync(dir) {
  try { return (await gitAsync(dir, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'; }
  catch (err) { if (gitMissing(err)) throw err; return false; }
}

/**
 * Diff for a thread. Worktree threads diff worktree-vs-baseBranch (committed +
 * uncommitted + untracked via intent-to-add in OUR worktree index). Local threads
 * diff the user's working copy against HEAD without mutating their index;
 * untracked files are listed by name (see assembleDiff). Non-git is an error -
 * callers must not offer review there. ASYNC: nothing here blocks the event loop.
 * @returns {Promise<{ base: string, files: Array, truncated?: true, untrackedTotal?: number }>}
 */
export async function getThreadDiff(workspaceDir, thread) {
  const plan = diffPlan(workspaceDir, thread);
  if (!plan.cwd || !(await isGitRepoAsync(plan.cwd))) throw notGitError(thread, plan, workspaceDir);
  if (plan.intentToAdd) await gitAsync(plan.cwd, plan.intentToAdd);
  const [numstatOut, patchOut, untrackedOut] = await Promise.all([
    gitAsync(plan.cwd, plan.numstat),
    gitAsync(plan.cwd, plan.patch),
    plan.untracked ? gitAsync(plan.cwd, plan.untracked) : null,
  ]);
  const untracked = untrackedOut === null ? null : splitUntracked(untrackedOut);
  const sizes = untracked ? await Promise.all(untracked.listed.map(p => sizeOf(path.join(plan.cwd, p)))) : [];
  return assembleDiff(plan, numstatOut, patchOut, untracked, sizes);
}

/**
 * Synchronous twin of getThreadDiff for ThreadManager's turn-end result summary
 * and markDone snapshot, which run inside synchronous callbacks. Same plan and
 * same assembly -- only the runner differs. Never use it on a request or chat path.
 */
export function getThreadDiffSync(workspaceDir, thread) {
  const plan = diffPlan(workspaceDir, thread);
  if (!plan.cwd || !isGitRepo(plan.cwd)) throw notGitError(thread, plan, workspaceDir);
  if (plan.intentToAdd) git(plan.cwd, plan.intentToAdd);
  const untracked = plan.untracked ? splitUntracked(git(plan.cwd, plan.untracked)) : null;
  const sizes = untracked ? untracked.listed.map(p => sizeOfSync(path.join(plan.cwd, p))) : [];
  return assembleDiff(plan, git(plan.cwd, plan.numstat), git(plan.cwd, plan.patch), untracked, sizes);
}

/**
 * Revert a single file in the workspace working tree back to HEAD. Tracked files
 * (modified or deleted) are restored via `git checkout HEAD -- <path>`; untracked
 * files are deleted. The path is containment-guarded to the workspace and
 * tool-private paths (.exsecai/.worktrees/CHAT-SESSIONS) are refused. Non-git is
 * an error (fail fast). Returns `{ path, reverted: 'restored'|'deleted' }`.
 *
 * This drives the live Agent "Changes" panel revert action -- only ever the
 * workspace working copy (local mode); worktree-thread reverts go through the
 * thread merge/stop machinery, not this function.
 */
export function revertFile(workspaceDir, relPath) {
  if (!isGitRepo(workspaceDir)) {
    // Server-side condition (workspace not on a git repo) -> not a 400.
    throw new Error(`Cannot revert ${relPath}: ${workspaceDir} is not a git repository`);
  }
  const root = path.resolve(workspaceDir);
  const abs = path.resolve(root, relPath);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw badRequest(`Refusing to revert: ${relPath} is outside the workspace`);
  }
  const rel = path.relative(root, abs).replace(/\\/g, '/');
  if (!rel || isToolPrivate(rel)) {
    throw badRequest(`Refusing to revert a tool-private path: ${relPath}`);
  }
  // Porcelain status: a leading '??' marks an untracked path; anything else
  // (modified/deleted/empty) is tracked and restorable from HEAD.
  const status = git(workspaceDir, ['status', '--porcelain', '--', rel]);
  if (status.startsWith('??')) {
    fs.rmSync(abs, { force: true });
    return { path: rel, reverted: 'deleted' };
  }
  git(workspaceDir, ['checkout', 'HEAD', '--', rel]);
  return { path: rel, reverted: 'restored' };
}

/** Directory equality for the kind resolver: separators folded, Windows case-folded. */
function sameDir(a, b) {
  const norm = (d) => {
    const r = path.resolve(d).replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

/**
 * The ONE decision of what a workspace's Changes panel tracks.
 * - A stored `kind` wins; anything but WORKSPACE_KINDS THROWS (a corrupt
 *   registry entry must surface, not silently pick a mode).
 * - Absent: 'code' when the directory IS a git repo top-level, else
 *   'documents' -- including a folder that merely sits inside a parent repo,
 *   whose git diff would describe the parent rather than the folder.
 * @param {{ directory: string, kind?: unknown }} workspace
 * @returns {Promise<'code'|'documents'>}
 */
export async function resolveWorkspaceKind(workspace) {
  if (workspace.kind !== undefined) {
    if (!WORKSPACE_KINDS.includes(workspace.kind)) {
      throw new Error(`Invalid workspace kind ${JSON.stringify(workspace.kind)} for ${workspace.directory}: expected one of ${WORKSPACE_KINDS.join(', ')}`);
    }
    return workspace.kind;
  }
  let top;
  try {
    top = (await gitAsync(workspace.directory, ['rev-parse', '--show-toplevel'])).trim();
  } catch (err) {
    if (gitMissing(err)) throw err;
    return 'documents'; // not inside any repo
  }
  return sameDir(top, workspace.directory) ? 'code' : 'documents';
}

/**
 * The live Agent "Changes" panel payload for a workspace.
 * - 'code': the working-copy diff vs HEAD scoped to the workspace directory
 *   (getThreadDiff local mode). A code workspace that is not a git repo has no
 *   diff surface and answers an empty diff -- a legitimate "no VCS" state.
 * - 'documents': NO git at all. `files` are the paths the agent's own
 *   write/edit tools touched in one response (`touched`, supplied by
 *   WorkspaceAgentManager); a REST read has no response, so it answers none.
 * @param {{ directory: string, kind?: string }} workspace
 * @param {{ touched?: string[] }} [opts]
 * @returns {Promise<{ kind: 'code'|'documents', base: string|null, files: Array, truncated?: true, untrackedTotal?: number }>}
 */
export async function getWorkspaceChanges(workspace, { touched = [] } = {}) {
  const kind = await resolveWorkspaceKind(workspace);
  if (kind === 'documents') {
    const files = [...new Set(touched)].map(p => ({
      path: p, added: null, removed: null, binary: false, patch: '', status: 'touched',
    }));
    return { kind, base: null, files };
  }
  if (!(await isGitRepoAsync(workspace.directory))) return { kind, base: null, files: [] };
  return { kind, ...(await getThreadDiff(workspace.directory, { id: 'agent-live', mode: 'local' })) };
}
