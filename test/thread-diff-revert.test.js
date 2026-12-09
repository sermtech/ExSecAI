import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { revertFile, getWorkspaceChanges } from '../scripts/dashboard/server/lib/thread-diff-service.js';

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revert-repo-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git('add', '-A'); git('commit', '-m', 'init');
  return dir;
}

test('revertFile restores a modified tracked file back to HEAD', () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\nMUTATED\n');
  const res = revertFile(repo, 'a.txt');
  assert.equal(res.reverted, 'restored');
  assert.equal(res.path, 'a.txt');
  // Normalize line endings: git checkout may apply CRLF on Windows.
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'one\n');
});

test('revertFile restores a tracked file the agent deleted', () => {
  const repo = makeRepo();
  fs.rmSync(path.join(repo, 'a.txt'));
  const res = revertFile(repo, 'a.txt');
  assert.equal(res.reverted, 'restored');
  assert.ok(fs.existsSync(path.join(repo, 'a.txt')), 'deleted tracked file is restored');
});

test('revertFile deletes an untracked file', () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'new.txt'), 'brand new\n');
  const res = revertFile(repo, 'new.txt');
  assert.equal(res.reverted, 'deleted');
  assert.ok(!fs.existsSync(path.join(repo, 'new.txt')), 'untracked file is removed');
});

test('revertFile normalizes backslash paths', () => {
  const repo = makeRepo();
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'sub', 'n.txt'), 'x\n');
  const res = revertFile(repo, 'sub\\n.txt');
  assert.equal(res.reverted, 'deleted');
  assert.equal(res.path, 'sub/n.txt');
});

test('revertFile rejects a path outside the workspace (traversal)', () => {
  const repo = makeRepo();
  assert.throws(() => revertFile(repo, '../escape.txt'), /outside the workspace/i);
});

test('revertFile refuses tool-private paths (.exsecai/...)', () => {
  const repo = makeRepo();
  assert.throws(() => revertFile(repo, '.exsecai/agent/x/chat.json'), /tool-private/i);
});

test('revertFile throws on a non-git workspace (fail fast)', () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'revert-plain-'));
  assert.throws(() => revertFile(plain, 'a.txt'), /not a git repository/i);
});

test('getWorkspaceChanges returns the local working-copy diff for a git workspace', async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\nedit\n');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'fresh\n');
  const diff = await getWorkspaceChanges({ directory: repo });
  const paths = diff.files.map(f => f.path).sort();
  assert.deepEqual(paths, ['a.txt', 'new.txt']);
  assert.equal(diff.base, 'HEAD');
  assert.equal(diff.kind, 'code', 'a repo top-level with no stored kind resolves to code');
});

test('getWorkspaceChanges on a non-git workspace with no stored kind is documents, with no git (no throw)', async () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'changes-plain-'));
  assert.deepEqual(await getWorkspaceChanges({ directory: plain }), { kind: 'documents', base: null, files: [] });
});
