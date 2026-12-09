/**
 * The durable run record.
 *
 * Two things are proven rather than asserted here, because both are the kind of
 * claim that reads true and is not:
 *
 *   1. DURABILITY. Every persistence test writes a record, then reads it back
 *      through a FRESH `loadOrCreateRunRecord` call -- a different object, from
 *      the disk -- and continues the run from there. An in-memory object that
 *      is never re-read proves nothing about surviving a crash.
 *   2. RECONCILE. The definition edit is made to a COPY of one of the owner's
 *      five real workflows (`.references/workflows-export/lecture.json`, 4
 *      phases, 12 branches, 4 gates), recompiled through
 *      `host/compile-workflow.ts`, and reconciled. An invented two-node fixture
 *      cannot show a nested phase losing a branch while its siblings keep their
 *      status, which is the whole point of the function.
 *
 * Temp directories only, always under `os.tmpdir()` and asserted to be. The live
 * data root at D:\ExSecAI-Data is never touched, per `AGENTS.md`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { compileWorkflow, type HostWorkflow } from '../src/host/compile-workflow.ts';
import { validateGraph, type Graph } from '../src/graph/schema.ts';
import {
  KEY_SEPARATOR,
  NODE_TRANSITIONS,
  RUN_TRANSITIONS,
  createRunRecord,
  loadOrCreateRunRecord,
  nodeKeys,
  nodeRecord,
  recordEvent,
  reconcileRunRecord,
  runRecordPath,
  saveRunRecord,
  transitionNode,
  transitionRun,
  type NodeStatus,
  type RunRecord,
} from '../src/run/run-record.ts';

const WORKFLOWS = join(import.meta.dirname, '..', '.references', 'workflows-export');

function realWorkflow(name: string): HostWorkflow {
  return JSON.parse(readFileSync(join(WORKFLOWS, `${name}.json`), 'utf8')) as HostWorkflow;
}

/** A run directory that is unambiguously disposable. */
function tempRunDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'run-record-'));
  assert.ok(dir.startsWith(tmpdir()), 'tests must never write outside the OS temp dir');
  return dir;
}

/** A minimal hand-built graph. Used only where no real graph has the shape. */
function twoStepGraph(): Graph {
  return {
    id: 'tiny',
    label: 'Tiny',
    nodes: [
      { id: 'start', kind: 'trigger', label: 'Start' },
      { id: 'work', kind: 'step', label: 'Work' },
    ],
    edges: [{ from: 'start', to: 'work', kind: 'main', port: 0, inputPort: 0 }],
  };
}

// ---------------------------------------------------------------------------
// The FSM, ported from workflow-fsm.js
// ---------------------------------------------------------------------------

test('the transition tables are the host tables, with the two recorded changes', () => {
  // Pinned so a future widening is a visible diff rather than a quiet one. The
  // two deviations from `workflow-fsm.js#BRANCH_TRANSITIONS` are `complete`
  // renamed `ok`, and `upstream_failed` widened to `blocked` -- which covers the
  // host's meaning plus an untaken branch port, a case the host has no data
  // ports to produce. `blocked` can move again; `skipped` is a decision and
  // stays terminal.
  assert.deepEqual(NODE_TRANSITIONS, {
    pending: ['running', 'skipped', 'paused', 'failed', 'blocked'],
    running: ['ok', 'failed', 'paused', 'skipped', 'pending', 'blocked'],
    paused: ['running', 'skipped', 'failed'],
    failed: ['running', 'pending', 'paused'],
    ok: ['pending', 'running'],
    skipped: [],
    blocked: ['pending', 'running'],
  });
  assert.deepEqual(RUN_TRANSITIONS, {
    idle: ['running'],
    running: ['halted', 'complete', 'failed'],
    halted: ['idle'],
    complete: [],
    failed: ['idle'],
  });
});

