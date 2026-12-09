import { describe, it, expect } from 'vitest';

import { executionOrder, nodeInputs, nodeOutput, runsAgent, runStatuses, wouldSend } from './flow-run';
import type { AutomationRun, FlowGraph, FlowNode } from './types';

/**
 * What the node view shows from a recorded run: which nodes feed this one and
 * what each sent, and what this one emitted.
 *
 * What is at stake: an INPUT pane that showed the wrong upstream -- a model
 * attachment as if it were data, or a node that never fired as if it had -- is
 * a confident picture of a different run. And a run recorded before outputs
 * were captured must read as "not recorded", never as "emitted nothing".
 */

// wake -> read -> gather (canFail) --error--> gather-down ; gather -> join ; gather-down -> join
const GRAPH: FlowGraph = {
  id: 'pi',
  label: 'pi',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'read', kind: 'step', label: 'Read' },
    { id: 'gather', kind: 'step', label: 'Gather', canFail: true },
    { id: 'gather-down', kind: 'step', label: 'History unavailable' },
    { id: 'join', kind: 'merge', label: 'Everything' },
    { id: 'model', kind: 'attachment', label: 'model', config: { harness: 'pi' } },
  ],
  edges: [
    { from: 'wake', to: 'read', kind: 'main', port: 0, inputPort: 0 },
    { from: 'read', to: 'gather', kind: 'main', port: 0, inputPort: 0 },
    { from: 'gather', to: 'gather-down', kind: 'error', port: 1, inputPort: 0 },
    { from: 'gather', to: 'join', kind: 'main', port: 0, inputPort: 1 },
    { from: 'gather-down', to: 'join', kind: 'main', port: 0, inputPort: 1 },
    { from: 'model', to: 'gather', kind: 'model', port: 0, inputPort: 0 },
  ],
};

const RUN: AutomationRun = {
  runId: 'preview-1',
  source: 'preview',
  task: null,
  record: {
    status: 'complete',
    startedAt: '2026-09-26T00:00:00.000Z',
    updatedAt: '2026-09-26T00:00:05.000Z',
    nodes: {
      wake: { status: 'ok', startedAt: null, completedAt: null, attempts: 0 },
      read: { status: 'ok', startedAt: null, completedAt: null, attempts: 1 },
      gather: { status: 'failed', startedAt: null, completedAt: null, attempts: 1 },
      'gather-down': { status: 'ok', startedAt: null, completedAt: null, attempts: 1 },
      join: { status: 'ok', startedAt: null, completedAt: null, attempts: 1 },
      'phase/inner': { status: 'ok', startedAt: null, completedAt: null, attempts: 1 },
    },
  },
  outputs: {
    runId: 'preview-1',
    nodes: {
      wake: { outcome: 'ok', at: 't', output: { messageIds: ['m1'] } },
      read: { outcome: 'ok', at: 't', output: [{ id: 'm1' }] },
      gather: { outcome: 'failed', at: 't', output: { $type: 'Error', message: 'gmail down' } },
      'gather-down': { outcome: 'ok', at: 't', output: { outage: 'gmail down' } },
      join: { outcome: 'ok', at: 't', output: { merged: true } },
    },
  },
};

describe('runStatuses', () => {
  it('maps the top-level nodes and leaves nested keys to their subgraph', () => {
    const s = runStatuses(RUN);
    expect(s['gather']).toBe('failed');
    expect(s['join']).toBe('ok');
    // `phase/inner` is inside a subgraph the canvas draws as one card.
    expect(Object.keys(s)).not.toContain('phase/inner');
  });
});

describe('nodeInputs', () => {
  it('lists every DATA edge into the node, with what its source sent', () => {
    const inputs = nodeInputs(GRAPH, 'join', RUN);
    expect(inputs.map((i) => [i.from, i.edgeKind])).toEqual([['gather', 'main'], ['gather-down', 'main']]);
    expect(inputs[1].entry?.output).toEqual({ outage: 'gmail down' });
  });

  it('an ERROR edge is an input too, and says so', () => {
    const [input] = nodeInputs(GRAPH, 'gather-down', RUN);
    expect(input.from).toBe('gather');
    expect(input.edgeKind).toBe('error');
    expect(input.entry?.outcome).toBe('failed');
  });

  it('an ATTACHMENT is configuration, not data, and is not listed as an input', () => {
    expect(nodeInputs(GRAPH, 'gather', RUN).map((i) => i.from)).toEqual(['read']);
  });

  it('a source the run did not record gives a NULL entry, not an empty one', () => {
    const partial: AutomationRun = { ...RUN, outputs: { runId: 'preview-1', nodes: {} } };
    expect(nodeInputs(GRAPH, 'read', partial)[0].entry).toBeNull();
  });

  it('without a run the inputs are still listed -- the wiring is known, the data is not', () => {
    const inputs = nodeInputs(GRAPH, 'join', null);
    expect(inputs.map((i) => i.from)).toEqual(['gather', 'gather-down']);
    expect(inputs.every((i) => i.entry === null)).toBe(true);
  });

  it('carries the source label and port, so the pane names what the author wrote', () => {
    const [input] = nodeInputs(GRAPH, 'gather-down', RUN);
    expect(input.fromLabel).toBe('Gather');
    expect(input.port).toBe(1);
  });
});

describe('nodeOutput', () => {
  it('is the node\'s own entry', () => {
    expect(nodeOutput(RUN, 'gather')?.outcome).toBe('failed');
  });

  it('is null when the run holds no entry for it', () => {
    expect(nodeOutput(RUN, 'model')).toBeNull();
  });
});

