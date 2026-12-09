/**
 * The shared code library (`graph/library.ts`) and the `code` node that drops one
 * of its functions onto a canvas. Fake google throughout; no model, no real CLI.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Body } from '../src/graph/contracts.ts';
import type { AutomationCapabilities } from '../src/graph/define.ts';
import { eventWindow, LIBRARY, sentMailSamples } from '../src/graph/library.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { execute, type Bodies } from '../src/run/execute.ts';
import { buildTypedBody, derivedActions, graphProblems, listNodeTypes, type NodeEnv } from '../src/nodes/registry.ts';
import { buildNodeCatalog } from '../src/nodes/catalog.ts';

type Call = { cmd: string; args: readonly string[] };

function fakeGoogle(calls: Call[], bodies: Record<string, string>) {
  return (async (cmd: string, args: readonly string[]) => {
    calls.push({ cmd, args });
    if (cmd === 'gmail-search') {
      return { status: 'ok', data: { messages: Object.keys(bodies).map((id) => ({ id })) } };
    }
    if (cmd === 'gmail-read') {
      const id = args[args.indexOf('--message-id') + 1] as string;
      return { status: 'ok', data: { id, body: bodies[id] ?? '' } };
    }
    throw new Error(`unexpected google command ${cmd}`);
  }) as unknown as AutomationCapabilities['google'];
}

const env = (google: AutomationCapabilities['google']): NodeEnv => ({
  caps: { account: 'me@example.org', google } as unknown as AutomationCapabilities,
  automationDir: 'AUTOMATIONS/demo',
  runDir: 'runs/r1',
  timeZone: 'America/New_York',
  now: () => new Date('2026-06-15T16:00:00Z'),
  llmBackend: 'pi',
  onRunSuccess: () => undefined,
  updateState: async () => ({}),
  resolveDataPath: (rel) => `/data/${rel}`,
});

const n = (id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, label: id, ...extra });
const edge = (from: string, to: string) => ({ from, to, kind: 'main' as const, port: 0, inputPort: 0 });
const codeGraph = (config: Record<string, unknown>): Graph => ({
  id: 'g', label: 'g',
  nodes: [n('wake', 'trigger'), n('fn', 'step', { type: 'code', config })],
  edges: [edge('wake', 'fn')],
});
const problems = (config: Record<string, unknown>) => graphProblems('g', codeGraph(config), 'pi').join('\n');

async function runCode(config: Record<string, unknown>, google: AutomationCapabilities['google'], payload: unknown = {}) {
  const graph = codeGraph(config);
  assert.deepEqual(graphProblems('g', graph, 'pi'), [], 'the fixture must itself be valid');
  const bodies: Bodies = {};
  for (const node of graph.nodes) if (node.type !== undefined) bodies[node.id] = buildTypedBody(node, graph, env(google)) as Body;
  return execute({ id: 'g', label: 'g', decls: [], graph }, bodies, { id: 'e-1', at: '2026-06-15T12:00:00.000Z', payload }, 'r-1');
}

const VOICE = { fn: 'sent-mail-samples', config: { to: '{{ trigger.from | email }}', max: 2, chars: 10 } };

test('the library holds sent-mail-samples and event-window, each with a well-formed declaration', () => {
  assert.deepEqual(LIBRARY.map((f) => f.name), ['sent-mail-samples', 'event-window']);
  for (const f of LIBRARY) {
    assert.ok(f.label && f.description, f.name);
    for (const key of Object.keys(f.starter)) assert.ok(Object.hasOwn(f.settings, key), `${f.name} starter key ${key}`);
    for (const [key, spec] of Object.entries(f.settings)) {
      if (spec.required) assert.ok(Object.hasOwn(f.starter, key), `${f.name} starter lacks required ${key}`);
    }
  }
});

test('sentMailSamples searches sent mail to the address, reads each message, trims and drops empty bodies', async () => {
  const calls: Call[] = [];
  const out = await sentMailSamples(fakeGoogle(calls, { a: 'Hello there, friend', b: '', c: 'x' }), {
    account: 'me@example.org', to: 'linda@x.org', max: 3, chars: 5,
  });
  assert.deepEqual(out, ['Hello\n[...truncated]', 'x']);
  assert.deepEqual(calls[0], { cmd: 'gmail-search', args: ['--account', 'me@example.org', '--query', 'from:me to:linda@x.org', '--max-results', '3'] });
  assert.deepEqual(calls.filter((c) => c.cmd === 'gmail-read').length, 3);
});

test('eventWindow adds minutes on the wall clock, across a DST jump, whatever zone the host is in', () => {
  assert.deepEqual(eventWindow({ start: '2026-03-08T01:30', minutes: 60, timezone: 'America/New_York' }),
    { start: '2026-03-08T01:30:00', end: '2026-03-08T02:30:00', timezone: 'America/New_York' });
  assert.equal(eventWindow({ start: '2026-12-31T23:30:00', minutes: 45, timezone: 'UTC' }).end, '2027-01-01T00:15:00');
  assert.throws(() => eventWindow({ start: 'tomorrow', minutes: 60, timezone: 'UTC' }), /could not read the event start "tomorrow"/);
  assert.throws(() => eventWindow({ start: '2026-01-01T09:00', minutes: 0, timezone: 'UTC' }), /positive number of minutes/);
});

test('code is a registered step type in the logic group', () => {
  const t = listNodeTypes().find((x) => x.type === 'code');
  assert.ok(t);
  assert.deepEqual(t.kinds, ['step']);
  assert.equal(t.group, 'logic');
  assert.deepEqual(Object.keys(t.settings), ['fn', 'config']);
  assert.deepEqual(t.settings['fn']?.choices, LIBRARY.map((f) => f.name));
  const start = t.starter();
  assert.equal(start.config['fn'], LIBRARY[0]?.name);
});

test('the starter of every library function is a valid node apart from its blank template values', () => {
  for (const f of LIBRARY) {
    const config = { fn: f.name, config: { ...f.starter } };
    const text = problems(config);
    // A blank template is the one thing the canvas is allowed to ask for.
    assert.doesNotMatch(text.replace(/setting "[a-z]+" must be non-empty text[^\n]*/g, ''), /setting|unknown|malformed/, `${f.name}: ${text}`);
  }
});