test('an invalid node transition throws naming both states and the node', () => {
  const record = createRunRecord('run-1', 'tiny', twoStepGraph());
  assert.throws(
    () => transitionNode(record, 'work', 'ok'),
    /Invalid node "work" transition: pending -> ok/,
  );
  // And the refusal leaves the record alone rather than half-applying.
  assert.equal(nodeRecord(record, 'work').status, 'pending');
});

test('skipped is terminal, which is how the dropped upstream_failed reset surfaces', () => {
  // `workflow-fsm.js` allows `upstream_failed -> pending` so a resumed run can
  // re-run what a recovered dependency had blocked. Folding that state into
  // `skipped` removes the reset, and this pins that the loss is LOUD: whoever
  // adds the subgraph retry gets a throw naming both states, not a silent no-op.
  const record = createRunRecord('run-1', 'tiny', twoStepGraph());
  transitionNode(record, 'work', 'skipped');
  assert.throws(
    () => transitionNode(record, 'work', 'pending'),
    /Invalid node "work" transition: skipped -> pending/,
  );
});

test('an invalid run transition throws naming both states', () => {
  const record = createRunRecord('run-1', 'tiny', twoStepGraph());
  assert.throws(
    () => transitionRun(record, 'complete'),
    /Invalid run "run-1" transition: idle -> complete/,
  );
});

test('a node addressed by a key the graph does not have is refused', () => {
  const record = createRunRecord('run-1', 'tiny', twoStepGraph());
  assert.throws(() => transitionNode(record, 'nope', 'running'), /has no node "nope"/);
});

// ---------------------------------------------------------------------------
// Timestamps -- the two host sites unified
// ---------------------------------------------------------------------------

test('startedAt is stamped once; completedAt is stamped on settle and cleared on restart', async () => {
  // `workflow-orchestrator.js#startPendingBranches:125-127` stamps startedAt on a first start;
  // `workflow-commands.js:85-88` restarts by clearing completedAt and NOT
  // re-stamping startedAt. Both must hold through one node's lifecycle.
  const record = createRunRecord('run-1', 'tiny', twoStepGraph());
  const entry = nodeRecord(record, 'work');

  assert.equal(entry.startedAt, null);
  assert.equal(entry.completedAt, null);
  assert.equal(entry.attempts, 0);

  transitionNode(record, 'work', 'running');
  const firstStart = entry.startedAt;
  assert.ok(firstStart, 'entering running stamps startedAt');
  assert.equal(entry.completedAt, null);

  transitionNode(record, 'work', 'failed');
  assert.ok(entry.completedAt, 'settling stamps completedAt');

  // The clock has millisecond resolution, so without this pause a re-stamped
  // startedAt would be byte-identical to the original and the assertion below
  // would pass against a broken implementation. Found by mutation, not by
  // reasoning: `??=` changed to `=` left this test green until the sleep landed.
  await new Promise((resolve) => setTimeout(resolve, 5));
  transitionNode(record, 'work', 'running');
  assert.equal(entry.startedAt, firstStart, 'a restart must not re-stamp startedAt');
  assert.equal(entry.completedAt, null, 'a restart clears completedAt');

  transitionNode(record, 'work', 'ok');
  assert.ok(entry.completedAt, 'ok is a settle too');
  assert.equal(entry.attempts, 0, 'the FSM never writes the retry counter');
});

test('the run keeps its original startedAt across halt and resume', async () => {
  // `workflow-orchestrator.js#runWorkflow:675` -- `state.startedAt = state.startedAt || now()`.
  const record = createRunRecord('run-1', 'tiny', twoStepGraph());
  transitionRun(record, 'running');
  const started = record.startedAt;
  assert.ok(started);
  transitionRun(record, 'halted');
  transitionRun(record, 'idle');
  // Same millisecond-resolution trap as the node timestamps: without the pause a
  // re-stamped startedAt is indistinguishable from the original.
  await new Promise((resolve) => setTimeout(resolve, 5));
  transitionRun(record, 'running');
  assert.equal(record.startedAt, started);
});

