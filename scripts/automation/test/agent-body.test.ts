/**
 * A CONFIG-DECLARED agent step: the thing that makes model, harness and access
 * editable without touching code.
 *
 * The claim being tested is narrow and load-bearing: the settings a canvas
 * writes into `graph.json` reach the harness UNCHANGED, and anything missing or
 * wrong is refused AT LOAD -- not at 04:00, down an error edge, as a degraded
 * success.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { agentBody, isAgentStep, modelAttachmentOf, readAgentStep } from '../src/host/agent-body.ts';
import { attachment, buildGraph, step, trigger } from '../src/graph/authoring.ts';
import { makeAgent } from '../src/graph/define.ts';
import type { AgentRun, AgentSpec } from '../src/graph/define.ts';
import type { Ctx } from '../src/graph/contracts.ts';
import type { Graph } from '../src/graph/schema.ts';

const NEVER_ABORTS = new AbortController().signal;

const ctx = (): Ctx => ({
  runId: 'run-1',
  event: { id: 'evt-1', at: '2026-09-11T00:00:00.000Z', payload: null },
  inputs: {},
  key: (stepId: string) => `x|evt-1|${stepId}`,
  // `agent-body` reads its settings from the GRAPH, not from `ctx.config` -- the
  // host resolves them at load and closes over them -- so an empty one is the
  // honest fixture here.
  config: {},
  signal: NEVER_ABORTS,
  upstream: {},
  loop: null,
});

/** A graph with one agent step, configured entirely as data. */
function graphWith(agentConfig: Record<string, unknown>, modelConfig: Record<string, unknown>): Graph {
  return buildGraph('demo', 'Demo', [
    trigger('wake'),
    attachment('review.model', 'model', modelConfig),
    step('review', { after: ['wake'], using: { model: ['review.model'] }, config: { agent: agentConfig } }),
  ]);
}

test('the declared settings reach the harness unchanged', async () => {
  // `config.agent.prompt` is a LITERAL. A prompt computed from an upstream
  // node's output is code and belongs in bodies.ts -- see the module header.
  const graph = graphWith(
    { access: 'read-only', cwd: 'E:/PROJECTS/thing', timeoutMinutes: 12, prompt: 'Review the diff' },
    { harness: 'claude-code', model: 'claude-opus-5' },
  );

  let seen: { spec: AgentSpec; prompt: string } | undefined;
  const body = agentBody(graph.nodes.find((n) => n.id === 'review')!, graph,
    async (spec, prompt): Promise<AgentRun> => {
      seen = { spec, prompt };
      return { text: 'done', costUsd: 0.31, turns: 2 };
    });

  const run = await body(ctx()) as AgentRun;

  assert.equal(run.text, 'done');
  assert.deepEqual(seen!.spec, {
    harness: 'claude-code',
    access: 'read-only',
    cwd: 'E:/PROJECTS/thing',
    model: 'claude-opus-5',
    timeoutMs: 12 * 60_000,
  });
  assert.equal(seen!.prompt, 'Review the diff');
});

test('the node-level signal reaches the session, so one node can be stopped', async () => {
  const graph = graphWith({ access: 'full', prompt: 'Go' }, { harness: 'pi', model: null });
  const controller = new AbortController();
  let received: AbortSignal | null = null;

  const body = agentBody(graph.nodes.find((n) => n.id === 'review')!, graph, async (_s, _p, signal) => {
    received = signal;
    return { text: '', costUsd: 0, turns: 1 };
  });

  await body({ ...ctx(), signal: controller.signal });
  assert.equal(received, controller.signal);
});

test('an absent model means the harness default, not a missing setting', async () => {
  const graph = graphWith({ access: 'read-only', prompt: 'Go' }, { harness: 'pi', model: null });
  const { spec } = readAgentStep(graph.nodes.find((n) => n.id === 'review')!, graph);
  assert.equal(spec.model, null);
  assert.equal(spec.cwd, null, 'and an absent cwd means the task run directory');
  assert.equal(spec.timeoutMs, undefined);
});

