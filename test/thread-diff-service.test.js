import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { parseNumstat, splitPatchByFile, getThreadDiff, getThreadDiffSync } from '../scripts/dashboard/server/lib/thread-diff-service.js';
import { createWorktree } from '../scripts/dashboard/server/lib/worktree-manager.js';

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-repo-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git('add', '-A'); git('commit', '-m', 'init');
  return dir;
}
const gitIn = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });

test('parseNumstat parses added/removed per path, handling binary (-) entries', () => {
  const out = '24\t3\tsrc/theme.ts\n-\t-\tlogo.png\n52\t0\tsrc/hooks/useTheme.ts';
  const rows = parseNumstat(out);
  assert.deepEqual(rows[0], { path: 'src/theme.ts', added: 24, removed: 3, binary: false });
  assert.deepEqual(rows[1], { path: 'logo.png', added: 0, removed: 0, binary: true });
});

test('splitPatchByFile splits a unified diff into per-file patches', () => {
  const patch = [
    'diff --git a/x.txt b/x.txt', 'index 111..222 100644', '--- a/x.txt', '+++ b/x.txt',
    '@@ -1 +1,2 @@', ' one', '+two',
    'diff --git a/y.txt b/y.txt', 'new file mode 100644', '--- /dev/null', '+++ b/y.txt',
    '@@ -0,0 +1 @@', '+hello',
  ].join('\n');
  const byFile = splitPatchByFile(patch);
  assert.match(byFile.get('x.txt'), /\+two/);
  assert.match(byFile.get('y.txt'), /\+hello/);
});

test('worktree thread diff includes committed + uncommitted + untracked changes', async () => {
  const repo = makeRepo();
  const wt = createWorktree(repo, 'th-diff-001');
  fs.appendFileSync(path.join(wt.path, 'a.txt'), 'two\n');
  fs.writeFileSync(path.join(wt.path, 'new.txt'), 'brand new\n');
  const thread = { id: 'th-diff-001', mode: 'worktree', worktree: wt.path, baseBranch: 'main' };
  const diff = await getThreadDiff(repo, thread);
  const paths = diff.files.map(f => f.path).sort();
  assert.deepEqual(paths, ['a.txt', 'new.txt']);
  const aFile = diff.files.find(f => f.path === 'a.txt');
  assert.equal(aFile.added, 1);
  assert.match(aFile.patch, /\+two/);
});

test('local thread diff lists untracked files WITHOUT touching the user index', async () => {
  const repo = makeRepo();
  fs.appendFileSync(path.join(repo, 'a.txt'), 'local edit\n');
  fs.writeFileSync(path.join(repo, 'scratch.txt'), 'l1\nl2\n');
  const statusBefore = gitIn(repo, 'status', '--porcelain');
  const thread = { id: 'th-loc-001', mode: 'local', worktree: null, baseBranch: null };
  const diff = await getThreadDiff(repo, thread);
  const statusAfter = gitIn(repo, 'status', '--porcelain');
  assert.equal(statusAfter, statusBefore, 'user index/status untouched');
  const paths = diff.files.map(f => f.path).sort();
  assert.deepEqual(paths, ['a.txt', 'scratch.txt']);
  const scratch = diff.files.find(f => f.path === 'scratch.txt');
  assert.equal(scratch.patch, '');
  assert.equal(scratch.status, 'untracked');
  assert.equal(scratch.added, null, 'an untracked file has no line count (contents are never read)');
});

test('getThreadDiff throws for non-git local threads (fail fast, no fallback)', async () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-'));
  await assert.rejects(
    () => getThreadDiff(plain, { id: 'th-x-1', mode: 'local', worktree: null, baseBranch: null }),
    /not a git repository/i);
});

