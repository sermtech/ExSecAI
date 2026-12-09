/**
 * A config-declared agent step's prompt is a TEMPLATE, and its answer may be
 * JSON checked against a schema. What is pinned here:
 *   - a literal prompt (no `{{`) reaches the harness byte-for-byte, with no env
 *   - a templated prompt sees upstream outputs and `file "x"`
 *   - JSON output: ONE retry (a second SESSION) that quotes the problems, then throw
 *   - every reference in an agent prompt is checked at LOAD with the same check
 *     typed nodes get, and `file "x"` derives `file:read`
 * The runner is a fake: no session, no model.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { agentBody, readAgentStep } from '../src/host/agent-body.ts';
import type { Ctx } from '../src/graph/contracts.ts';
import type { AgentRun, AgentSpec, AutomationCapabilities } from '../src/graph/define.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { derivedActions, graphProblems, type NodeEnv } from '../src/nodes/registry.ts';

const n = (id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, label: id, ...extra });
const edge = (from: string, to: string, kind: 'main' | 'model' = 'main', port = 0) => ({ from, to, kind, port, inputPort: 0 });

/** trigger -> prep -> review(agent), with the model attachment wired to review. */
function graphWith(agent: Record<string, unknown>, extraNodes: GraphNode[] = [], extraEdges: ReturnType<typeof edge>[] = []): Graph {
  return {
    id: 'g', label: 'g',
    nodes: [
      n('wake', 'trigger'),
      n('prep', 'step', { type: 'set', config: { fields: { title: 'Quarterly plan', list: '{{ trigger.names }}' } } }),
      n('review.model', 'attachment', { config: { harness: 'pi', model: 'x/y' } }),
      n('review', 'step', { config: { agent: { access: 'read-only', prompt: 'p', ...agent } } }),
      ...extraNodes,
    ],
    edges: [edge('wake', 'prep'), edge('prep', 'review'), edge('review.model', 'review', 'model'), ...extraEdges],
  };
}

const reviewOf = (g: Graph): GraphNode => g.nodes.find((x) => x.id === 'review')!;

function fakeEnv(reads: string[] = []): NodeEnv {
  const caps = {
    file: { read: async (p: string) => { reads.push(p); return 'RULES TEXT'; }, write: async () => { throw new Error('no'); }, list: async () => [] },
  } as unknown as AutomationCapabilities;
  return {
    caps, automationDir: 'AUTOMATIONS/demo', runDir: 'runs/r1', timeZone: 'America/New_York',
    now: () => new Date('2026-06-15T16:00:00Z'), llmBackend: 'pi', onRunSuccess: () => undefined,
    updateState: async () => { throw new Error('unused'); },
    resolveDataPath: () => { throw new Error('unused'); },
  };
}

const ctx = (upstream: Record<string, unknown> = {}): Ctx => ({
  runId: 'r', event: { id: 'e', at: '2026-06-15T12:00:00.000Z', payload: { names: ['Ann', 'Bo'] } },
  inputs: {}, key: (s) => `k|${s}`, config: {}, signal: new AbortController().signal, upstream, loop: null,
});

interface Session { spec: AgentSpec; prompt: string }
function runner(answers: string[], sessions: Session[] = []) {
  return async (spec: AgentSpec, prompt: string): Promise<AgentRun> => {
    sessions.push({ spec, prompt });
    const text = answers.shift();
    if (text === undefined) throw new Error('fake agent ran out of answers');
    return { text, costUsd: 0.5, turns: 2 };
  };
}

// ------------------------------------------------------------ literal passthrough

test('a literal prompt reaches the harness byte-for-byte and needs no env', async () => {
  const literals = [
    'Review the diff',
    '  padded\n\ttabs and trailing space  \n',
    'braces { like } this and } that but no double-open',
    'a lone } and a { brace, and {single} braces',
  ];
  for (const prompt of literals) {
    const sessions: Session[] = [];
    const body = agentBody(reviewOf(graphWith({ prompt })), graphWith({ prompt }), runner(['ok'], sessions));
    await body(ctx());
    assert.equal(sessions[0]!.prompt, prompt);
  }
});

test('a prompt with {{ but no env is refused at build, naming the node', () => {
  const g = graphWith({ prompt: 'Title: {{ prep.title }}' });
  assert.throws(() => agentBody(reviewOf(g), g, runner([])), /agent step "review".*template.*env/s);
});

// ------------------------------------------------------------ templates