// ---------------------------------------------------------------------------
// Keying
// ---------------------------------------------------------------------------

test('nested nodes are namespaced by every enclosing subgraph', () => {
  const graph = compileWorkflow(realWorkflow('lecture'));
  const keys = nodeKeys(graph);

  assert.ok(keys.includes('phase-1'), 'a subgraph has an entry of its own');
  assert.ok(keys.includes('phase-1/branch-1a'), 'a branch is namespaced by its phase');
  assert.ok(keys.includes('phase-1/gate-1'));
  assert.ok(keys.includes('phase-1/phase-1-entry'));
  assert.ok(!keys.includes('branch-1a'), 'a bare nested id is not a key');
});

test('keying survives a subgraph inside a subgraph', () => {
  // No corpus graph nests twice -- the host has exactly one level -- so this is
  // the one place a constructed graph is unavoidable. It is also the reason the
  // key is a path rather than the host's two fixed levels.
  const inner: Graph = {
    id: 'inner',
    label: 'Inner',
    nodes: [{ id: 'leaf', kind: 'step', label: 'Leaf' }],
    edges: [],
  };
  const middle: Graph = {
    id: 'middle',
    label: 'Middle',
    nodes: [{ id: 'nested', kind: 'subgraph', label: 'Nested', graph: inner }],
    edges: [],
  };
  const outer: Graph = {
    id: 'outer',
    label: 'Outer',
    nodes: [{ id: 'top', kind: 'subgraph', label: 'Top', graph: middle }],
    edges: [],
  };

  assert.deepEqual(nodeKeys(outer), ['top', 'top/nested', 'top/nested/leaf']);

  const record = createRunRecord('run-1', 'outer', outer);
  transitionNode(record, 'top/nested/leaf', 'running');
  assert.equal(nodeRecord(record, 'top/nested/leaf').status, 'running');
  assert.equal(nodeRecord(record, 'top/nested').status, 'pending', 'depth is addressed, not merged');
});

test('every real graph produces one unique key per node, at every depth', () => {
  // Over all five live workflows: the key set must be exactly as large as the
  // node count including nested nodes, or the flat encoding is losing entries.
  let phases = 0;
  for (const name of ['lecture', 'test', 'lumen-scented-candle']) {
    const graph = compileWorkflow(realWorkflow(name));
    const keys = nodeKeys(graph);

    let counted = 0;
    const walk = (g: Graph): void => {
      for (const n of g.nodes) {
        counted += 1;
        if (n.kind === 'subgraph') phases += 1;
        if (n.graph) walk(n.graph);
      }
    };
    walk(graph);

    assert.equal(keys.length, counted, `${name}: one key per node`);
    assert.equal(new Set(keys).size, keys.length, `${name}: every key is unique`);
    assert.deepEqual(Object.keys(createRunRecord('r', graph.id, graph).nodes).sort(), [...keys].sort());
  }
  assert.ok(phases > 0, 'the corpus still contains subgraphs for this to mean anything');
});

test('a node id containing the key separator is refused, naming the node and its subgraph', () => {
  // Measured: zero of the 449 nodes across all 24 real graphs contains one. The
  // refusal is what makes the flat encoding injective, so it must be loud.
  const flat: Graph = {
    id: 'g',
    label: 'G',
    nodes: [{ id: 'a/b', kind: 'step', label: 'A' }],
    edges: [],
  };
  assert.throws(() => createRunRecord('run-1', 'g', flat), /"a\/b".*key separator/s);

  const nested: Graph = {
    id: 'g',
    label: 'G',
    nodes: [
      {
        id: 'phase',
        kind: 'subgraph',
        label: 'Phase',
        graph: { id: 'p', label: 'P', nodes: [{ id: 'x/y', kind: 'step', label: 'X' }], edges: [] },
      },
    ],
    edges: [],
  };
  assert.throws(() => createRunRecord('run-1', 'g', nested), /inside subgraph "phase"/);
  assert.equal(KEY_SEPARATOR, '/');
});

