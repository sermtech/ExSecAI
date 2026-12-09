/**
 * Graph schema checks: the covers relation and the authoring helpers.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { insideWindow, rowsOf } from '../src/graph/authoring.ts';
import { validateGraph, type Graph } from '../src/graph/schema.ts';

test('only notes may declare covers, and only over real non-note nodes', () => {
  const base: Graph = {
    id: 'g',
    label: 'g',
    nodes: [
      { id: 'a', kind: 'step', label: 'a' },
      { id: 'n', kind: 'note', label: 'n', covers: ['a'] },
    ],
    edges: [],
  };
  assert.deepEqual(validateGraph(base), []);

  const onAStep: Graph = {
    ...base,
    nodes: [{ id: 'a', kind: 'step', label: 'a', covers: ['a'] }],
  };
  assert.equal(validateGraph(onAStep).length, 1, 'a step may not cover anything');

  const unknown: Graph = {
    ...base,
    nodes: [base.nodes[0]!, { id: 'n', kind: 'note', label: 'n', covers: ['ghost'] }],
  };
  assert.equal(validateGraph(unknown).length, 1, 'covering a node that does not exist');
});

// The six layout and mermaid tests that lived here were deleted with the
// standalone viewer on 2026-09-09, when the core moved into `scripts/automation/`.
// `INTEGRATION-PLAN.md` section 2 has always had that viewer dying because the
// dashboard is React; its tests could not outlive it.

// ---------------------------------------------------------------------------
// Authoring helpers shared by the templates
// ---------------------------------------------------------------------------

test('insideWindow handles a window that WRAPS MIDNIGHT', () => {
  // This branch had no test at all. It was two byte-identical copies across
  // `daily-brief` and `ambient-watch` before they were hoisted, and breaking the
  // wrap branch left every other test green -- so a 22:00-07:00 quiet period
  // could have silently protected nothing and nothing would have said so.
  const at = (h: number, m = 0) => h * 60 + m;
  const NIGHT = '22:00-07:00';

  assert.equal(insideWindow(at(23), NIGHT), true, 'before midnight');
  assert.equal(insideWindow(at(2), NIGHT), true, 'after midnight');
  assert.equal(insideWindow(at(22), NIGHT), true, 'the start is inclusive');
  assert.equal(insideWindow(at(7), NIGHT), false, 'the end is exclusive');
  assert.equal(insideWindow(at(12), NIGHT), false, 'the middle of the day');
});

test('insideWindow handles an ordinary same-day window', () => {
  const at = (h: number) => h * 60;
  assert.equal(insideWindow(at(10), '09:00-17:00'), true);
  assert.equal(insideWindow(at(8), '09:00-17:00'), false);
  assert.equal(insideWindow(at(17), '09:00-17:00'), false, 'the end is exclusive here too');
});

test('a malformed or empty window never suppresses anything', () => {
  // Fail OPEN here, deliberately and unlike the rest of this codebase: a typo in
  // a quiet-hours string must not silence an automation the owner is relying on.
  // The cost is the opposite mistake -- it speaks when it should not -- which is
  // visible, where silence is not.
  for (const bad of ['', 'nonsense', '9:00-17:00', '22:00', '22:00-07:00 ']) {
    assert.equal(insideWindow(600, bad), false, `suppressed on ${JSON.stringify(bad)}`);
  }
});

test('rowsOf reads both shapes google-all returns', () => {
  assert.deepEqual(rowsOf({ data: [{ id: 1 }] }, 'messages'), [{ id: 1 }], 'a bare array');
  assert.deepEqual(rowsOf({ data: { messages: [{ id: 2 }] } }, 'messages'), [{ id: 2 }], 'a keyed object');
  assert.deepEqual(rowsOf({ data: { other: [1] } }, 'messages'), [], 'the wrong key is empty, not a throw');
  assert.deepEqual(rowsOf(null, 'messages'), [], 'and so is nothing at all');
});