test('a templated prompt resolves upstream outputs, trigger data and file "x"', async () => {
  const reads: string[] = [];
  const g = graphWith({ prompt: 'Title: {{ prep.title }} / {{ trigger.names | join ", " }}\n{{ file "rules.md" }}' });
  const sessions: Session[] = [];
  const body = agentBody(reviewOf(g), g, runner(['done'], sessions), fakeEnv(reads));
  const out = await body(ctx({ prep: { title: 'Quarterly plan' } })) as AgentRun;
  assert.equal(sessions[0]!.prompt, 'Title: Quarterly plan / Ann, Bo\nRULES TEXT');
  assert.deepEqual(reads, ['AUTOMATIONS/demo/rules.md']);
  assert.equal(out.text, 'done', 'without output/schema the AgentRun is returned unchanged');
});

test('a prompt that resolves to a non-string is refused, and a missing reference throws', async () => {
  const g = graphWith({ prompt: '{{ prep.list }}' });
  await assert.rejects(agentBody(reviewOf(g), g, runner(['x']), fakeEnv())(ctx({ prep: { list: ['a'] } })), /not text/);
  const g2 = graphWith({ prompt: 'x {{ prep.nope }}' });
  await assert.rejects(agentBody(reviewOf(g2), g2, runner(['x']), fakeEnv())(ctx({ prep: { title: 't' } })), /nope/);
});

// ------------------------------------------------------------ json output

const SCHEMA = { type: 'object', properties: { verdict: { type: 'string', enum: ['pass', 'fail'] }, notes: { type: 'array', items: { type: 'string' } } }, required: ['verdict'] };
const jsonGraph = (): Graph => graphWith({ prompt: 'Judge it', output: 'json', schema: SCHEMA });

test('json output: fenced, bare and prose-wrapped answers all parse; the schema is in the prompt; result carries json + AgentRun fields', async () => {
  for (const answer of ['```json\n{"verdict":"pass"}\n```', '{"verdict":"pass"}', 'My verdict: {"verdict":"pass","notes":["a"]} done']) {
    const sessions: Session[] = [];
    const g = jsonGraph();
    const out = await agentBody(reviewOf(g), g, runner([answer], sessions), fakeEnv())(ctx()) as AgentRun & { json: { verdict: string } };
    assert.equal(sessions.length, 1);
    assert.match(sessions[0]!.prompt, /^Judge it/);
    assert.match(sessions[0]!.prompt, /JSON Schema/);
    assert.equal(out.json.verdict, 'pass');
    assert.equal(out.text, answer);
    assert.equal(out.costUsd, 0.5);
  }
});

test('json output: a bad first answer costs a SECOND SESSION that quotes the problems; cost and turns add up', async () => {
  const sessions: Session[] = [];
  const g = jsonGraph();
  const out = await agentBody(reviewOf(g), g, runner(['{"verdict":"maybe"}', '{"verdict":"fail"}'], sessions), fakeEnv())(ctx()) as AgentRun & { json: unknown };
  assert.equal(sessions.length, 2);
  assert.match(sessions[1]!.prompt, /expected one of \["pass","fail"\], got "maybe"/);
  assert.match(sessions[1]!.prompt, /\{"verdict":"maybe"\}/);
  assert.deepEqual(out.json, { verdict: 'fail' });
  assert.equal(out.costUsd, 1, 'both sessions are paid for and both are reported');
  assert.equal(out.turns, 4);
  assert.equal(out.text, '{"verdict":"fail"}', 'text is the accepted answer');
});

test('json output: still wrong after the retry throws naming the problems, and never opens a third session', async () => {
  for (const [a, b, expected] of [
    ['no json here', 'nor here', /contains no JSON/],
    ['{"notes":[]}', '{"notes":[1]}', /\$\.notes\[0\]: expected string, got number/],
    ['{"verdict":"pass"}'.replace('pass', 'x'), '[1]', /expected object, got array/],
  ] as const) {
    const sessions: Session[] = [];
    const g = jsonGraph();
    await assert.rejects(agentBody(reviewOf(g), g, runner([a, b, 'THIRD'], sessions), fakeEnv())(ctx()), expected);
    assert.equal(sessions.length, 2);
  }
});

test('output: "text" is accepted and behaves as no output setting', async () => {
  const g = graphWith({ prompt: 'p', output: 'text' });
  const out = await agentBody(reviewOf(g), g, runner(['hi']), fakeEnv())(ctx()) as AgentRun;
  assert.equal(out.text, 'hi');
  assert.equal(Object.hasOwn(out, 'json'), false);
});

