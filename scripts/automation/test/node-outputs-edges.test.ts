/**
 * The two additions to `node-outputs.json` that a live canvas reads (slice A of
 * docs/plans/2026-09-29-automation-canvas-n8n-pass.md): `items` per node, counted
 * from the RAW value, and fired / dead per edge, decided by the executor.
 *
 * The canvas must not re-derive which port a branch chose, whether a loop is done
 * or whether an error edge carried -- that is the executor's rule, so it records it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { execute } from '../src/run/execute.ts';
import { edgeRunKey, loadOrCreateNodeOutputs, nodeOutputsPath, type NodeOutputs } from '../src/run/node-outputs.ts';
import { branch, loop, step, trigger, workflow } from '../src/graph/authoring.ts';
import type { Graph } from '../src/graph/schema.ts';
import type { Workflow } from '../src/graph/authoring.ts';
import type { TriggerEvent } from '../src/graph/contracts.ts';

const EVENT: TriggerEvent = { id: 'evt-1', at: '2026-09-29T00:00:00.000Z', payload: {} };

async function run(wf: Workflow, bodies: Record<string, unknown>): Promise<NodeOutputs> {
  const dir = mkdtempSync(join(tmpdir(), 'automation-edges-'));
  try {
    await execute(wf, bodies as never, EVENT, 'run-1', { recordDir: dir });
    return JSON.parse(readFileSync(nodeOutputsPath(dir), 'utf8')) as NodeOutputs;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const key = (from: string, to: string, kind = 'main', port = 0, inputPort = 0) => `${from}>${to}#${kind}:${port}:${inputPort}`;

// --- items -----------------------------------------------------------------

test('items: an array counts its length, a value counts one, nothing counts null', async () => {
  const wf = workflow('w', 'w', [
    trigger('t'),
    step('list', { after: ['t'] }),
    step('one', { after: ['list'] }),
    step('none', { after: ['one'] }),
  ]);
  const out = await run(wf, { list: async () => [1, 2, 3], one: async () => ({ a: 1 }), none: async () => undefined });
  assert.equal(out.nodes['list']!.items, 3);
  assert.equal(out.nodes['one']!.items, 1);
  assert.equal(out.nodes['none']!.items, null);
});

test('items: counted from the RAW value, so 150 rows report 150 while the snapshot keeps 100', async () => {
  const wf = workflow('w', 'w', [trigger('t'), step('big', { after: ['t'] })]);
  const out = await run(wf, { big: async () => Array.from({ length: 150 }, (_, i) => i) });
  assert.equal(out.nodes['big']!.items, 150);
  assert.equal((out.nodes['big']!.output as unknown[]).length, 101, '100 items plus the truncation marker');
});

test('items: a failed node and a blocked node carry no count (absent, never 0)', async () => {
  const graph: Graph = {
    id: 'w', label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      { id: 'a', kind: 'step', label: 'a', canFail: true },
      { id: 'h', kind: 'step', label: 'h' },
      { id: 'ok', kind: 'step', label: 'ok' },
    ],
    edges: [
      { from: 't', to: 'a', kind: 'main', port: 0, inputPort: 0 },
      { from: 'a', to: 'h', kind: 'error', port: 1, inputPort: 0 },
      { from: 'a', to: 'ok', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
  const out = await run({ id: 'w', label: 'w', decls: [], graph }, { a: async () => { throw new Error('x'); }, h: async () => 'h' });
  assert.equal(out.nodes['a']!.outcome, 'failed');
  assert.equal('items' in out.nodes['a']!, false);
  assert.equal(out.nodes['ok']!.outcome, 'blocked');
  assert.equal('items' in out.nodes['ok']!, false);
});

// --- edges -----------------------------------------------------------------

test('edges: a plain chain fires every edge', async () => {
  const wf = workflow('w', 'w', [trigger('t'), step('a', { after: ['t'] }), step('b', { after: ['a'] })]);
  const out = await run(wf, { a: async () => 1, b: async () => 2 });
  assert.deepEqual(out.edges, { [key('t', 'a')]: 'fired', [key('a', 'b')]: 'fired' });
});

test('edges: a branch fires the chosen port and marks the other dead, and the untaken side is dead all the way down', async () => {
  const wf = workflow('w', 'w', [
    trigger('t'),
    branch('gate', { after: ['t'], outputs: ['yes', 'no'] }),
    step('act', { after: [{ from: 'gate', port: 0 }] }),
    step('report', { after: ['act'] }),
    step('ignore', { after: [{ from: 'gate', port: 1 }] }),
  ]);
  const out = await run(wf, { gate: async () => false, act: async () => 1, report: async () => 1, ignore: async () => 1 });
  assert.equal(out.edges![key('gate', 'act', 'main', 0)], 'dead');
  assert.equal(out.edges![key('gate', 'ignore', 'main', 1)], 'fired');
  assert.equal(out.edges![key('act', 'report')], 'dead', 'a blocked node kills its outbound edges');
});

test('edges: a loop ends with its done port fired and its each-item port dead', async () => {
  const wf = workflow('w', 'w', [
    trigger('t'),
    loop('each', { after: ['t', 'handle'], outputs: ['done', 'item'] }),
    step('handle', { after: [{ from: 'each', port: 1 }] }),
    step('after', { after: [{ from: 'each', port: 0 }] }),
  ]);
  const out = await run(wf, {
    each: async function* () { yield 'a'; yield 'b'; },
    handle: async () => 'h',
    after: async () => 'x',
  });
  assert.equal(out.edges![key('each', 'after', 'main', 0)], 'fired');
  assert.equal(out.edges![key('each', 'handle', 'main', 1)], 'dead');
});

test('edges: an error edge fires only when the node failed, and the happy edge is dead then', async () => {
  const graph: Graph = {
    id: 'w', label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      { id: 'a', kind: 'step', label: 'a', canFail: true },
      { id: 'h', kind: 'step', label: 'h' },
      { id: 'next', kind: 'step', label: 'next' },
    ],
    edges: [
      { from: 't', to: 'a', kind: 'main', port: 0, inputPort: 0 },
      { from: 'a', to: 'h', kind: 'error', port: 1, inputPort: 0 },
      { from: 'a', to: 'next', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
  const wf: Workflow = { id: 'w', label: 'w', decls: [], graph };
  const failed = await run(wf, { a: async () => { throw new Error('x'); }, h: async () => 'h', next: async () => 'n' });
  assert.equal(failed.edges![key('a', 'h', 'error', 1)], 'fired');
  assert.equal(failed.edges![key('a', 'next')], 'dead');
  const fine = await run(wf, { a: async () => 'ok', h: async () => 'h', next: async () => 'n' });
  assert.equal(fine.edges![key('a', 'h', 'error', 1)], 'dead');
  assert.equal(fine.edges![key('a', 'next')], 'fired');
});

test('edges: a nested edge is keyed with its subgraph prefix, like node keys', () => {
  assert.equal(
    edgeRunKey('phase', { from: 'entry', to: 'x', kind: 'main', port: 0, inputPort: 0 }),
    'phase/entry>phase/x#main:0:0',
  );
});

test('edges: a file written before edges existed still loads, with none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'automation-edges-old-'));
  try {
    writeFileSync(nodeOutputsPath(dir), JSON.stringify({ runId: 'r', nodes: { a: { outcome: 'ok', at: 'x', output: 1 } } }));
    const loaded = loadOrCreateNodeOutputs(dir, 'r');
    assert.equal(loaded.edges, undefined);
    assert.equal(loaded.nodes['a']!.items, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