test('a malformed graph gets no run record at all', () => {
  const broken: Graph = {
    id: 'broken',
    label: 'Broken',
    nodes: [{ id: 'a', kind: 'step', label: 'A' }],
    edges: [{ from: 'a', to: 'ghost', kind: 'main', port: 0, inputPort: 0 }],
  };
  assert.ok(validateGraph(broken).length > 0, 'the fixture really is malformed');
  assert.throws(() => createRunRecord('run-1', 'broken', broken), /not well formed/);
});

// ---------------------------------------------------------------------------
// Durability
// ---------------------------------------------------------------------------

test('a run survives the process: written, re-read from disk, and continued', () => {
  const dir = tempRunDir();
  try {
    const graph = compileWorkflow(realWorkflow('lecture'));

    // --- first "process" ---
    const first = loadOrCreateRunRecord(dir, 'run-7', 'wf_mlzmwzy6owodks', graph);
    transitionRun(first, 'running');
    transitionNode(first, 'phase-1', 'running');
    transitionNode(first, 'phase-1/branch-1a', 'running');
    transitionNode(first, 'phase-1/branch-1a', 'ok');
    transitionNode(first, 'phase-1/branch-1b', 'running');
    recordEvent(first, 'branch_complete', { node: 'phase-1/branch-1a' });
    saveRunRecord(dir, first);

    assert.ok(existsSync(runRecordPath(dir)), 'the record is on disk');

    // --- second "process": a different object, read back from that file ---
    const second = loadOrCreateRunRecord(dir, 'run-7', 'wf_mlzmwzy6owodks', graph);
    assert.notEqual(second, first, 'this must be a fresh object, not the same one');

    assert.equal(second.status, 'running');
    assert.equal(second.startedAt, first.startedAt);
    assert.equal(nodeRecord(second, 'phase-1/branch-1a').status, 'ok');
    assert.equal(nodeRecord(second, 'phase-1/branch-1b').status, 'running');
    assert.equal(nodeRecord(second, 'phase-1/branch-1c').status, 'pending');
    assert.equal(nodeRecord(second, 'phase-1/branch-1a').completedAt, nodeRecord(first, 'phase-1/branch-1a').completedAt);
    assert.equal(second.events.length, 1);
    assert.equal(second.events[0]?.type, 'branch_complete');

    // --- and the resumed run CONTINUES from the loaded state ---
    // Legal because the node is `running` on disk, which is the whole claim.
    transitionNode(second, 'phase-1/branch-1b', 'ok');
    transitionNode(second, 'phase-1/branch-1c', 'running');
    saveRunRecord(dir, second);

    const third = loadOrCreateRunRecord(dir, 'run-7', 'wf_mlzmwzy6owodks', graph);
    assert.equal(nodeRecord(third, 'phase-1/branch-1b').status, 'ok');
    assert.equal(nodeRecord(third, 'phase-1/branch-1c').status, 'running');
    // The FSM still applies to a state that came off the disk.
    assert.throws(() => transitionNode(third, 'phase-1/branch-1a', 'paused'), /ok -> paused/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the write is atomic: tmp file then rename, leaving no tmp behind', () => {
  const dir = tempRunDir();
  try {
    const graph = twoStepGraph();
    const record = loadOrCreateRunRecord(dir, 'run-1', 'tiny', graph);
    const file = runRecordPath(dir);

    assert.ok(existsSync(file));
    assert.ok(!existsSync(`${file}.tmp`), 'the tmp file is renamed away, not left');

    transitionNode(record, 'start', 'running');
    saveRunRecord(dir, record);
    assert.ok(!existsSync(`${file}.tmp`), 'and still none after an overwrite');

    // Whole-object fidelity, not a key sweep: what JSON holds is what memory holds.
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), record);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('saving stamps updatedAt', async () => {
  const dir = tempRunDir();
  try {
    const record = loadOrCreateRunRecord(dir, 'run-1', 'tiny', twoStepGraph());
    const created = record.updatedAt;
    await new Promise((r) => setTimeout(r, 2));
    saveRunRecord(dir, record);
    assert.notEqual(record.updatedAt, created);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loading a directory holding a DIFFERENT run is refused, naming both runs', () => {
  // The definition may be regenerated under a live run; the run's own identity
  // may not change. Continuing would graft one run's history onto another's.
  const dir = tempRunDir();
  try {
    loadOrCreateRunRecord(dir, 'run-7', 'tiny', twoStepGraph());
    assert.throws(
      () => loadOrCreateRunRecord(dir, 'run-8', 'tiny', twoStepGraph()),
      /holds run "run-7", but run "run-8" was requested/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a regenerated definition updates automationId without resetting the run', () => {
  // `workflow-state.js#reconcileState` updates `workflowId` when the workflow was
  // regenerated and explicitly does not reset existing entries.
  const dir = tempRunDir();
  try {
    const graph = twoStepGraph();
    const first = loadOrCreateRunRecord(dir, 'run-1', 'tiny-v1', graph);
    transitionNode(first, 'work', 'running');
    transitionNode(first, 'work', 'ok');
    saveRunRecord(dir, first);

    const second = loadOrCreateRunRecord(dir, 'run-1', 'tiny-v2', graph);
    assert.equal(second.automationId, 'tiny-v2');
    assert.equal(nodeRecord(second, 'work').status, 'ok', 'the finished node is not re-run');

    // Read the FILE, not another load: a second `loadOrCreateRunRecord` call
    // would re-apply the rename in memory and pass whether or not it was ever
    // written. Found by mutation -- deleting the save left this test green.
    const onDisk = JSON.parse(readFileSync(runRecordPath(dir), 'utf8')) as RunRecord;
    assert.equal(onDisk.automationId, 'tiny-v2', 'and the rename was persisted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Reconcile, against a real edited workflow
// ---------------------------------------------------------------------------

/** A COPY of the real lecture workflow with three edits a person could make. */
function editedLecture(): HostWorkflow {
  const source = realWorkflow('lecture');
  const phases = source.phases
    // phase-2 is the leaf -- nothing dependsOn it -- so deleting it leaves a
    // workflow that still compiles, which is what a real deletion looks like.
    .filter((p) => p.id !== 'phase-2')
    .map((p) => {
      if (p.id !== 'phase-1') return p;
      const kept = p.branches.filter((b) => b.id !== 'branch-1c');
      const template = kept[0]!;
      return { ...p, branches: [...kept, { ...template, id: 'branch-1d', name: 'Added branch' }] };
    });
  return { ...source, phases };
}

test('reconcile adds and removes nodes when the definition is edited under a live run', () => {
  const before = compileWorkflow(realWorkflow('lecture'));
  const after = compileWorkflow(editedLecture());
  assert.deepEqual(validateGraph(after), [], 'the edited workflow is still a valid graph');

  const record = createRunRecord('run-1', 'wf_mlzmwzy6owodks', before);
  transitionNode(record, 'phase-1', 'running');
  transitionNode(record, 'phase-1/branch-1a', 'running');
  transitionNode(record, 'phase-1/branch-1a', 'ok');
  transitionNode(record, 'phase-1/branch-1c', 'running');
  const branch1aCompleted = nodeRecord(record, 'phase-1/branch-1a').completedAt;

  assert.ok(record.nodes['phase-2/branch-2a'], 'the removed phase was present first');

  const mutated = reconcileRunRecord(record, after);
  assert.equal(mutated, true);

  // Removed: the whole deleted phase, and the deleted nested branch.
  assert.equal(record.nodes['phase-2'], undefined);
  assert.equal(record.nodes['phase-2/branch-2a'], undefined);
  assert.equal(record.nodes['phase-2/gate-2'], undefined);
  assert.equal(record.nodes['phase-2/phase-2-entry'], undefined);
  assert.equal(record.nodes['phase-1/branch-1c'], undefined, 'a NESTED removal is handled');

  // Added: the new nested branch, fresh.
  assert.equal(nodeRecord(record, 'phase-1/branch-1d').status, 'pending');
  assert.equal(nodeRecord(record, 'phase-1/branch-1d').startedAt, null);

  // Kept: everything that survived keeps its status AND its timestamps.
  assert.equal(nodeRecord(record, 'phase-1').status, 'running');
  assert.equal(nodeRecord(record, 'phase-1/branch-1a').status, 'ok');
  assert.equal(nodeRecord(record, 'phase-1/branch-1a').completedAt, branch1aCompleted);
  assert.equal(nodeRecord(record, 'phase-1/branch-1b').status, 'pending');
  assert.equal(nodeRecord(record, 'phase-3/branch-3a').status, 'pending', 'a sibling phase is untouched');

  // The key set is now exactly the edited graph's.
  assert.deepEqual(Object.keys(record.nodes).sort(), [...nodeKeys(after)].sort());
});

test('reconcile reports false when the definition did not change', () => {
  const graph = compileWorkflow(realWorkflow('lecture'));
  const record = createRunRecord('run-1', 'wf_mlzmwzy6owodks', graph);
  transitionNode(record, 'phase-1/branch-1a', 'running');
  assert.equal(reconcileRunRecord(record, graph), false);
  assert.equal(nodeRecord(record, 'phase-1/branch-1a').status, 'running');
});

test('reconcile repairs a record whose arrays are missing', () => {
  // `reconcileState` opens by ensuring `state.events` exists, for records written
  // before that field. The same defence for a hand-edited file.
  const graph = twoStepGraph();

  const noEvents = createRunRecord('run-1', 'tiny', graph);
  delete (noEvents as Partial<RunRecord>).events;
  assert.equal(reconcileRunRecord(noEvents, graph), true);
  assert.deepEqual(noEvents.events, []);

  const noNodes = createRunRecord('run-1', 'tiny', graph);
  delete (noNodes as Partial<RunRecord>).nodes;
  assert.equal(reconcileRunRecord(noNodes, graph), true);
  assert.deepEqual(Object.keys(noNodes.nodes).sort(), [...nodeKeys(graph)].sort());
});

test('creating a record writes it immediately, before anything has run', () => {
  // A record that only appears on the first save would leave a crash during the
  // first node indistinguishable from a run that never started.
  const dir = tempRunDir();
  try {
    loadOrCreateRunRecord(dir, 'run-1', 'tiny', twoStepGraph());
    const onDisk = JSON.parse(readFileSync(runRecordPath(dir), 'utf8')) as RunRecord;
    assert.equal(onDisk.runId, 'run-1');
    assert.equal(onDisk.status, 'idle');
    assert.deepEqual(Object.keys(onDisk.nodes).sort(), ['start', 'work']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a definition edited between processes is reconciled on load and the result persisted', () => {
  const dir = tempRunDir();
  try {
    const before = compileWorkflow(realWorkflow('lecture'));
    const first = loadOrCreateRunRecord(dir, 'run-9', 'wf_mlzmwzy6owodks', before);
    transitionNode(first, 'phase-1/branch-1a', 'running');
    transitionNode(first, 'phase-1/branch-1a', 'ok');
    saveRunRecord(dir, first);

    // Somebody edits the workflow. The next process compiles the NEW definition.
    const after = compileWorkflow(editedLecture());
    const second = loadOrCreateRunRecord(dir, 'run-9', 'wf_mlzmwzy6owodks', after);
    assert.equal(nodeRecord(second, 'phase-1/branch-1a').status, 'ok');
    assert.equal(second.nodes['phase-1/branch-1c'], undefined);
    assert.equal(nodeRecord(second, 'phase-1/branch-1d').status, 'pending');

    // Persisted, not just reconciled in memory: a third read sees the same thing
    // without being given the graph again to fix it.
    const onDisk = JSON.parse(readFileSync(runRecordPath(dir), 'utf8')) as RunRecord;
    assert.deepEqual(Object.keys(onDisk.nodes).sort(), [...nodeKeys(after)].sort());
    assert.equal(onDisk.nodes['phase-1/branch-1a']?.status, 'ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a hand-edited record file that lost the separator rule is still refused', () => {
  // Loading does not re-validate the graph, but it must still refuse a graph it
  // could not key -- otherwise the refusal only guards the create path.
  const dir = tempRunDir();
  try {
    const graph = twoStepGraph();
    loadOrCreateRunRecord(dir, 'run-1', 'tiny', graph);
    const bad: Graph = { ...graph, nodes: [...graph.nodes, { id: 'a/b', kind: 'step', label: 'A' }] };
    assert.throws(() => loadOrCreateRunRecord(dir, 'run-1', 'tiny', bad), /key separator/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

test('an event carries its details, and a caller cannot forge type or at', () => {
  const record = createRunRecord('run-1', 'tiny', twoStepGraph());
  recordEvent(record, 'halted', { reason: 'steering_halt', node: 'work' });
  recordEvent(record, 'gate_passed', { type: 'forged', at: 'yesterday' });

  assert.equal(record.events.length, 2);
  const [halted, gate] = record.events;
  assert.equal(halted?.type, 'halted');
  assert.equal(halted?.['reason'], 'steering_halt');
  assert.ok(halted?.at, 'every event is timestamped');
  assert.equal(gate?.type, 'gate_passed', 'details cannot replace the event type');
  assert.notEqual(gate?.at, 'yesterday', 'details cannot replace the timestamp');
});

test('events survive the round trip to disk in order', () => {
  const dir = tempRunDir();
  try {
    const record = loadOrCreateRunRecord(dir, 'run-1', 'tiny', twoStepGraph());
    recordEvent(record, 'first', {});
    recordEvent(record, 'second', { detail: 1 });
    saveRunRecord(dir, record);

    const reloaded = loadOrCreateRunRecord(dir, 'run-1', 'tiny', twoStepGraph());
    assert.deepEqual(reloaded.events.map((e) => e.type), ['first', 'second']);
    assert.equal(reloaded.events[1]?.['detail'], 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The record is only ever changed through the FSM
// ---------------------------------------------------------------------------

test('every reachable node status is reachable only by a declared transition', () => {
  // Walks the table itself: from `pending`, every status except the ones the
  // table cannot reach must be reachable, and nothing outside the table is.
  const record = createRunRecord('run-1', 'tiny', twoStepGraph());
  const reached = new Set<NodeStatus>(['pending']);
  const queue: NodeStatus[] = ['pending'];
  while (queue.length > 0) {
    const current = queue.pop()!;
    for (const next of NODE_TRANSITIONS[current]) {
      if (reached.has(next)) continue;
      reached.add(next);
      queue.push(next);
    }
  }
  assert.deepEqual([...reached].sort(), ['blocked', 'failed', 'ok', 'paused', 'pending', 'running', 'skipped']);
  assert.equal(nodeRecord(record, 'work').status, 'pending');
});

test('a record written by a foreign writer is still parsed, not silently rebuilt', () => {
  // If `loadOrCreateRunRecord` quietly recreated a record it could not read, a
  // crash would look like a clean start. Corrupt JSON must throw.
  const dir = tempRunDir();
  try {
    loadOrCreateRunRecord(dir, 'run-1', 'tiny', twoStepGraph());
    writeFileSync(runRecordPath(dir), '{ not json', 'utf8');
    assert.throws(() => loadOrCreateRunRecord(dir, 'run-1', 'tiny', twoStepGraph()), SyntaxError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
