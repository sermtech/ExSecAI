/**
 * The durable run record, written by a real run.
 *
 * `run-record.test.ts` proves the module in isolation. This proves the executor
 * WRITES it, at the right moments, for the whole run including its nesting.
 *
 * Every test writes to a fresh `mkdtempSync` directory. Nothing here goes near
 * `D:\ExSecAI-Data`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { execute, type Bodies } from '../src/run/execute.ts';
import { createController } from '../src/run/controller.ts';
import { runRecordPath, type RunRecord } from '../src/run/run-record.ts';
import type { Graph } from '../src/graph/schema.ts';
import type { TriggerEvent } from '../src/graph/contracts.ts';
import type { Workflow } from '../src/graph/authoring.ts';

const EVENT: TriggerEvent = { id: 'evt-1', at: '2026-09-09T00:00:00.000Z', payload: 'P' };

function asWorkflow(graph: Graph): Workflow {
  return { id: graph.id, label: graph.label, decls: [], graph };
}

function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'automation-record-'));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** Reads what is actually on disk, never the in-memory object. */
function onDisk(dir: string): RunRecord {
  return JSON.parse(readFileSync(runRecordPath(dir), 'utf8')) as RunRecord;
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

/** t -> phase(entry -> x, entry -> y) */
function nested(config?: Record<string, unknown>): Graph {
  return {
    id: 'w',
    label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      {
        id: 'phase',
        kind: 'subgraph',
        label: 'phase',
        ...(config ? { config } : {}),
        graph: {
          id: 'phase',
          label: 'phase',
          nodes: [
            { id: 'entry', kind: 'trigger', label: 'entry' },
            { id: 'x', kind: 'step', label: 'x' },
            { id: 'y', kind: 'step', label: 'y' },
          ],
          edges: [
            { from: 'entry', to: 'x', kind: 'main', port: 0, inputPort: 0 },
            { from: 'entry', to: 'y', kind: 'main', port: 0, inputPort: 0 },
          ],
        },
      },
    ],
    edges: [{ from: 't', to: 'phase', kind: 'main', port: 0, inputPort: 0 }],
  };
}

test('a completed run leaves every node settled on disk', async () => {
  await withTempDir(async (dir) => {
    await execute(
      asWorkflow(CHAIN),
      { a: async () => 'A', b: async () => 'B' },
      EVENT,
      'run-1',
      { recordDir: dir },
    );

    const record = onDisk(dir);
    assert.equal(record.runId, 'run-1');
    assert.equal(record.automationId, 'w');
    assert.equal(record.status, 'complete');
    assert.equal(record.nodes['t']!.status, 'ok');
    assert.equal(record.nodes['a']!.status, 'ok');
    assert.equal(record.nodes['b']!.status, 'ok');
    assert.ok(record.nodes['a']!.startedAt, 'startedAt stamped');
    assert.ok(record.nodes['a']!.completedAt, 'completedAt stamped');
  });
});

test('a node is recorded as RUNNING while its body is still executing', async () => {
  // This is the whole point of the record. A crash mid-body must leave `running`
  // on disk -- the difference between "never started" and "may have half
  // happened". Read from inside the body, so it is the real interleaving.
  await withTempDir(async (dir) => {
    let seen: string | undefined;
    await execute(
      asWorkflow(CHAIN),
      {
        a: async () => {
          seen = onDisk(dir).nodes['a']!.status;
          return 'A';
        },
        b: async () => 'B',
      },
      EVENT,
      'run-1',
      { recordDir: dir },
    );

    assert.equal(seen, 'running', 'the file said running while the body ran');
    assert.equal(onDisk(dir).nodes['a']!.status, 'ok', 'and ok once it returned');
  });
});

test('nested nodes are recorded by path, in the same one file', async () => {
  await withTempDir(async (dir) => {
    await execute(
      asWorkflow(nested()),
      { x: async () => 'X', y: async () => 'Y' },
      EVENT,
      'run-1',
      { recordDir: dir },
    );

    const record = onDisk(dir);
    assert.equal(record.nodes['phase']!.status, 'ok');
    assert.equal(record.nodes['phase/x']!.status, 'ok');
    assert.equal(record.nodes['phase/y']!.status, 'ok');
    assert.equal(record.nodes['x'], undefined, 'a bare id is not a key');
  });
});

test('a failed run is recorded as failed; a stopped one as halted', async () => {
  // The host draws the same line: `failed` is a fault, `halted` is somebody's
  // decision. Collapsing them loses whether anyone chose this.
  await withTempDir(async (dir) => {
    await assert.rejects(() =>
      execute(
        asWorkflow(CHAIN),
        {
          a: async () => {
            throw new Error('boom');
          },
          b: async () => 'B',
        },
        EVENT,
        'run-1',
        { recordDir: dir },
      ),
    );
    const record = onDisk(dir);
    assert.equal(record.status, 'failed');
    assert.equal(record.nodes['a']!.status, 'failed');
    assert.equal(record.nodes['b']!.status, 'pending', 'b never got a turn');
  });

  await withTempDir(async (dir) => {
    const controller = createController();
    await assert.rejects(() =>
      execute(
        asWorkflow(CHAIN),
        {
          a: async () => {
            controller.abort('operator stopped it');
            return 'A';
          },
          b: async () => 'B',
        },
        EVENT,
        'run-1',
        { recordDir: dir, controller },
      ),
    );
    assert.equal(onDisk(dir).status, 'halted');
  });
});

test('a skipped node stays skipped across a retry, and attempts are counted', async () => {
  // Two things at once, because they only meet here. The operator's skip
  // outlives each attempt, so the record is asked to settle `skipped` again on
  // every one -- which is not a state change and must not be recorded as a move.
  // And the retry count belongs on disk, or a resumed run retries forever.
  await withTempDir(async (dir) => {
    const controller = createController();
    controller.skip('phase/x');
    let calls = 0;

    const bodies: Bodies = {
      x: async () => 'X',
      y: async () => {
        calls += 1;
        if (calls < 3) throw new Error(`attempt ${calls}`);
        return 'Y';
      },
    };

    const result = await execute(
      asWorkflow(nested({ retry: { max: 2 } })),
      bodies,
      EVENT,
      'run-1',
      { recordDir: dir, controller },
    );

    assert.equal(result.attempts['phase'], 3);
    const record = onDisk(dir);
    assert.equal(record.status, 'complete');
    assert.equal(record.nodes['phase']!.attempts, 3, 'the retry count is durable');
    assert.equal(record.nodes['phase/x']!.status, 'skipped', 'the decision survived every attempt');
    assert.equal(record.nodes['phase/y']!.status, 'ok');
  });
});

test('the record on disk is a complete account, readable without the executor', async () => {
  await withTempDir(async (dir) => {
    await execute(
      asWorkflow(nested()),
      { x: async () => 'X', y: async () => 'Y' },
      EVENT,
      'run-2',
      { recordDir: dir },
    );

    // Nothing in-memory is consulted: this is the file a dashboard or a resumed
    // process would read.
    const record = onDisk(dir);
    const statuses = Object.fromEntries(
      Object.entries(record.nodes).map(([key, entry]) => [key, entry.status]),
    );
    assert.deepEqual(statuses, {
      t: 'ok',
      phase: 'ok',
      'phase/entry': 'ok',
      'phase/x': 'ok',
      'phase/y': 'ok',
    });
    assert.ok(record.updatedAt >= record.startedAt!, 'updatedAt moves with the run');
  });
});
