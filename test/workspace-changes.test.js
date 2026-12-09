// The live Agent "Changes" panel's server half (thread-diff-service.js):
// scoped to the workspace directory, never reads untracked contents, async,
// capped, and kind-aware ('code' = git diff, 'documents' = files touched).
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import {
  getWorkspaceChanges, getThreadDiff, revertFile, resolveWorkspaceKind, UNTRACKED_LIST_CAP,
} from '../scripts/dashboard/server/lib/thread-diff-service.js';

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wschg-repo-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'root.txt'), 'root\n');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'a.txt'), 'one\n');
  git('add', '-A'); git('commit', '-m', 'init');
  return dir;
}

test('getThreadDiff is async (returns a Promise)', async () => {
  const repo = makeRepo();
  const p = getThreadDiff(repo, { id: 'agent-live', mode: 'local' });
  assert.ok(p instanceof Promise, 'getThreadDiff must not block the event loop');
  await p;
});

test('a SUBFOLDER code workspace never diffs its parent repo, and paths are workspace-relative', async () => {
  const repo = makeRepo();
  const sub = path.join(repo, 'sub');
  // Changes OUTSIDE the workspace (parent repo) -- must not appear.
  fs.writeFileSync(path.join(repo, 'root.txt'), 'root\nEDIT\n');
  fs.writeFileSync(path.join(repo, 'parent-untracked.bin'), 'x');
  // Changes INSIDE the workspace.
  fs.writeFileSync(path.join(sub, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(sub, 'new.md'), 'hello\n');
  const diff = await getWorkspaceChanges({ directory: sub, kind: 'code' });
  assert.equal(diff.kind, 'code');
  const paths = diff.files.map(f => f.path).sort();
  assert.deepEqual(paths, ['a.txt', 'new.md'], 'only the workspace subtree, relative to it');
  const a = diff.files.find(f => f.path === 'a.txt');
  assert.match(a.patch, /^diff --git a\/a\.txt b\/a\.txt/, 'patch header is workspace-relative too');
  // The returned paths are exactly what revertFile expects.
  assert.equal(revertFile(sub, 'a.txt').reverted, 'restored');
  assert.equal(revertFile(sub, 'new.md').reverted, 'deleted');
  assert.equal(fs.readFileSync(path.join(sub, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'one\n');
});

test('untracked files are listed as NEW with no line count, and their contents are never read', async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'sub', 'video.mov'), Buffer.alloc(4096, 7));
  fs.writeFileSync(path.join(repo, 'sub', 'notes.txt'), 'l1\nl2\nl3\n');
  const reads = [];
  const inRepo = (p) => typeof p === 'string' && path.resolve(p).startsWith(path.resolve(repo));
  const orig = { rfs: fs.readFileSync, rf: fs.promises.readFile, crs: fs.createReadStream, os: fs.openSync, o: fs.promises.open };
  fs.readFileSync = function (p, ...r) { if (inRepo(p)) reads.push(p); return orig.rfs.call(this, p, ...r); };
  fs.promises.readFile = function (p, ...r) { if (inRepo(p)) reads.push(p); return orig.rf.call(this, p, ...r); };
  fs.createReadStream = function (p, ...r) { if (inRepo(p)) reads.push(p); return orig.crs.call(this, p, ...r); };
  fs.openSync = function (p, ...r) { if (inRepo(p)) reads.push(p); return orig.os.call(this, p, ...r); };
  fs.promises.open = function (p, ...r) { if (inRepo(p)) reads.push(p); return orig.o.call(this, p, ...r); };
  let diff;
  try {
    diff = await getWorkspaceChanges({ directory: path.join(repo, 'sub'), kind: 'code' });
  } finally {
    Object.assign(fs, { readFileSync: orig.rfs, createReadStream: orig.crs, openSync: orig.os });
    fs.promises.readFile = orig.rf; fs.promises.open = orig.o;
  }
  assert.deepEqual(reads, [], 'no untracked file content may be read');
  const mov = diff.files.find(f => f.path === 'video.mov');
  const notes = diff.files.find(f => f.path === 'notes.txt');
  for (const f of [mov, notes]) {
    assert.equal(f.status, 'untracked');
    assert.equal(f.added, null, 'no line count for an untracked file');
    assert.equal(f.removed, null);
    assert.equal(f.patch, '');
  }
  assert.equal(mov.size, 4096, 'size comes from stat');
});

test('untracked listing is capped with an honest total', async () => {
  const repo = makeRepo();
  const many = UNTRACKED_LIST_CAP + 50;
  for (let i = 0; i < many; i++) fs.writeFileSync(path.join(repo, 'sub', `f${i}.dat`), '');
  const diff = await getWorkspaceChanges({ directory: path.join(repo, 'sub'), kind: 'code' });
  assert.equal(UNTRACKED_LIST_CAP, 200);
  assert.equal(diff.files.filter(f => f.status === 'untracked').length, UNTRACKED_LIST_CAP);
  assert.equal(diff.truncated, true);
  assert.equal(diff.untrackedTotal, many);
});

test('under the cap there is no truncation marker', async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'sub', 'one.dat'), '');
  const diff = await getWorkspaceChanges({ directory: path.join(repo, 'sub'), kind: 'code' });
  assert.equal(diff.truncated, undefined);
  assert.equal(diff.untrackedTotal, undefined);
});

test('resolveWorkspaceKind: an explicit kind wins; an invalid one throws', async () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'wschg-plain-'));
  assert.equal(await resolveWorkspaceKind({ directory: plain, kind: 'code' }), 'code');
  assert.equal(await resolveWorkspaceKind({ directory: makeRepo(), kind: 'documents' }), 'documents');
  await assert.rejects(() => resolveWorkspaceKind({ directory: plain, kind: 'photos' }), /kind/i);
});

test('resolveWorkspaceKind: absent kind is code ONLY at a repo top-level', async () => {
  const repo = makeRepo();
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'wschg-plain-'));
  assert.equal(await resolveWorkspaceKind({ directory: repo }), 'code');
  assert.equal(await resolveWorkspaceKind({ directory: path.join(repo, 'sub') }), 'documents');
  assert.equal(await resolveWorkspaceKind({ directory: plain }), 'documents');
  // Registry stores forward slashes; the comparison must not care.
  assert.equal(await resolveWorkspaceKind({ directory: repo.replace(/\\/g, '/') }), 'code');
});

test('a documents workspace runs no git: files are the touched paths, deduped', async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'root.txt'), 'dirty\n'); // a git diff WOULD show this
  const diff = await getWorkspaceChanges(
    { directory: repo, kind: 'documents' },
    { touched: ['notes/a.md', 'b.md', 'notes/a.md'] },
  );
  assert.equal(diff.kind, 'documents');
  assert.equal(diff.base, null);
  assert.deepEqual(diff.files.map(f => [f.path, f.status, f.added]),
    [['notes/a.md', 'touched', null], ['b.md', 'touched', null]]);
});

test('a documents workspace with nothing touched (REST refresh) is an empty list, not a git diff', async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'root.txt'), 'dirty\n');
  const diff = await getWorkspaceChanges({ directory: repo, kind: 'documents' });
  assert.deepEqual(diff, { kind: 'documents', base: null, files: [] });
});

test('a code workspace that is not a git repo is an empty diff (no throw)', async () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'wschg-plain-'));
  assert.deepEqual(await getWorkspaceChanges({ directory: plain, kind: 'code' }), { kind: 'code', base: null, files: [] });
});
