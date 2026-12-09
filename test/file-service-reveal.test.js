/**
 * Reveal lives on FileService so that containment has ONE implementation shared
 * by every scope (DATA_ROOT, a workspace, a Ralph loop, a workflow context).
 * These tests pin that: the guard is `_resolvePath`, not a per-route table.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { FileService, FileError } from '../scripts/dashboard/server/lib/file-service.js';

function scope() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-reveal-'));
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sub', 'note.md'), '# hi\n');
  const calls = [];
  return { root, calls, svc: new FileService(root, { spawnReveal: (a) => calls.push(a) }) };
}

test('a directory is OPENED', () => {
  const { root, calls, svc } = scope();
  const out = svc.revealPath('sub');
  assert.equal(out.mode, 'open');
  assert.deepEqual(calls, [[path.join(root, 'sub')]]);
});

test('a file is SELECTED inside its folder, derived from the path not a flag', () => {
  const { root, calls, svc } = scope();
  const out = svc.revealPath('sub/note.md');
  assert.equal(out.mode, 'select');
  assert.deepEqual(calls, [[`/select,${path.join(root, 'sub', 'note.md')}`]]);
});

test('the scope root itself is revealable', () => {
  const { root, calls, svc } = scope();
  assert.equal(svc.revealPath('').mode, 'open');
  assert.deepEqual(calls, [[root]]);
});

/**
 * Asserts the 400 specifically, and points at a target that EXISTS. Both matter:
 * a mutation that bypassed _resolvePath still "threw FileError" on a nonexistent
 * path (404), so an assert-that-it-throws test passed for the wrong reason and
 * would have shipped the bypass. The escape must be refused BEFORE the file is
 * ever looked at.
 */
test('traversal to a REAL file outside the root is refused with 400, and nothing spawns', () => {
  const { root, calls, svc } = scope();
  const parent = path.dirname(root);
  const bait = path.join(parent, `bait-${path.basename(root)}.txt`);
  fs.writeFileSync(bait, 'should never be revealed\n');
  try {
    const rel = `../${path.basename(bait)}`;
    try {
      svc.revealPath(rel);
      assert.fail('traversal to an existing file must be refused');
    } catch (err) {
      assert.equal(err.statusCode ?? err.status, 400, 'must be refused by containment, not by a missing-file 404');
    }
    for (const p of ['../../etc/passwd', 'sub/../../x']) {
      assert.throws(() => svc.revealPath(p), FileError, `expected refusal for ${p}`);
    }
    assert.equal(calls.length, 0);
  } finally {
    fs.rmSync(bait, { force: true });
  }
});

test('a path that does not exist is 404, not an empty window', () => {
  const { calls, svc } = scope();
  try {
    svc.revealPath('sub/nope.md');
    assert.fail('should have thrown');
  } catch (err) {
    assert.equal(err.statusCode ?? err.status, 404);
  }
  assert.equal(calls.length, 0);
});

test('two scopes never see each other -- the root is whatever each was built with', () => {
  const a = scope();
  const b = scope();
  // b's file is a real file, but it is not inside a's root, so a cannot reach it.
  const rel = path.relative(a.root, path.join(b.root, 'sub', 'note.md')).replace(/\\/g, '/');
  assert.throws(() => a.svc.revealPath(rel), FileError);
  assert.equal(a.calls.length, 0);
});
