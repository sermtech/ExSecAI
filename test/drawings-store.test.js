// ATDD (RED): Excalidraw drawings persistence under <ws>/.exsecai/drawings/.
// Target: scripts/dashboard/server/lib/drawings-store.js (does not exist yet).
// Mirrors lesson-store.js conventions (atomicWrite, fail-fast corrupt read).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  listDrawings, readDrawing, writeDrawing, deleteDrawing, drawingsDir,
} from '../scripts/dashboard/server/lib/drawings-store.js';

function tmpWs() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'drawings-store-'));
}
const scene = (over = {}) => ({
  type: 'excalidraw', version: 2, source: 'test', elements: [], appState: {}, files: {}, ...over,
});

test('writeDrawing writes <name>.excalidraw under .exsecai/drawings and readDrawing round-trips', () => {
  const ws = tmpWs();
  const r = writeDrawing(ws, 'architecture', scene({ elements: [{ id: 'e1', type: 'rectangle' }] }));
  assert.equal(r.name, 'architecture');
  assert.equal(r.file, 'architecture.excalidraw');
  assert.ok(fs.existsSync(path.join(ws, '.exsecai', 'drawings', 'architecture.excalidraw')));
  const back = readDrawing(ws, 'architecture');
  assert.equal(back.type, 'excalidraw');
  assert.equal(back.elements[0].id, 'e1');
});

test('invalid names are rejected (empty, traversal, separators, dotfile)', () => {
  const ws = tmpWs();
  for (const n of ['', '   ', '..', '../x', 'a/b', 'a\\b', '.hidden', 'x'.repeat(200)]) {
    assert.throws(() => writeDrawing(ws, n, scene()), /invalid drawing name/i, `should reject: ${JSON.stringify(n)}`);
  }
});

test('readDrawing returns null for missing but throws on corrupt (fail fast)', () => {
  const ws = tmpWs();
  assert.equal(readDrawing(ws, 'nope'), null);
  writeDrawing(ws, 'ok', scene());
  fs.writeFileSync(path.join(drawingsDir(ws), 'ok.excalidraw'), '{ bad json');
  assert.throws(() => readDrawing(ws, 'ok'), /corrupt|parse|JSON/i);
});

test('writeDrawing auto-suffixes on collision, but overwrite:true keeps the name', () => {
  const ws = tmpWs();
  assert.equal(writeDrawing(ws, 'diagram', scene()).name, 'diagram');
  assert.equal(writeDrawing(ws, 'diagram', scene()).name, 'diagram-2');
  assert.equal(writeDrawing(ws, 'diagram', scene()).name, 'diagram-3');
  // Explicit overwrite reuses the original name and does not create a new file.
  assert.equal(writeDrawing(ws, 'diagram', scene({ source: 'v2' }), { overwrite: true }).name, 'diagram');
  assert.equal(readDrawing(ws, 'diagram').source, 'v2');
});

test('writeDrawing rejects a non-object scene or a scene without an elements array', () => {
  const ws = tmpWs();
  assert.throws(() => writeDrawing(ws, 'a', null), /scene/i);
  assert.throws(() => writeDrawing(ws, 'a', 'nope'), /scene/i);
  assert.throws(() => writeDrawing(ws, 'a', { appState: {} }), /elements/i);
});

test('writeDrawing rejects an oversize scene', () => {
  const ws = tmpWs();
  const huge = scene({ source: 'x'.repeat(6 * 1024 * 1024) });
  assert.throws(() => writeDrawing(ws, 'big', huge), /exceeds|too large|size/i);
});

test('listDrawings returns .excalidraw files newest-first and ignores other files', async () => {
  const ws = tmpWs();
  writeDrawing(ws, 'older', scene());
  writeDrawing(ws, 'newer', scene());
  // Non-.excalidraw files must be ignored.
  fs.writeFileSync(path.join(drawingsDir(ws), 'notes.txt'), 'hi');
  // Force deterministic mtimes: older < newer.
  const old = new Date('2020-01-01T00:00:00Z');
  const now = new Date('2026-01-01T00:00:00Z');
  fs.utimesSync(path.join(drawingsDir(ws), 'older.excalidraw'), old, old);
  fs.utimesSync(path.join(drawingsDir(ws), 'newer.excalidraw'), now, now);
  const list = await listDrawings(ws);
  const names = list.map((d) => d.name);
  assert.deepEqual(names, ['newer', 'older']);
  assert.ok(list.every((d) => d.file.endsWith('.excalidraw')));
});

test('listDrawings on a workspace with no drawings folder returns []', async () => {
  const ws = tmpWs();
  assert.deepEqual(await listDrawings(ws), []);
});

test('deleteDrawing removes the file; deleting a missing drawing throws', () => {
  const ws = tmpWs();
  writeDrawing(ws, 'gone', scene());
  assert.deepEqual(deleteDrawing(ws, 'gone'), { ok: true });
  assert.equal(readDrawing(ws, 'gone'), null);
  assert.throws(() => deleteDrawing(ws, 'gone'), /not found/i);
});