describe('runsAgent', () => {
  const step = (over: Partial<FlowNode>): FlowNode => ({ id: 'n', kind: 'step', label: 'n', ...over });

  it('is true for the typed agent node and for a step declaring config.agent', () => {
    expect(runsAgent(step({ type: 'agent' }))).toBe(true);
    expect(runsAgent(step({ config: { agent: { harness: 'pi' } } }))).toBe(true);
  });

  it('is false for the model-call nodes, plain steps, and an agent key that is not an object', () => {
    expect(runsAgent(step({ type: 'write' }))).toBe(false);
    expect(runsAgent(step({ type: 'decide', kind: 'branch' }))).toBe(false);
    expect(runsAgent(step({}))).toBe(false);
    expect(runsAgent(step({ config: { agent: 'pi' } }))).toBe(false);
    expect(runsAgent(step({ config: { agent: null } }))).toBe(false);
    expect(runsAgent(step({ config: { agent: [] } }))).toBe(false);
  });

  it('is false for a node that is not a step even if it carries the type', () => {
    expect(runsAgent({ id: 'n', kind: 'branch', type: 'agent', label: 'n' })).toBe(false);
  });
});

describe('executionOrder', () => {
  const rec = (startedAt: string | null, completedAt: string | null = null) =>
    ({ status: 'ok' as const, startedAt, completedAt, attempts: 0 });
  const runOf = (nodes: AutomationRun['record']['nodes']): AutomationRun => ({
    runId: 'r', source: 'live', task: null,
    record: { status: 'complete', startedAt: null, updatedAt: 't', nodes },
    outputs: null,
  });

  it('orders by when each node STARTED, not by declaration order', () => {
    // The record lists nodes in graph declaration order; the run went a, then c, then b.
    const run = runOf({
      a: rec('2026-01-01T00:00:01Z'),
      b: rec('2026-01-01T00:00:05Z'),
      c: rec('2026-01-01T00:00:03Z'),
    });
    expect(executionOrder(run).map(([id]) => id)).toEqual(['a', 'c', 'b']);
  });

  it('a node that never started comes last, in declaration order; a settled-only stamp still places it', () => {
    const run = runOf({
      never1: rec(null),
      late: rec('2026-01-01T00:00:09Z'),
      settledOnly: rec(null, '2026-01-01T00:00:02Z'),
      never2: rec(null),
    });
    expect(executionOrder(run).map(([id]) => id)).toEqual(['settledOnly', 'late', 'never1', 'never2']);
  });

  it('keeps declaration order for equal stamps, and leaves nested (subgraph) keys to the caller', () => {
    const run = runOf({ x: rec('t'), y: rec('t'), 'x/inner': rec('t') });
    expect(executionOrder(run).map(([id]) => id)).toEqual(['x', 'y', 'x/inner']);
  });

  it('lists a graph DECLARED out of execution order in the order it RAN', () => {
    // The executor pre-creates one record key per node in DECLARATION order, so
    // a graph declared zeta, alpha, mid shows that order unless it is sorted.
    const declared = ['wake', 'zeta', 'alpha', 'mid'];
    const started: Record<string, string> = {
      wake: '2026-01-01T00:00:01Z', mid: '2026-01-01T00:00:02Z',
      alpha: '2026-01-01T00:00:03Z', zeta: '2026-01-01T00:00:04Z',
    };
    const run = runOf(Object.fromEntries(declared.map((id) => [id, rec(started[id])])));
    expect(Object.keys(run.record.nodes)).toEqual(declared); // the trap: declaration order
    expect(executionOrder(run).map(([id]) => id)).toEqual(['wake', 'mid', 'alpha', 'zeta']);
  });
});

describe('wouldSend', () => {
  const withJournal = (journal: AutomationRun['journal']): AutomationRun => ({ ...RUN, journal });
  const J: NonNullable<AutomationRun['journal']> = {
    llmCalls: [
      { node: 'read', kind: 'ask', prompt: 'RENDERED ASK', choices: null, model: null, real: false },
      { node: 'gather', kind: 'choose', prompt: 'PICK ONE', choices: ['a', 'b'], model: 'm', real: true },
    ],
    agents: [{ node: 'read', harness: 'pi', access: 'read-only', prompt: 'AGENT PROMPT' }],
    agentRuns: [{ node: 'join', harness: 'pi', access: 'full', prompt: 'RAN PROMPT' }],
  };

  it('is the rendered prompts of THIS node only, model calls and agents both', () => {
    const items = wouldSend(withJournal(J), 'read');
    expect(items.map((i) => [i.kind, i.prompt])).toEqual([['model', 'RENDERED ASK'], ['agent', 'AGENT PROMPT']]);
  });

  it('a decide (choose) carries its choices', () => {
    const [item] = wouldSend(withJournal(J), 'gather');
    expect(item.kind).toBe('decide');
    expect(item.choices).toEqual(['a', 'b']);
  });

  it('is empty without a journal (live run, old preview, no run) and for a node that sent nothing', () => {
    expect(wouldSend(withJournal(null), 'read')).toEqual([]);
    expect(wouldSend(null, 'read')).toEqual([]);
    expect(wouldSend(withJournal(J), 'wake')).toEqual([]);
  });

  it('a live run never shows it, even if a journal were attached', () => {
    expect(wouldSend({ ...withJournal(J), source: 'live' }, 'read')).toEqual([]);
  });
});
