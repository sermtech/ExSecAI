/**
 * `file` -- the capability that unblocks five features across five templates.
 *
 * The containment rule itself is tested in `test/safe-path.test.js`, where every
 * escape is its own case and both halves of the guard are mutation-proved. What
 * is tested HERE is that this capability actually goes through it, that read and
 * write are two separate declared permissions, and that a preview reads for real
 * while writing nothing.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createFileStore } from '../scripts/supervisor/automation-file.js';
import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { createPreviewCapabilities } from '../scripts/supervisor/automation-preview.js';

const CODE_ROOT = path.resolve(import.meta.dirname, '..');

function dataRoot(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'auto-file-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'MEMORY'), { recursive: true });
  fs.writeFileSync(path.join(root, 'MEMORY', 'core.md'), '# core\nid: abc123\n', 'utf8');
  return root;
}

/** The live capability bag, with only what these assertions touch. */
function liveCaps(root, declared) {
  return createAutomationCapabilities({
    codeRoot: CODE_ROOT,
    dataRoot: root,
    configDir: path.join(root, 'CONFIG'),
    stableDir: path.join(root, 'stable'),
    account: null,
    declared: new Set(declared),
    automationId: 'file-test',
  });
}

// --- the store itself -------------------------------------------------------

test('read returns the file, write creates it, list names it', async (t) => {
  const root = dataRoot(t);
  const file = createFileStore({ dataRoot: root });

  assert.match(await file.read('MEMORY/core.md'), /id: abc123/);
  await file.write('MEMORY/notes/new.md', 'hello\n');
  assert.equal(fs.readFileSync(path.join(root, 'MEMORY', 'notes', 'new.md'), 'utf8'), 'hello\n');
  assert.deepEqual(await file.list('MEMORY/notes'), ['new.md']);
});

test('write CREATES THE PARENT DIRECTORY, so a first draft does not fail on a missing folder', async (t) => {
  const root = dataRoot(t);
  const file = createFileStore({ dataRoot: root });
  await file.write('TASKS/SELF/drafts/draft-a.md', 'x');
  assert.equal(fs.existsSync(path.join(root, 'TASKS', 'SELF', 'drafts', 'draft-a.md')), true);
});

test('write is ATOMIC -- no temporary file survives it', async (t) => {
  // The file a write names is usually a document the owner also reads. A
  // half-written queue file is a queue the next run cannot parse.
  const root = dataRoot(t);
  const file = createFileStore({ dataRoot: root });
  await file.write('MEMORY/queue.md', '- [ ] one\n');
  assert.deepEqual(fs.readdirSync(path.join(root, 'MEMORY')).sort(), ['core.md', 'queue.md']);
});

test('list("") and list(".") name the data root itself', async (t) => {
  // The one path `resolveWithin` refuses. A read or a write of a directory is
  // meaningless; a listing of it is not, so the affordance lives on `list` rather
  // than in the shared guard.
  const root = dataRoot(t);
  const file = createFileStore({ dataRoot: root });
  assert.deepEqual(await file.list(''), ['MEMORY']);
  assert.deepEqual(await file.list('.'), ['MEMORY']);
  await assert.rejects(() => file.read('.'), /resolves outside its root/);
});

test('a MISSING file THROWS rather than reading as empty', async (t) => {
  // Fail fast, the same rule `state` follows: an empty string is what a drained
  // queue looks like, so answering '' for "not there" makes the two indistinguishable.
  const root = dataRoot(t);
  const file = createFileStore({ dataRoot: root });
  await assert.rejects(() => file.read('MEMORY/nope.md'), /ENOENT/);
});

test('write refuses a non-string body by name', async (t) => {
  const root = dataRoot(t);
  const file = createFileStore({ dataRoot: root });
  for (const bad of [null, 7, { a: 1 }, undefined]) {
    await assert.rejects(() => file.write('x.md', bad), /needs a string/);
  }
});

test('every method goes through the containment rule', async (t) => {
  const root = dataRoot(t);
  const file = createFileStore({ dataRoot: root });
  fs.writeFileSync(path.join(path.dirname(root), 'outside.md'), 'secret', 'utf8');

  await assert.rejects(() => file.read('../outside.md'), /resolves outside its root/);
  await assert.rejects(() => file.write('../outside.md', 'x'), /resolves outside its root/);
  await assert.rejects(() => file.list('..'), /resolves outside its root/);
  await assert.rejects(
    () => file.read(path.join(path.dirname(root), 'outside.md')),
    /is an absolute path/,
  );
  assert.equal(fs.readFileSync(path.join(path.dirname(root), 'outside.md'), 'utf8'), 'secret');
});

