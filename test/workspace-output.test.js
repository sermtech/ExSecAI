import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { prepareWorkspaceOutput } from '../scripts/core/workspace-output.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wsout-'));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
function repo() {
  const dir = tmp();
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

test('creates <ws>/.exsecai/outputs/<task>/<date>/ and returns it', async () => {
  const ws = repo();
  const out = await prepareWorkspaceOutput(ws, 'weekly', '2026-11-02');
  assert.strictEqual(out, path.join(ws, '.exsecai', 'outputs', 'weekly', '2026-11-02'));
  assert.ok(fs.statSync(out).isDirectory());
});

test('in a git repo the output stays out of git status, and no tracked file changes', async () => {
  const ws = repo();
  const out = await prepareWorkspaceOutput(ws, 'weekly', '2026-11-02');
  fs.writeFileSync(path.join(out, 'response.md'), 'hello');
  assert.strictEqual(git(ws, 'status', '--porcelain').trim(), '');
  assert.strictEqual(git(ws, 'ls-files').trim(), 'a.txt');
});

test('a second run does not duplicate the exclude line', async () => {
  const ws = repo();
  await prepareWorkspaceOutput(ws, 'weekly', '2026-11-02');
  await prepareWorkspaceOutput(ws, 'weekly', '2026-11-03');
  const exclude = fs.readFileSync(path.join(ws, '.git', 'info', 'exclude'), 'utf8');
  assert.strictEqual(exclude.split(/\r?\n/).filter((l) => l.trim() === '.exsecai/').length, 1);
});

test('a repo that already ignores .exsecai/ is left untouched', async () => {
  const ws = repo();
  fs.writeFileSync(path.join(ws, '.gitignore'), '.exsecai/\n');
  await prepareWorkspaceOutput(ws, 'weekly', '2026-11-02');
  const exclude = fs.readFileSync(path.join(ws, '.git', 'info', 'exclude'), 'utf8');
  assert.doesNotMatch(exclude, /^\.exsecai\/$/m);
});

test('a folder that is not a git repo just gets the output folder', async () => {
  const ws = tmp();
  const out = await prepareWorkspaceOutput(ws, 'weekly', '2026-11-02');
  assert.ok(fs.statSync(out).isDirectory());
});

test('a linked git worktree is excluded through the shared repo, not a .git folder', async () => {
  const main = repo();
  const wt = path.join(tmp(), 'wt');
  git(main, 'worktree', 'add', '-q', wt, '-b', 'side');
  const out = await prepareWorkspaceOutput(wt, 'weekly', '2026-11-02');
  fs.writeFileSync(path.join(out, 'response.md'), 'x');
  assert.strictEqual(git(wt, 'status', '--porcelain').trim(), '');
});

test('a folder that does not exist fails instead of being created', async () => {
  await assert.rejects(prepareWorkspaceOutput(path.join(tmp(), 'gone'), 'weekly', '2026-11-02'), /gone/);
});
