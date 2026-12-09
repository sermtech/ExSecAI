// CODE-01: Approve-and-merge must commit exactly what the review showed.
// The review (thread-diff-service.js) hides tool-private paths; the merge
// (worktree-manager.js#mergeWorktree) staged with a plain `git add -A`, so a
// CHAT-SESSIONS/chat-*.json the review never showed landed in the merge commit.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { createWorktree, mergeWorktree } from '../scripts/dashboard/server/lib/worktree-manager.js';
import { TOOL_PRIVATE_PREFIXES, isToolPrivate } from '../scripts/dashboard/server/lib/tool-private-paths.js';
import { getThreadDiff } from '../scripts/dashboard/server/lib/thread-diff-service.js';

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-priv-'));
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@test');
  git(dir, 'config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'init');
  return dir;
}
function writeUnder(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}
const filesInHead = (repo) => git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
// One file per tool-private prefix, so a prefix added to the shared list later is
// covered by this test without editing it.
const privateFiles = () => TOOL_PRIVATE_PREFIXES.map((p, i) => `${p}tool-file-${i}.json`);

test('every listed prefix is tool-private, and an ordinary path is not', () => {
  assert.ok(TOOL_PRIVATE_PREFIXES.includes('CHAT-SESSIONS/'));
  for (const f of privateFiles()) assert.equal(isToolPrivate(f), true, f);
  assert.equal(isToolPrivate('src/CHAT-SESSIONS.md'), false);
});

test('merge commits the reviewed files and none of the tool-private ones', async () => {
  const repo = makeRepo();
  const wt = createWorktree(repo, 'th-priv-001');
  writeUnder(wt.path, 'reviewed.txt', 'the change\n');
  for (const f of privateFiles()) writeUnder(wt.path, f, '{}\n');
  const thread = { id: 'th-priv-001', title: 'add reviewed', mode: 'worktree', worktree: wt.path, branch: wt.branch, baseBranch: wt.baseBranch };

  // What the review shows...
  const review = await getThreadDiff(repo, thread);
  assert.deepEqual(review.files.map(f => f.path), ['reviewed.txt']);

  mergeWorktree(repo, thread);
  // ...is exactly what the merge commit contains.
  assert.deepEqual(filesInHead(repo), ['reviewed.txt']);
  assert.equal(git(repo, 'status', '--porcelain'), '', 'workspace left clean');
});

test('tool-private files the agent COMMITTED on the thread branch are not merged either', () => {
  const repo = makeRepo();
  const wt = createWorktree(repo, 'th-priv-002');
  writeUnder(wt.path, 'reviewed.txt', 'the change\n');
  writeUnder(wt.path, 'CHAT-SESSIONS/chat-1-abcd.json', '{}\n');
  // The agent ran its own `git add -A && git commit` inside the worktree.
  git(wt.path, 'add', '-A');
  git(wt.path, 'commit', '-m', 'agent commit');
  const thread = { id: 'th-priv-002', title: 'agent committed', branch: wt.branch, baseBranch: wt.baseBranch };
  mergeWorktree(repo, thread);
  assert.deepEqual(filesInHead(repo), ['reviewed.txt']);
  assert.ok(!fs.existsSync(path.join(repo, 'CHAT-SESSIONS')), 'no tool-private file left in the workspace');
  assert.equal(git(repo, 'status', '--porcelain'), '', 'workspace left clean');
});

test('a thread whose only changes are tool-private has nothing to merge', () => {
  const repo = makeRepo();
  const wt = createWorktree(repo, 'th-priv-003');
  writeUnder(wt.path, 'CHAT-SESSIONS/chat-1-abcd.json', '{}\n');
  const thread = { id: 'th-priv-003', title: 'only private', branch: wt.branch, baseBranch: wt.baseBranch };
  assert.throws(() => mergeWorktree(repo, thread), (e) => e.code === 'NOTHING_TO_MERGE');
});
