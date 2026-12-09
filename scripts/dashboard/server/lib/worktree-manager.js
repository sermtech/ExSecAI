import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { isToolPrivate } from './tool-private-paths.js';

function git(cwd, args, opts = {}) {
  return execFileSync('git', ['-C', cwd, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
}

export function isGitRepo(dir) {
  try { return git(dir, ['rev-parse', '--is-inside-work-tree']) === 'true'; }
  catch { return false; }
}

export function currentBranch(dir) {
  return git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

export function worktreePathOf(workspaceDir, threadId) {
  return path.join(workspaceDir, '.worktrees', threadId);
}

/**
 * Ensure .worktrees/ is excluded via the repo-local info/exclude file (the
 * standard tool-private mechanism -- not .gitignore which is user-owned and
 * committed).  This prevents git add -A from tracking worktree gitlinks as
 * embedded repos, which would leave 'M .worktrees/<id>' in status --porcelain
 * after a merge abort.
 *
 * git rev-parse --git-path info/exclude may return a path relative to the repo
 * root when the git dir is inside the worktree (the common case); we resolve it
 * against workspaceDir before any fs operation.
 */
function ensureWorktreeExcluded(workspaceDir) {
  const marker = '.worktrees/';
  const rawPath = git(workspaceDir, ['rev-parse', '--git-path', 'info/exclude']);
  const excludePath = path.isAbsolute(rawPath)
    ? rawPath
    : path.resolve(workspaceDir, rawPath);
  const excludeDir = path.dirname(excludePath);
  if (!fs.existsSync(excludeDir)) fs.mkdirSync(excludeDir, { recursive: true });
  let content = '';
  if (fs.existsSync(excludePath)) {
    content = fs.readFileSync(excludePath, 'utf8');
  }
  if (!content.split('\n').some(l => l.trim() === marker)) {
    fs.writeFileSync(excludePath, content ? content.trimEnd() + '\n' + marker + '\n' : marker + '\n');
  }
}

export function createWorktree(workspaceDir, threadId) {
  const baseBranch = currentBranch(workspaceDir);
  if (baseBranch === 'HEAD') throw new Error('Workspace is in detached HEAD state');
  ensureWorktreeExcluded(workspaceDir);
  const wtPath = worktreePathOf(workspaceDir, threadId);
  const branch = `exsecai/${threadId}`;
  git(workspaceDir, ['worktree', 'add', wtPath, '-b', branch]);
  return { path: wtPath.replace(/\\/g, '/'), branch, baseBranch };
}

export function removeWorktree(workspaceDir, threadId, { deleteBranch = true } = {}) {
  const wtPath = worktreePathOf(workspaceDir, threadId);
  if (fs.existsSync(wtPath)) {
    git(workspaceDir, ['worktree', 'remove', '--force', wtPath]);
  }
  git(workspaceDir, ['worktree', 'prune']);
  if (deleteBranch) {
    try { git(workspaceDir, ['branch', '-D', `exsecai/${threadId}`]); }
    catch { /* branch may not exist (never created or already deleted) */ }
  }
}

function hasStagedChanges(cwd) {
  try { git(cwd, ['diff', '--cached', '--quiet']); return false; }
  catch { return true; } // diff --quiet exits 1 when there ARE changes
}

/** Staged paths (repo-root relative) that are tool-private. */
function stagedToolPrivate(cwd) {
  return git(cwd, ['diff', '--cached', '--name-only', '--no-renames'])
    .split('\n').map(p => p.trim()).filter(p => p && isToolPrivate(p));
}

/**
 * After `merge --squash`, put every staged tool-private path back to HEAD (index
 * AND working tree -- the squash wrote the branch's copies into the workspace),
 * then prove none is left staged. The review never shows these paths, so the
 * merge commit must not carry them, whether the thread left them uncommitted
 * (staged by the worktree's `add -A`) or the agent committed them itself.
 */
function unstageToolPrivate(cwd) {
  const found = stagedToolPrivate(cwd);
  if (found.length === 0) return;
  git(cwd, ['restore', '--source=HEAD', '--staged', '--worktree', '--',
    ...found.map(p => `:(top,literal)${p}`)]);
  const left = stagedToolPrivate(cwd);
  if (left.length > 0) {
    try { git(cwd, ['reset', '--merge']); } catch { /* already clean */ }
    throw new Error(`Refusing to commit tool-private paths the review does not show: ${left.join(', ')}`);
  }
}

/**
 * Squash-merge a thread branch into its base branch (checked out in workspaceDir).
 * Merges are inherently serial per base branch (base must be checked out in workspaceDir).
 * Commits any outstanding work in the worktree first. On conflict: aborts the
 * merge via `git reset --merge` (verified on git 2.45.2 Windows: clears conflict
 * markers and staged state, leaves status --porcelain empty, does NOT touch
 * unrelated uncommitted changes unlike reset --hard; requires .worktrees/ in
 * info/exclude so the worktree gitlink is not tracked and cannot pollute porcelain).
 * Worktree is left intact for retry. Throws { code: 'MERGE_CONFLICT' }.
 * If the thread has no changes vs base, throws { code: 'NOTHING_TO_MERGE' } and
 * leaves the worktree intact (no removeWorktree called).
 */
export function mergeWorktree(workspaceDir, thread) {
  const wtPath = worktreePathOf(workspaceDir, thread.id);
  if (!fs.existsSync(wtPath)) throw new Error(`Worktree missing for thread ${thread.id}`);
  if (currentBranch(workspaceDir) !== thread.baseBranch) {
    throw new Error(`Workspace is on a different branch than the thread base (${thread.baseBranch}); switch back before merging`);
  }
  git(wtPath, ['add', '-A']);
  if (hasStagedChanges(wtPath)) {
    git(wtPath, ['commit', '-m', `exsecai thread ${thread.id}: ${thread.title}`]);
  }
  try {
    git(workspaceDir, ['merge', '--squash', thread.branch]);
  } catch (err) {
    try { git(workspaceDir, ['reset', '--merge']); } catch { /* already clean */ }
    const conflict = new Error(`Merge conflict merging ${thread.branch} into ${thread.baseBranch}`);
    conflict.code = 'MERGE_CONFLICT';
    throw conflict;
  }
  // Commit exactly what the review showed: no tool-private path.
  unstageToolPrivate(workspaceDir);
  if (!hasStagedChanges(workspaceDir)) {
    const nothing = new Error(`Thread ${thread.branch} has no changes to merge`);
    nothing.code = 'NOTHING_TO_MERGE';
    throw nothing;
  }
  git(workspaceDir, ['commit', '-m', `${thread.title} (exsecai thread ${thread.id})`]);
  removeWorktree(workspaceDir, thread.id);
}

export function pruneOrphanWorktrees(workspaceDir, liveThreadIds) {
  const dir = path.join(workspaceDir, '.worktrees');
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (!liveThreadIds.has(name)) {
      try { removeWorktree(workspaceDir, name); }
      catch (err) { console.warn(`[worktree] prune failed for ${name}:`, err.message); }
    }
  }
}
