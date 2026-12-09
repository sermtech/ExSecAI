/**
 * What each node EMITTED, written beside the run record so a canvas can show a
 * node's input and output after the fact -- n8n's core loop, which had no
 * substrate here: `run-record.json` holds status and timing, never data.
 *
 * Two halves. `snapshotValue` turns an arbitrary body return into something JSON
 * can hold without lying about it (a Map is not `{}`, an Error is not `{}`, a
 * truncated string says so). And the executor writes the file on EVERY path a
 * node can end on, including the fatal one that aborts the run -- which is the
 * run whose data somebody actually needs to look at.
 *
 * Every test writes to a fresh `mkdtempSync` directory. Nothing here goes near
 * `D:\ExSecAI-Data`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { execute } from '../src/run/execute.ts';
import {
  NODE_OUTPUT_LIMITS,
  nodeOutputsPath,
  snapshotValue,
  type NodeOutputs,
} from '../src/run/node-outputs.ts';
import type { Graph } from '../src/graph/schema.ts';
import type { TriggerEvent } from '../src/graph/contracts.ts';
import type { Workflow } from '../src/graph/authoring.ts';

const EVENT: TriggerEvent = { id: 'evt-1', at: '2026-09-26T00:00:00.000Z', payload: { subject: 'hi' } };

function asWorkflow(graph: Graph): Workflow {
  return { id: graph.id, label: graph.label, decls: [], graph };
}

function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'automation-outputs-'));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function onDisk(dir: string): NodeOutputs {
  return JSON.parse(readFileSync(nodeOutputsPath(dir), 'utf8')) as NodeOutputs;
}

/** t -> a -> b */
const CHAIN: Graph = {
  id: 'w',
  label: 'w',
  nodes: [
    { id: 't', kind: 'trigger', label: 't' },
    { id: 'a', kind: 'step', label: 'a' },
    { id: 'b', kind: 'step', label: 'b' },
  ],
  edges: [
    { from: 't', to: 'a', kind: 'main', port: 0, inputPort: 0 },
    { from: 'a', to: 'b', kind: 'main', port: 0, inputPort: 0 },
  ],
};

/** t -> a, a --error--> handler */
const ROUTED: Graph = {
  id: 'w',
  label: 'w',
  nodes: [
    { id: 't', kind: 'trigger', label: 't' },
    { id: 'a', kind: 'step', label: 'a', canFail: true },
    { id: 'handler', kind: 'step', label: 'handler' },
  ],
  edges: [
    { from: 't', to: 'a', kind: 'main', port: 0, inputPort: 0 },
    { from: 'a', to: 'handler', kind: 'error', port: 1, inputPort: 0 },
  ],
};

// ---------------------------------------------------------------------------
// snapshotValue
// ---------------------------------------------------------------------------

test('plain JSON passes through unchanged', () => {
  const v = { a: 1, b: 'two', c: [true, null], d: { e: 1.5 } };
  assert.deepEqual(snapshotValue(v), v);
});

test('shapes JSON would silently flatten to {} are named instead', () => {
  const err = new TypeError('boom');
  assert.deepEqual(snapshotValue(new Map([['k', 1]])), { $type: 'Map', entries: [['k', 1]] });
  assert.deepEqual(snapshotValue(new Set([1, 2])), { $type: 'Set', values: [1, 2] });
  const e = snapshotValue(err) as Record<string, unknown>;
  assert.equal(e['$type'], 'Error');
  assert.equal(e['name'], 'TypeError');
  assert.equal(e['message'], 'boom');
  assert.deepEqual(snapshotValue(new Date('2026-09-26T00:00:00.000Z')), { $type: 'Date', iso: '2026-09-26T00:00:00.000Z' });
  assert.deepEqual(snapshotValue(undefined), { $type: 'undefined' });
  assert.deepEqual(snapshotValue(10n), { $type: 'BigInt', value: '10' });
});

test('an Error carries its cause chain, because the cause is usually the real reason', () => {
  const e = snapshotValue(new Error('outer', { cause: new Error('inner') })) as Record<string, unknown>;
  assert.equal((e['cause'] as Record<string, unknown>)['message'], 'inner');
});

test('a long string is cut AND says how much was cut', () => {
  const long = 'x'.repeat(NODE_OUTPUT_LIMITS.maxString + 500);
  const out = snapshotValue(long) as string;
  assert.ok(out.length < long.length);
  assert.match(out, /\[truncated 500 chars\]$/);
});