// --- the declaration --------------------------------------------------------

test('an UNDECLARED file:write is refused while file:read still works', async (t) => {
  // The whole point of `uses`: an automation that declares only a read cannot
  // grow a write without the plan the owner approved changing too.
  const root = dataRoot(t);
  const caps = liveCaps(root, ['file:read']);

  assert.match(await caps.file.read('MEMORY/core.md'), /abc123/);
  await assert.rejects(() => caps.file.write('MEMORY/core.md', 'clobbered'), /does not declare/);
  assert.match(fs.readFileSync(path.join(root, 'MEMORY', 'core.md'), 'utf8'), /abc123/);
});

test('an UNDECLARED file:read is refused, and so is list', async (t) => {
  const root = dataRoot(t);
  const caps = liveCaps(root, ['file:write']);
  await assert.rejects(() => caps.file.read('MEMORY/core.md'), /performed "file:read"/);
  await assert.rejects(() => caps.file.list('MEMORY'), /performed "file:read"/);
  await caps.file.write('MEMORY/ok.md', 'yes');
});

test('declaring nothing permits nothing -- fail-closed', async (t) => {
  const root = dataRoot(t);
  const caps = liveCaps(root, []);
  await assert.rejects(() => caps.file.read('MEMORY/core.md'), /declared: \(none\)/);
  await assert.rejects(() => caps.file.write('MEMORY/x.md', 'x'), /declared: \(none\)/);
});

test('LIST DECLARES AS file:read -- looking is reading', async (t) => {
  const root = dataRoot(t);
  const caps = liveCaps(root, ['file:read']);
  assert.deepEqual(await caps.file.list('MEMORY'), ['core.md']);
});

test('capabilities with no dataRoot are refused at construction, not inside a step body', async () => {
  // A TypeError from `path.resolve(undefined, x)` would be routed down the step's
  // error edge and reported as a degraded but SUCCESSFUL run.
  assert.throws(() => createAutomationCapabilities({
    codeRoot: CODE_ROOT,
    configDir: 'c', stableDir: 's', account: null, declared: new Set(), automationId: 'x',
  }), /needs a dataRoot/);
});

// --- preview ----------------------------------------------------------------

test('PREVIEW reads for real and writes NOTHING to disk', async (t) => {
  const root = dataRoot(t);
  const { caps, journal } = createPreviewCapabilities({
    codeRoot: CODE_ROOT,
    dataRoot: root,
    account: null,
    declared: new Set(['file:read', 'file:write']),
    automationId: 'file-test',
  });

  assert.match(await caps.file.read('MEMORY/core.md'), /abc123/);
  assert.deepEqual(await caps.file.list('MEMORY'), ['core.md']);
  await caps.file.write('MEMORY/core.md', 'CLOBBERED');
  await caps.file.write('MEMORY/brand-new.md', 'also captured');

  // Reads happened; neither write did.
  assert.match(fs.readFileSync(path.join(root, 'MEMORY', 'core.md'), 'utf8'), /abc123/);
  assert.equal(fs.existsSync(path.join(root, 'MEMORY', 'brand-new.md')), false);
  assert.deepEqual(journal.fileReads.map((r) => `${r.kind} ${r.path}`),
    ['read MEMORY/core.md', 'list MEMORY']);
  assert.deepEqual(journal.fileWrites.map((w) => w.path), ['MEMORY/core.md', 'MEMORY/brand-new.md']);
});

test('PREVIEW applies the declaration before the read/write split', async (t) => {
  const root = dataRoot(t);
  const { caps } = createPreviewCapabilities({
    codeRoot: CODE_ROOT, dataRoot: root, account: null,
    declared: new Set(['file:read']), automationId: 'file-test',
  });
  await assert.rejects(() => caps.file.write('MEMORY/x.md', 'x'), /does not declare/);
});

test('a PREVIEW with no data root REFUSES a read rather than guessing one', async () => {
  const { caps } = createPreviewCapabilities({
    codeRoot: CODE_ROOT, account: null,
    declared: new Set(['file:read']), automationId: 'file-test',
  });
  await assert.rejects(() => caps.file.read('MEMORY/core.md'), /no data root/);
});