test('local-mode diff filters out .exsecai/ and .worktrees/ bookkeeping files', async () => {
  const repo = makeRepo();
  // Real file that should appear
  fs.writeFileSync(path.join(repo, 'real.txt'), 'hello\n');
  // Bookkeeping file under .exsecai/ that must NOT appear
  fs.mkdirSync(path.join(repo, '.exsecai', 'threads', 'th-x'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.exsecai', 'threads', 'th-x', 'thread.json'), '{"id":"th-x"}\n');
  // Bookkeeping file under .worktrees/ that must NOT appear
  fs.mkdirSync(path.join(repo, '.worktrees'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.worktrees', 'meta.json'), '{"info":true}\n');
  const thread = { id: 'th-filter-001', mode: 'local', worktree: null, baseBranch: null };
  const diff = await getThreadDiff(repo, thread);
  const filePaths = diff.files.map(f => f.path);
  assert.ok(filePaths.includes('real.txt'), 'real.txt must appear');
  assert.ok(!filePaths.some(p => p.startsWith('.exsecai/')), '.exsecai/ files must be filtered out');
  assert.ok(!filePaths.some(p => p.startsWith('.worktrees/')), '.worktrees/ files must be filtered out');
});

// M5: .ckb/ + .serena/ (code-intel MCP servers the local Claude Code session
// inherits) write logs/config into the workspace; they must be filtered out.
test('M5: .ckb/ and .serena/ tool artefacts are filtered out of local-mode diffs', async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'real.txt'), 'hi\n');
  fs.mkdirSync(path.join(repo, '.ckb', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.ckb', 'logs', 'mcp.log'), 'log\n');
  fs.mkdirSync(path.join(repo, '.serena'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.serena', 'project.yml'), 'x: 1\n');
  const diff = await getThreadDiff(repo, { id: 'th-x', mode: 'local', worktree: null, baseBranch: null });
  const paths = diff.files.map(f => f.path);
  assert.ok(paths.includes('real.txt'), 'real change appears');
  assert.ok(!paths.some(p => p.startsWith('.ckb/')), '.ckb/ filtered');
  assert.ok(!paths.some(p => p.startsWith('.serena/')), '.serena/ filtered');
});

// M2: CHAT-SESSIONS/ transcripts must be filtered out of review diffs (diff hygiene).
// The thread's ChatSessionManager writes transcripts into cwd=worktree; they should
// not appear in the user-reviewable change set.
test('M2: CHAT-SESSIONS/ files are filtered out of review diffs', async () => {
  const repo = makeRepo();
  const wt = createWorktree(repo, 'th-chat-filter-001');
  // A real user-visible change.
  fs.writeFileSync(path.join(wt.path, 'feature.ts'), 'export const x = 1;\n');
  // A session transcript that must be filtered (review-diff hygiene; file is real
  // on disk but is not part of the user-reviewable change).
  fs.mkdirSync(path.join(wt.path, 'CHAT-SESSIONS'), { recursive: true });
  fs.writeFileSync(path.join(wt.path, 'CHAT-SESSIONS', 'chat-abc.json'), '{"messages":[]}\n');
  const thread = { id: 'th-chat-filter-001', mode: 'worktree', worktree: wt.path, baseBranch: 'main' };
  const diff = await getThreadDiff(repo, thread);
  const paths = diff.files.map(f => f.path);
  assert.ok(paths.includes('feature.ts'), 'real change must appear');
  assert.ok(!paths.some(p => p.startsWith('CHAT-SESSIONS/')), 'CHAT-SESSIONS/ must be filtered');
});

test('renamed file appears as delete+add with real patches, no arrow path in output', async () => {
  // Use a repo with a file large enough (10 shared lines) to trigger git rename detection
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-rename-'));
  const gitR = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  gitR('init', '-b', 'main');
  gitR('config', 'user.email', 't@t'); gitR('config', 'user.name', 't');
  // 10 lines ensures git rename heuristic fires (>50% similarity threshold)
  fs.writeFileSync(path.join(dir, 'old.txt'), 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n');
  gitR('add', '-A'); gitR('commit', '-m', 'init');
  const wt = createWorktree(dir, 'th-rename-001');
  const oldPath = path.join(wt.path, 'old.txt');
  const newPath = path.join(wt.path, 'new.txt');
  fs.renameSync(oldPath, newPath);
  fs.appendFileSync(newPath, 'added line\n');
  const thread = { id: 'th-rename-001', mode: 'worktree', worktree: wt.path, baseBranch: 'main' };
  const diff = await getThreadDiff(dir, thread);
  // no arrow paths in any file path entry
  const arrowPaths = diff.files.map(f => f.path).filter(p => p.includes('=>'));
  assert.deepEqual(arrowPaths, [], 'no arrow form paths - renames must surface as delete+add');
  // new file entry exists with non-empty patch
  const newEntry = diff.files.find(f => f.path === 'new.txt');
  assert.ok(newEntry, 'new.txt must appear in diff files');
  assert.ok(newEntry.patch && newEntry.patch.length > 0, 'new.txt patch must be non-empty');
  assert.match(newEntry.patch, /\+added line/, 'patch must contain the added line');
  // old file appears as deletion
  const oldEntry = diff.files.find(f => f.path === 'old.txt');
  assert.ok(oldEntry, 'old.txt (deleted) must appear in diff files');
});

// ThreadManager's synchronous turn-end summary and markDone snapshot use the
// sync twin; it must assemble exactly what the async one does.
test('getThreadDiffSync returns the same diff as getThreadDiff (local and worktree)', async () => {
  const repo = makeRepo();
  fs.appendFileSync(path.join(repo, 'a.txt'), 'edit\n');
  fs.writeFileSync(path.join(repo, 'untracked.bin'), Buffer.alloc(10, 1));
  const local = { id: 'th-sync-1', mode: 'local', worktree: null, baseBranch: null };
  assert.deepEqual(getThreadDiffSync(repo, local), await getThreadDiff(repo, local));
  const wt = createWorktree(repo, 'th-sync-002');
  fs.writeFileSync(path.join(wt.path, 'w.txt'), 'w\n');
  const wtThread = { id: 'th-sync-002', mode: 'worktree', worktree: wt.path, baseBranch: 'main' };
  assert.deepEqual(getThreadDiffSync(repo, wtThread), await getThreadDiff(repo, wtThread));
});
