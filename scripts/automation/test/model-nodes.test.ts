/**
 * `decide` and `write`, built through the registry and run by the real executor
 * against a FAKE llm (never a real model). What is proved here that a unit test
 * of the parser is not: the schema reaches the model, the retry prompt quotes the
 * problems and the rejected answer, exactly one retry happens, and a failed
 * decision never becomes a port.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Body } from '../src/graph/contracts.ts';
import type { AutomationCapabilities, LlmOptions } from '../src/graph/define.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { execute, type Bodies } from '../src/run/execute.ts';
import { buildTypedBody, derivedActions, graphProblems, type NodeEnv } from '../src/nodes/registry.ts';

const EVENT = { id: 'e-1', at: '2026-06-15T12:00:00.000Z', payload: { subject: 'Invoice due', names: ['Ann', 'Bo'] } };

interface Calls { ask: { prompt: string; opts?: LlmOptions }[]; choose: { prompt: string; choices: readonly string[]; opts?: LlmOptions }[] }

function fakeEnv(answers: string[], calls: Calls, chooseImpl?: (choices: readonly string[]) => { choice: string; why: string }): NodeEnv {
  const caps = {
    file: { read: async () => 'FILE TEXT', write: async () => { throw new Error('no'); }, list: async () => [] },
    llm: {
      ask: async (prompt: string, opts?: LlmOptions) => {
        calls.ask.push({ prompt, ...(opts ? { opts } : {}) });
        const next = answers.shift();
        if (next === undefined) throw new Error('fake llm ran out of answers');
        return next;
      },
      choose: async (prompt: string, choices: readonly string[], opts?: LlmOptions) => {
        calls.choose.push({ prompt, choices, ...(opts ? { opts } : {}) });
        if (!chooseImpl) throw new Error('fake llm.choose not scripted');
        return chooseImpl(choices);
      },
    },
  } as unknown as AutomationCapabilities;
  return {
    caps, automationDir: 'AUTOMATIONS/demo', runDir: 'runs/r1', timeZone: 'America/New_York',
    now: () => new Date('2026-06-15T16:00:00Z'), llmBackend: 'pi', onRunSuccess: () => undefined,
    updateState: async () => { throw new Error('unused'); },
    resolveDataPath: () => { throw new Error('unused'); },
  };
}

const n = (id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, label: id, ...extra });
const edge = (from: string, to: string, port = 0) => ({ from, to, kind: 'main' as const, port, inputPort: 0 });
const calls = (): Calls => ({ ask: [], choose: [] });

async function run(graph: Graph, env: NodeEnv) {
  assert.deepEqual(graphProblems(graph.id, graph, 'pi'), [], 'fixture must be valid');
  const bodies: Bodies = {};
  for (const node of graph.nodes) if (node.type !== undefined) bodies[node.id] = buildTypedBody(node, graph, env) as Body;
  return { run: await execute({ id: graph.id, label: graph.id, decls: [], graph }, bodies, EVENT, 'r-1'), bodies };
}

/** A node that throws fails the run (no error edge here); the message must name the cause. */
async function runFails(graph: Graph, env: NodeEnv, expected: RegExp): Promise<void> {
  await assert.rejects(run(graph, env), expected);
}

const SCHEMA = { type: 'object', properties: { title: { type: 'string' }, n: { type: 'integer' } }, required: ['title'] };

const writeGraph = (config: Record<string, unknown>): Graph => ({
  id: 'g', label: 'g',
  nodes: [n('t', 'trigger'), n('w', 'step', { type: 'write', config })],
  edges: [edge('t', 'w')],
});

// ---------------------------------------------------------------- write

test('write text: the resolved prompt goes to llm.ask verbatim and the string is the output', async () => {
  const c = calls();
  const { run: r } = await run(writeGraph({ prompt: 'Summarise {{ trigger.subject }}', output: 'text' }), fakeEnv(['A summary'], c));
  assert.equal(r.outcomes['w'], 'ok');
  assert.deepEqual(c.ask.map((a) => a.prompt), ['Summarise Invoice due']);
});

test('write passes the model through to llm.ask, and only when set', async () => {
  const c = calls();
  await run(writeGraph({ prompt: 'x', output: 'text', model: 'anthropic/haiku' }), fakeEnv(['ok'], c));
  assert.deepEqual(c.ask[0]!.opts, { model: 'anthropic/haiku' });
  const c2 = calls();
  await run(writeGraph({ prompt: 'x', output: 'text' }), fakeEnv(['ok'], c2));
  assert.equal(c2.ask[0]!.opts?.model, undefined);
});

