import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import {
  isGitRepo, createWorktree, removeWorktree, mergeWorktree, pruneOrphanWorktrees,
} from '../scripts/dashboard/server/lib/worktree-manager.js';

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-repo-'));
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@test');
  git(dir, 'config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'init');
  return dir;
}

test('isGitRepo: true for repo, false for plain dir', () => {
  assert.equal(isGitRepo(makeRepo()), true);
  assert.equal(isGitRepo(fs.mkdtempSync(path.join(os.tmpdir(), 'plain-'))), false);
});

test('createWorktree makes .worktrees/<id> on branch exsecai/<id> and records base', () => {
  const repo = makeRepo();
  const wt = createWorktree(repo, 'th-abc-123');
  assert.ok(fs.existsSync(path.join(repo, '.worktrees', 'th-abc-123', 'a.txt')));
  assert.equal(wt.branch, 'exsecai/th-abc-123');
  assert.equal(wt.baseBranch, 'main');
  assert.equal(git(wt.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'exsecai/th-abc-123');
});

test('mergeWorktree squash-merges committed AND uncommitted work, then cleans up', () => {
  const repo = makeRepo();
  const wt = createWorktree(repo, 'th-abc-124');
  fs.writeFileSync(path.join(wt.path, 'b.txt'), 'new file\n');     // uncommitted, untracked
  fs.appendFileSync(path.join(wt.path, 'a.txt'), 'two\n');         // uncommitted, modified
  const thread = { id: 'th-abc-124', title: 'add b', branch: wt.branch, baseBranch: wt.baseBranch };
  mergeWorktree(repo, thread);
  assert.equal(fs.readFileSync(path.join(repo, 'b.txt'), 'utf8').replace(/\r\n/g, '\n'), 'new file\n');
  assert.match(git(repo, 'log', '-1', '--format=%s'), /add b/);
  assert.ok(!fs.existsSync(path.join(repo, '.worktrees', 'th-abc-124')), 'worktree removed');
  assert.throws(() => git(repo, 'rev-parse', '--verify', 'exsecai/th-abc-124'), /./, 'branch deleted');
});

test('mergeWorktree surfaces conflicts with code MERGE_CONFLICT and leaves repo clean', () => {
  const repo = makeRepo();
  const wt = createWorktree(repo, 'th-abc-125');
  fs.writeFileSync(path.join(wt.path, 'a.txt'), 'thread version\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'main version\n');
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, 'commit', '-m', 'diverge']);
  const thread = { id: 'th-abc-125', title: 'conflict', branch: wt.branch, baseBranch: wt.baseBranch };
  let err = null;
  try { mergeWorktree(repo, thread); } catch (e) { err = e; }
  assert.equal(err && err.code, 'MERGE_CONFLICT');
  assert.equal(git(repo, 'status', '--porcelain'), '', 'repo left clean after aborted merge');
  assert.ok(fs.existsSync(path.join(repo, '.worktrees', 'th-abc-125')), 'worktree kept for retry');
});

test('pruneOrphanWorktrees removes worktrees with no live thread id', () => {
  const repo = makeRepo();
  createWorktree(repo, 'th-keep-111');
  createWorktree(repo, 'th-dead-222');
  pruneOrphanWorktrees(repo, new Set(['th-keep-111']));
  assert.ok(fs.existsSync(path.join(repo, '.worktrees', 'th-keep-111')));
  assert.ok(!fs.existsSync(path.join(repo, '.worktrees', 'th-dead-222')));
});

test('mergeWorktree throws NOTHING_TO_MERGE when thread has no changes, leaves worktree intact', () => {
  const repo = makeRepo();
  const wt = createWorktree(repo, 'th-empty-001');
  // add nothing - worktree has no changes vs base
  const thread = { id: 'th-empty-001', title: 'empty thread', branch: wt.branch, baseBranch: wt.baseBranch };
  let err = null;
  try { mergeWorktree(repo, thread); } catch (e) { err = e; }
  assert.ok(err, 'should throw');
  assert.equal(err.code, 'NOTHING_TO_MERGE', `expected NOTHING_TO_MERGE but got ${err.code}: ${err.message}`);
  assert.ok(fs.existsSync(path.join(repo, '.worktrees', 'th-empty-001')), 'worktree must remain intact for retry');
  assert.equal(git(repo, 'status', '--porcelain'), '', 'repo left clean');
});

test('createWorktree does not modify user-owned files or config', () => {
  const repo = makeRepo();
  const before = git(repo, 'config', '--local', '--list').split('\n').sort().join('\n');
  createWorktree(repo, 'th-pure-001');
  const after = git(repo, 'config', '--local', '--list').split('\n').sort().join('\n');
  assert.equal(after, before, 'no local git config mutated');
  assert.ok(!fs.existsSync(path.join(repo, '.gitignore')), 'no .gitignore created');
  const status = git(repo, 'status', '--porcelain');
  assert.equal(status, '', 'worktree creation leaves status clean');
});