test('a long array is cut AND says how many items were dropped', () => {
  const arr = Array.from({ length: NODE_OUTPUT_LIMITS.maxItems + 7 }, (_, i) => i);
  const out = snapshotValue(arr) as unknown[];
  assert.equal(out.length, NODE_OUTPUT_LIMITS.maxItems + 1);
  assert.deepEqual(out[out.length - 1], { $truncated: 7 });
});

test('a cycle does not hang or throw', () => {
  const a: Record<string, unknown> = { name: 'a' };
  a['self'] = a;
  assert.deepEqual(snapshotValue(a), { name: 'a', self: { $type: 'Circular' } });
});

test('a shared (non-cyclic) reference is shown in both places', () => {
  const shared = { v: 1 };
  assert.deepEqual(snapshotValue({ x: shared, y: shared }), { x: { v: 1 }, y: { v: 1 } });
});

// ---------------------------------------------------------------------------
// the executor writes it
// ---------------------------------------------------------------------------

test('a completed run records every node\'s output, the trigger\'s payload included', async () => {
  await withTempDir(async (dir) => {
    await execute(asWorkflow(CHAIN), { a: async () => ({ n: 1 }), b: async () => 'B' }, EVENT, 'run-1', { recordDir: dir });
    const out = onDisk(dir);
    assert.equal(out.runId, 'run-1');
    assert.deepEqual(out.nodes['t']!.output, { subject: 'hi' });
    assert.equal(out.nodes['a']!.outcome, 'ok');
    assert.deepEqual(out.nodes['a']!.output, { n: 1 });
    assert.equal(out.nodes['b']!.output, 'B');
  });
});

test('a FATAL failure is recorded with its error before the run aborts', async () => {
  // The path that matters most and the easiest to miss: it throws out of the
  // executor without passing through `settle`, so a writer hooked only there
  // would leave the one failed run with no account of what broke.
  await withTempDir(async (dir) => {
    await assert.rejects(execute(
      asWorkflow(CHAIN),
      { a: async () => 'A', b: async () => { throw new Error('mailbox unreachable'); } },
      EVENT, 'run-1', { recordDir: dir },
    ));
    const out = onDisk(dir);
    assert.equal(out.nodes['a']!.output, 'A', 'what ran before the failure is kept');
    assert.equal(out.nodes['b']!.outcome, 'failed');
    assert.equal((out.nodes['b']!.output as Record<string, unknown>)['message'], 'mailbox unreachable');
  });
});

test('a ROUTED failure is recorded as failed, and its handler\'s output too', async () => {
  await withTempDir(async (dir) => {
    await execute(
      asWorkflow(ROUTED),
      { a: async () => { throw new Error('down'); }, handler: async () => 'handled' },
      EVENT, 'run-1', { recordDir: dir },
    );
    const out = onDisk(dir);
    assert.equal(out.nodes['a']!.outcome, 'failed');
    assert.equal((out.nodes['a']!.output as Record<string, unknown>)['message'], 'down');
    assert.equal(out.nodes['handler']!.output, 'handled');
  });
});

test('a node nothing reached is recorded as blocked, with no output', async () => {
  await withTempDir(async (dir) => {
    await execute(asWorkflow(ROUTED), { a: async () => 'fine', handler: async () => 'never' }, EVENT, 'run-1', { recordDir: dir });
    const out = onDisk(dir);
    assert.equal(out.nodes['handler']!.outcome, 'blocked');
    assert.equal('output' in out.nodes['handler']!, false);
  });
});

test('no recordDir, no file: an in-memory run writes nothing', async () => {
  await withTempDir(async (dir) => {
    await execute(asWorkflow(CHAIN), { a: async () => 'A', b: async () => 'B' }, EVENT, 'run-1');
    assert.equal(existsSync(nodeOutputsPath(dir)), false);
  });
});

test('nested nodes are keyed by path, the same keys the run record uses', async () => {
  const nested: Graph = {
    id: 'w',
    label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      {
        id: 'phase',
        kind: 'subgraph',
        label: 'phase',
        graph: {
          id: 'phase',
          label: 'phase',
          nodes: [{ id: 'entry', kind: 'trigger', label: 'entry' }, { id: 'x', kind: 'step', label: 'x' }],
          edges: [{ from: 'entry', to: 'x', kind: 'main', port: 0, inputPort: 0 }],
        },
      },
    ],
    edges: [{ from: 't', to: 'phase', kind: 'main', port: 0, inputPort: 0 }],
  };
  await withTempDir(async (dir) => {
    await execute(asWorkflow(nested), { x: async () => 'X' }, EVENT, 'run-1', { recordDir: dir });
    assert.equal(onDisk(dir).nodes['phase/x']!.output, 'X');
  });
});