test('readAgentStep refuses a bad output/schema combination at load', () => {
  const bad = (agent: Record<string, unknown>) => () => readAgentStep(reviewOf(graphWith(agent)), graphWith(agent));
  assert.throws(bad({ output: 'xml' }), /output "xml".*text or json/s);
  assert.throws(bad({ output: 'json' }), /needs a schema/);
  assert.throws(bad({ schema: SCHEMA }), /schema.*output is not json/s);
  assert.throws(bad({ output: 'json', schema: { type: 'object', bogus: true } }), /unknown keyword "bogus"/);
  assert.throws(bad({ output: 'json', schema: 'nope' }), /schema must be an object/);
  assert.doesNotThrow(bad({ output: 'json', schema: SCHEMA }));
});

// ------------------------------------------------------------ load-time reference checks

const problems = (g: Graph) => graphProblems('g', g, 'pi').join('\n');

test('graphProblems checks agent-step prompt references with the typed-node rules', () => {
  assert.equal(problems(graphWith({ prompt: 'Title: {{ prep.title }} {{ trigger.x }}' })), '');
  assert.equal(problems(graphWith({ prompt: 'literal' })), '');

  assert.match(problems(graphWith({ prompt: '{{ ghost.x }}' })), /agent step "review".*node "ghost", which does not exist/);
  // `late` exists but runs after review, so it is not an ancestor.
  const late = graphWith({ prompt: '{{ late.x }}' }, [n('late', 'step', { type: 'set', config: { fields: { x: '1' } } })], [edge('review', 'late')]);
  assert.match(problems(late), /node "late", which is not an ancestor of "review"/);
  assert.match(problems(graphWith({ prompt: '{{ item.x }}' })), /\{\{ item \}\} is only available inside a loop body/);
  assert.match(problems(graphWith({ prompt: '{{ file "../x" }}' })), /must not climb out/);
  assert.match(problems(graphWith({ prompt: '{{ file "C:/abs" }}' })), /must be relative/);
  assert.equal(problems(graphWith({ prompt: '{{ file "/MEMORY/abs.md" }}' })), '', 'a leading slash is a read-only data-root path');
  assert.match(problems(graphWith({ prompt: '{{ nope | bogus }}' })), /review/);
  const base = graphWith({ prompt: '{{ trigger.x }}' });
  const shadow: Graph = {
    ...base,
    nodes: base.nodes.map((x) => (x.id === 'wake' ? { ...x, id: 'trigger' } : x)),
    edges: base.edges.map((e) => ({ ...e, from: e.from === 'wake' ? 'trigger' : e.from })),
  };
  assert.match(problems(shadow), /"trigger" is ambiguous/);
});

test('graphProblems checks an agent step even when the graph has NO typed node', () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [n('wake', 'trigger'), n('review.model', 'attachment', { config: { harness: 'pi' } }), n('review', 'step', { config: { agent: { access: 'read-only', prompt: 'x {{ ghost.y }}' } } })],
    edges: [edge('wake', 'review'), edge('review.model', 'review', 'model')],
  };
  assert.match(problems(g), /agent step "review" prompt: references node "ghost"/);
  assert.deepEqual(derivedActions({ ...g, nodes: g.nodes.map((x) => (x.id === 'review' ? n('review', 'step', { config: { agent: { access: 'read-only', prompt: '{{ file "a.md" }}' } } }) : x)) }, 'pi'), ['file:read', 'agent:pi']);
});

test('graphProblems: an agent step in a loop body may use item; and outside one it is refused', () => {
  const outside = graphWith({ prompt: 'Handle {{ item.name }}' });
  assert.match(problems(outside), /only available inside a loop body/);
  const base = graphWith({ prompt: 'Handle {{ item.name }}' });
  const g: Graph = {
    ...base,
    nodes: base.nodes.map((x) => (x.id === 'prep' ? n('prep', 'loop', { type: 'for-each', outputs: ['done', 'each'], config: { list: '{{ trigger.names }}' } }) : x)),
    edges: [...base.edges.map((e) => (e.from === 'prep' && e.to === 'review' ? { ...e, port: 1 } : e)), edge('review', 'prep')],
  };
  assert.equal(problems(g), '');
});

test('derivedActions: file:read for file "x" in an agent prompt, only the harness for a literal one', () => {
  // `agent:pi` is the harness the step's model attachment names (Phase 3: derived, not hand-declared).
  assert.deepEqual(derivedActions(graphWith({ prompt: 'Rules: {{ file "rules.md" }}' }), 'pi'), ['file:read', 'agent:pi']);
  assert.deepEqual(derivedActions(graphWith({ prompt: 'plain' }), 'pi'), ['agent:pi']);
  assert.deepEqual(derivedActions(graphWith({ prompt: '{{ prep.title }}' }), 'pi'), ['agent:pi']);
});
