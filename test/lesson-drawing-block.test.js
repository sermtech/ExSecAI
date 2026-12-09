// ATDD (RED): the 'drawing' lesson block kind (Excalidraw).
// Target: scripts/dashboard/server/lib/lesson-blocks.js (add 'drawing').
//   drawing { mode:'link'|'embed', src?, state?, title? }
//     link  -> src is a safe drawing name (rendered live from the file)
//     embed -> state is a scene snapshot ({ elements:[] })
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBlock, BLOCK_KINDS, placeBlock, blockContextTable } from '../scripts/dashboard/server/lib/lesson-blocks.js';

const okScene = { type: 'excalidraw', elements: [], appState: {} };

test("BLOCK_KINDS includes 'drawing'", () => {
  assert.ok(BLOCK_KINDS.has('drawing'));
});

test('link mode requires a safe src name', () => {
  assert.ok(validateBlock({ kind: 'drawing', mode: 'link', src: 'architecture' }).ok);
  assert.equal(validateBlock({ kind: 'drawing', mode: 'link' }).ok, false); // no src
  assert.equal(validateBlock({ kind: 'drawing', mode: 'link', src: '' }).ok, false);
  assert.equal(validateBlock({ kind: 'drawing', mode: 'link', src: '../secret' }).ok, false);
  assert.equal(validateBlock({ kind: 'drawing', mode: 'link', src: 'a/b' }).ok, false);
});

test('embed mode requires a scene snapshot with an elements array', () => {
  assert.ok(validateBlock({ kind: 'drawing', mode: 'embed', state: okScene }).ok);
  assert.equal(validateBlock({ kind: 'drawing', mode: 'embed' }).ok, false); // no state
  assert.equal(validateBlock({ kind: 'drawing', mode: 'embed', state: { appState: {} } }).ok, false); // no elements[]
});

test('mode is required and must be link or embed', () => {
  assert.equal(validateBlock({ kind: 'drawing', src: 'x' }).ok, false);
  assert.equal(validateBlock({ kind: 'drawing', mode: 'nope', src: 'x' }).ok, false);
});

test('title, when present, must be a string', () => {
  assert.ok(validateBlock({ kind: 'drawing', mode: 'link', src: 'x', title: 'Flow' }).ok);
  assert.equal(validateBlock({ kind: 'drawing', mode: 'link', src: 'x', title: 5 }).ok, false);
});

test('placeBlock stamps an id and preserves an embed scene', () => {
  const placed = placeBlock({}, { kind: 'drawing', mode: 'embed', state: okScene });
  assert.match(placed.id, /^b-/);
  assert.deepEqual(placed.state, okScene);
});

test('blockContextTable summarizes a drawing block', () => {
  const lesson = { blocks: [{ id: 'b-1', kind: 'drawing', mode: 'link', src: 'architecture' }] };
  assert.match(blockContextTable(lesson), /b-1\|drawing\|architecture/);
});