test('write json: bare JSON, fenced JSON and JSON inside prose all parse; the schema is told to the model', async () => {
  for (const answer of ['{"title":"T","n":2}', '```json\n{"title":"T","n":2}\n```', 'Sure! Here you go: {"title":"T","n":2} Hope that helps.']) {
    const c = calls();
    const g = writeGraph({ prompt: 'make one', output: 'json', schema: SCHEMA });
    const env = fakeEnv([answer], c);
    const { run: r } = await run(g, env);
    assert.equal(r.outcomes['w'], 'ok', answer);
    assert.equal(c.ask.length, 1, 'valid first answer means no retry');
    assert.match(c.ask[0]!.prompt, /^make one/);
    assert.match(c.ask[0]!.prompt, /JSON Schema/);
    assert.match(c.ask[0]!.prompt, /"required": \[\s*"title"\s*\]/, 'the schema itself is in the prompt');
  }
});

test('write json: the parsed value (not text) is the output that successors read', async () => {
  const c = calls();
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      n('t', 'trigger'),
      n('w', 'step', { type: 'write', config: { prompt: 'p', output: 'json', schema: SCHEMA } }),
      n('s', 'step', { type: 'set', config: { fields: { title: '{{ w.title }}', count: '{{ w.n }}' } } }),
    ],
    edges: [edge('t', 'w'), edge('w', 's')],
  };
  const { run: r, bodies } = await run(g, fakeEnv(['{"title":"T","n":2}'], c));
  assert.equal(r.outcomes['s'], 'ok');
  // Drive the set body directly with the parsed upstream to read its result.
  const out = await (bodies['s'] as (c: never) => Promise<unknown>)({
    event: EVENT, inputs: {}, key: () => 'k', config: {}, signal: new AbortController().signal,
    upstream: { w: { title: 'T', n: 2 } }, loop: null, runId: 'r',
  } as never);
  assert.deepEqual(out, { title: 'T', count: 2 });
});

test('write json: a wrong-typed answer retries ONCE, quoting the problem and the rejected answer, then succeeds', async () => {
  const c = calls();
  const g = writeGraph({ prompt: 'make one', output: 'json', schema: SCHEMA });
  const { run: r } = await run(g, fakeEnv(['{"title":5}', '{"title":"ok"}'], c));
  assert.equal(r.outcomes['w'], 'ok');
  assert.equal(c.ask.length, 2);
  assert.match(c.ask[1]!.prompt, /\$\.title: expected string, got number/);
  assert.match(c.ask[1]!.prompt, /\{"title":5\}/, 'the rejected answer is quoted');
  assert.match(c.ask[1]!.prompt, /^make one/);
});

test('write json: an answer with no JSON at all, or a missing required key, also gets exactly one retry then throws naming the problems', async () => {
  for (const [first, second, expected] of [
    ['I cannot do that', 'still prose', /contains no JSON/],
    ['{"n":1}', '{"n":"x"}', /expected integer, got string/],
    ['{"n":1}', '{"n":1}', /missing required property "title"/],
    ['[1,2]', '{"title":', /unterminated JSON value/],
  ] as const) {
    const c = calls();
    await runFails(writeGraph({ prompt: 'p', output: 'json', schema: SCHEMA }), fakeEnv([first, second, 'THIRD MUST NOT BE ASKED'], c), expected);
    assert.equal(c.ask.length, 2, `exactly one retry for ${first}`);
  }
});

test('write: a prompt that resolves to an object is refused, not stringified silently', async () => {
  const c = calls();
  await runFails(writeGraph({ prompt: '{{ trigger.names }}', output: 'text' }), fakeEnv(['x'], c), /resolved to an array, not text/);
  assert.equal(c.ask.length, 0);
});

test('write: settings problems are refused at load', () => {
  const problems = (config: Record<string, unknown>) => graphProblems('g', writeGraph(config), 'pi').join('\n');
  assert.match(problems({ output: 'text' }), /"prompt" is required/);
  assert.match(problems({ prompt: 'p' }), /"output" is required/);
  assert.match(problems({ prompt: 'p', output: 'xml' }), /must be one of text, json/);
  assert.match(problems({ prompt: 'p', output: 'json' }), /needs a "schema"/);
  assert.match(problems({ prompt: 'p', output: 'text', schema: SCHEMA }), /would check nothing/);
  assert.match(problems({ prompt: 'p', output: 'json', schema: { type: 'object', bogus: 1 } }), /unknown keyword "bogus"/);
  assert.match(problems({ prompt: 'p', output: 'json', schema: { type: 'object', required: ['x'] } }), /"x" is not declared/);
  assert.match(problems({ prompt: 'p', output: 'text', model: '  ' }), /empty "model"/);
  assert.match(problems({ prompt: '{{ ghost.x }}', output: 'text' }), /node "ghost", which does not exist/);
  assert.equal(problems({ prompt: 'p', output: 'json', schema: SCHEMA }), '');
});