test('actions are the function\'s uses, and an unknown function derives none', () => {
  assert.deepEqual(derivedActions(codeGraph(VOICE), 'pi'), ['google:gmail-search', 'google:gmail-read']);
  assert.deepEqual(derivedActions(codeGraph({ fn: 'event-window', config: { start: 'x', defaultMinutes: 60, timezone: 'UTC' } }), 'pi'), []);
  assert.deepEqual(derivedActions(codeGraph({ fn: 'nope', config: { a: 1 } }), 'pi'), []);
});

test('load time: an unknown function is refused by name', () => {
  assert.match(problems({ fn: 'nope', config: { a: 1 } }), /setting "fn" must be one of sent-mail-samples, event-window/);
});

test('load time: the function\'s own required settings are checked, and its unknown keys refused', () => {
  assert.match(problems({ fn: 'sent-mail-samples', config: { to: 'a', max: 2 } }), /function "sent-mail-samples" needs setting "chars"/);
  assert.match(problems({ fn: 'sent-mail-samples', config: { ...VOICE.config, extra: 1 } }), /function "sent-mail-samples" has no setting "extra"/);
  assert.match(problems({ fn: 'sent-mail-samples' }), /function "sent-mail-samples" needs setting "to"/);
});

test('load time: references inside the function settings are checked like any other', () => {
  assert.match(problems({ fn: 'sent-mail-samples', config: { ...VOICE.config, to: '{{ ghost.x }}' } }), /node "ghost", which does not exist/);
});

test('running it resolves the templates and returns the function\'s value', async () => {
  const calls: Call[] = [];
  const r = await runCode(VOICE, fakeGoogle(calls, { a: 'first message here', b: 'second' }), { from: 'Linda <linda@x.org>' });
  assert.deepEqual(r.outputs['fn'], ['first mess\n[...truncated]', 'second']);
  assert.equal(calls[0]?.args[3], 'from:me to:linda@x.org');
});

test('event-window through the node uses the default duration when minutes is empty', async () => {
  const cfg = { fn: 'event-window', config: { start: '{{ trigger.at }}', minutes: '', defaultMinutes: 90, timezone: 'America/New_York' } };
  const r = await runCode(cfg, fakeGoogle([], {}), { at: '2026-10-01T09:00' });
  assert.deepEqual(r.outputs['fn'], { start: '2026-10-01T09:00:00', end: '2026-10-01T10:30:00', timezone: 'America/New_York' });
});

test('a bad value fails the run naming the function and the setting', async () => {
  const cfg = { fn: 'event-window', config: { start: '{{ trigger.at }}', defaultMinutes: 60, timezone: 'UTC' } };
  await assert.rejects(runCode(cfg, fakeGoogle([], {}), { at: 'soon' }), /could not read the event start "soon"/);
});

test('the catalog exposes the library with name, label, description, group, uses, settings and starter', () => {
  const cat = buildNodeCatalog();
  assert.deepEqual(cat.library.map((f) => f.name), LIBRARY.map((f) => f.name));
  const voice = cat.library[0];
  assert.ok(voice);
  assert.deepEqual(voice.uses, ['google:gmail-search', 'google:gmail-read']);
  assert.equal(voice.settings['max']?.kind, 'number');
  assert.deepEqual(voice.starter, { to: '', max: 4, chars: 2000 });
  assert.equal(cat.types.some((t) => t.type === 'code'), true);
});