test('a step with no config.agent is not an agent step', () => {
  const graph = buildGraph('demo', 'Demo', [trigger('wake'), step('plain', { after: ['wake'] })]);
  assert.equal(isAgentStep(graph.nodes.find((n) => n.id === 'plain')!), false);
});

test('a MISSING HARNESS is refused by name -- there is no default', () => {
  // Which agent runs your work is not a detail. The harness lives on the model
  // attachment, so a node with no attachment wired to it has not said.
  const graph = buildGraph('demo', 'Demo', [
    trigger('wake'),
    step('review', { after: ['wake'], config: { agent: { access: 'full', prompt: 'Go' } } }),
  ]);
  assert.throws(
    () => readAgentStep(graph.nodes.find((n) => n.id === 'review')!, graph),
    /names no harness/,
  );
});

test('an UNKNOWN ACCESS TIER is refused, and so is an absent one', () => {
  for (const access of [undefined, '', 'sandboxed', 'readonly', true]) {
    const graph = graphWith({ access, prompt: 'Go' }, { harness: 'pi', model: null });
    assert.throws(
      () => readAgentStep(graph.nodes.find((n) => n.id === 'review')!, graph),
      /must be one of read-only, full/,
      `accepted access ${JSON.stringify(access)}`,
    );
  }
});

test('an ABSENT PROMPT is refused, naming bodies.ts as the alternative', () => {
  for (const prompt of [undefined, '', '   ', 42]) {
    const graph = graphWith({ access: 'full', prompt }, { harness: 'pi', model: null });
    assert.throws(
      () => readAgentStep(graph.nodes.find((n) => n.id === 'review')!, graph),
      /has no config\.agent\.prompt/,
      `accepted prompt ${JSON.stringify(prompt)}`,
    );
  }
});

test('a non-positive timeout is refused rather than silently ignored', () => {
  for (const timeoutMinutes of [0, -5, 'ten']) {
    const graph = graphWith({ access: 'full', prompt: 'Go', timeoutMinutes }, { harness: 'pi', model: null });
    assert.throws(
      () => readAgentStep(graph.nodes.find((n) => n.id === 'review')!, graph),
      /non-positive config\.agent\.timeoutMinutes/,
      `accepted timeoutMinutes ${JSON.stringify(timeoutMinutes)}`,
    );
  }
});

test('THE SHAPE IS makeAgent\'s, not a second one', () => {
  // A step authored in code and a step drawn on a canvas must produce the same
  // graph, or one renderer, one plan and one validator cannot serve both. This
  // asserts that by reading a `makeAgent` step with the config-driven reader.
  const ai = makeAgent(async () => ({ text: '', costUsd: 0, turns: 0 }));
  const graph = buildGraph('demo', 'Demo', [
    trigger('wake'),
    ...ai('review', {
      after: ['wake'], harness: 'claude-code', access: 'read-only',
      model: 'claude-opus-5', cwd: 'E:/repo', timeoutMinutes: 12,
    }, () => 'Review the diff'),
  ]);

  const node = graph.nodes.find((n) => n.id === 'review')!;
  assert.equal(isAgentStep(node), true);
  assert.equal(modelAttachmentOf('review', graph)?.id, 'review.model');

  // Everything except the prompt, which `makeAgent` holds as a closure and a
  // config-driven step holds as a literal. That is the ONE difference, and it is
  // the one a JSON file cannot avoid.
  assert.throws(() => readAgentStep(node, graph), /has no config\.agent\.prompt/);

  const withPrompt: Graph = {
    ...graph,
    nodes: graph.nodes.map((n) => (n.id === 'review'
      ? { ...n, config: { ...n.config, agent: { ...(n.config!['agent'] as object), prompt: 'Review the diff' } } }
      : n)),
  };
  assert.deepEqual(readAgentStep(withPrompt.nodes.find((n) => n.id === 'review')!, withPrompt).spec, {
    harness: 'claude-code',
    access: 'read-only',
    cwd: 'E:/repo',
    model: 'claude-opus-5',
    timeoutMs: 12 * 60_000,
  });
});