test('write and decide derive llm:<backend>, and file:read when the prompt names a file', () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      n('t', 'trigger'),
      n('w', 'step', { type: 'write', config: { prompt: 'Rules: {{ file "rules.md" }}', output: 'text' } }),
      n('d', 'branch', { type: 'decide', outputs: ['a', 'b'], config: { prompt: 'q' } }),
    ],
    edges: [edge('t', 'w'), edge('w', 'd')],
  };
  // Each alone, so one type's action cannot mask the other's missing one.
  const only = (id: string): Graph => ({ ...g, nodes: g.nodes.filter((x) => x.id === 't' || x.id === id), edges: [edge('t', id)] });
  assert.deepEqual(derivedActions(only('d'), 'pi'), ['llm:pi']);
  assert.deepEqual(derivedActions(only('w'), 'pi'), ['llm:pi', 'file:read']);
  assert.deepEqual(derivedActions(g, 'pi'), ['llm:pi', 'file:read']);
  assert.deepEqual(derivedActions(g, 'claude'), ['llm:claude', 'file:read']);
});

// ---------------------------------------------------------------- decide

const decideGraph = (outputs: string[] | undefined, config: Record<string, unknown> = { prompt: 'Is {{ trigger.subject }} urgent?' }): Graph => ({
  id: 'g', label: 'g',
  nodes: [
    n('t', 'trigger'),
    n('d', 'branch', { type: 'decide', ...(outputs ? { outputs } : {}), config }),
    n('urgent', 'step', { type: 'set', config: { fields: { why: '{{ d.why }}', choice: '{{ d.choice }}' } } }),
    n('later', 'step', { type: 'set', config: { fields: { why: '{{ d.why }}' } } }),
  ],
  edges: [edge('t', 'd'), edge('d', 'urgent', 0), edge('d', 'later', 1)],
});

test('decide: the chosen index is the port, choices are the outputs, and {choice, why} is recorded', async () => {
  const c = calls();
  const env = fakeEnv([], c, (choices) => ({ choice: choices[1]!, why: 'no deadline' }));
  const { run: r } = await run(decideGraph(['urgent', 'later']), env);
  assert.equal(r.outcomes['later'], 'ok');
  assert.equal(r.outcomes['urgent'], 'blocked');
  assert.deepEqual(c.choose[0]!.choices, ['urgent', 'later']);
  assert.equal(c.choose[0]!.prompt, 'Is Invoice due urgent?');
});

test('decide: port 0 fires when the first choice wins, and the model option is passed', async () => {
  const c = calls();
  const env = fakeEnv([], c, (choices) => ({ choice: choices[0]!, why: 'due today' }));
  const { run: r } = await run(decideGraph(['urgent', 'later'], { prompt: 'q', model: 'x/y' }), env);
  assert.equal(r.outcomes['urgent'], 'ok');
  assert.equal(r.outcomes['later'], 'blocked');
  assert.deepEqual(c.choose[0]!.opts, { model: 'x/y' });
});

test('decide: a failing choose fails the node and no successor runs (never a guessed port)', async () => {
  const c = calls();
  const env = fakeEnv([], c, () => { throw new Error('llm.choose did not get a choice'); });
  await runFails(decideGraph(['urgent', 'later']), env, /did not get a choice/);
});

test('decide: a choice that is not one of the outputs is refused, not mapped to some port', async () => {
  const c = calls();
  const env = fakeEnv([], c, () => ({ choice: 'maybe', why: 'unsure' }));
  await runFails(decideGraph(['urgent', 'later']), env, /"maybe", which is not one of/);
});

test('decide: outputs are validated at load (count, uniqueness, empty)', () => {
  const problems = (outputs: string[] | undefined) => graphProblems('g', decideGraph(outputs), 'pi').join('\n');
  assert.match(problems(undefined), /at least two outputs/);
  assert.match(problems(['only']), /at least two outputs/);
  assert.match(problems(['a', 'A ']), /twice/);
  assert.match(problems(['a', '']), /empty output name/);
  assert.match(problems(['a', 'b']).replace(/^$/, 'ok'), /^ok$/);
  assert.match(graphProblems('g', decideGraph(['a', 'b'], {}), 'pi').join('\n'), /"prompt" is required/);
  assert.match(graphProblems('g', decideGraph(['a', 'b'], { prompt: 'q', model: '' }), 'pi').join('\n'), /empty "model"/);
});
