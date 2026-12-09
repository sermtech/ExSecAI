/**
 * Per-node retry, HOST side: the repeat-safety refusal at load, the plan line and
 * the plan hash. The engine's attempt loop is proved in
 * `scripts/automation/test/execute-retry.test.ts`.
 *
 * Spec: docs/plans/2026-09-29-n8n-parity-nodes.md section 1. The rule is
 * FAIL-CLOSED: a retry after a timeout that actually succeeded would do the thing
 * twice, so only actions known to be safe to repeat are allowed.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  loadAutomation,
  resolveAutomationSplitDir,
  resolveAutomationsDir,
} from '../scripts/supervisor/automation-module.js';
import { createNodeEnv } from '../scripts/supervisor/automation-node-env.js';
import { buildPlan, renderPlan } from '../scripts/supervisor/automation-plan.js';
import { planHash } from '../scripts/supervisor/automation-plan-hash.js';
import { repeatUnsafeAction } from '../scripts/supervisor/automation-retry.js';
import { PREVIEW_READ_COMMANDS } from '../scripts/supervisor/automation-preview.js';
import { GOOGLE_WRITE_COMMANDS } from '../scripts/automation/src/nodes/types/google.ts';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_ENV = createNodeEnv({ runDir: 'runs/test' }).nodeEnv;
const RETRY = { max: 2, waitMs: 0 };

// ---- the pure rule ---------------------------------------------------------------

test('repeatUnsafeAction: safe actions are allowed, everything else is refused with a reason', () => {
  const safe = [
    'llm:pi', 'file:read', 'notify', 'state',
    'http:api.example.org',          // the HTTP node (T2) does not exist yet; the rule is keyed on the prefix
    'google:gmail-search', 'google:calendar-list',
  ];
  for (const a of safe) assert.equal(repeatUnsafeAction(a), null, a);

  const unsafe = [
    'google:calendar-create', 'google:gmail-send', 'file:write', 'table:clients', 'publish',
    'http-write:api.example.org',
    'agent:pi',                       // an agent action is judged by its tier, never by name alone
    'google:not-a-real-command',      // fail closed: an unlisted command is not a read
    'made-up:thing',
  ];
  for (const a of unsafe) {
    const why = repeatUnsafeAction(a);
    assert.match(why ?? '', new RegExp(`${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is not safe to repeat`), a);
  }
});

test('repeatUnsafeAction: the google verdict IS the preview read set, not a copy', () => {
  for (const c of PREVIEW_READ_COMMANDS) assert.equal(repeatUnsafeAction(`google:${c}`), null, c);
  for (const c of GOOGLE_WRITE_COMMANDS) assert.notEqual(repeatUnsafeAction(`google:${c}`), null, c);
});

// ---- the load refusal ------------------------------------------------------------

function seed(t, nodes, { edges, bodies } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-retry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
  const dir = resolveAutomationSplitDir(root, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  const ids = nodes.filter((n) => n.kind !== 'attachment').map((n) => n.id);
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify({
    id: 'demo', label: 'Demo', uses: [],
    nodes: [{ id: 'wake', kind: 'trigger' }, ...nodes],
    edges: edges ?? [
      { from: 'wake', to: ids[0] },
      ...nodes.filter((n) => n.id.endsWith('.model')).map((n) => ({ from: n.id, to: n.id.replace('.model', ''), kind: 'model' })),
    ],
  }), 'utf8');
  if (bodies) fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  return { root, dir };
}

const caps = () => ({
  account: null,
  file: { read: async () => 'x', write: async () => { throw new Error('no'); }, list: async () => [] },
  agent: async () => ({ text: 't', costUsd: 0, turns: 1 }),
  llm: { ask: async () => 'w', choose: async (_p, choices) => ({ choice: choices[0], why: 'first' }) },
});
const load = (root) => loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'demo', makeCaps: () => caps() });

const agentNodes = (access) => [
  { id: 'ask.model', kind: 'attachment', config: { harness: 'pi', model: null } },
  { id: 'ask', kind: 'step', retry: RETRY, config: { agent: { access, prompt: 'Look at it' } } },
];

const REFUSED = [
  ['google write', [{ id: 'make-event', kind: 'step', type: 'google', retry: RETRY, config: { command: 'calendar-create', args: { summary: 'x' } } }],
    /node "make-event" cannot retry: google:calendar-create is not safe to repeat \(a retry after a timeout that actually succeeded would do it twice\)/],
  ['file:write', [{ id: 'save', kind: 'step', type: 'file', retry: RETRY, config: { op: 'write', path: '{{ run.folder }}/o.txt', content: 'x' } }],
    /node "save" cannot retry: file:write is not safe to repeat/],
  ['table', [{ id: 'remember', kind: 'step', type: 'table', retry: RETRY, config: { table: 'clients', op: 'append', row: { a: 'b' } } }],
    /node "remember" cannot retry: table:clients is not safe to repeat/],
  ['publish', [{ id: 'ship', kind: 'step', type: 'publish', retry: RETRY, config: { path: '{{ run.folder }}/index.html', name: 'page' } }],
    /node "ship" cannot retry: publish is not safe to repeat/],
  ['full-tier agent', agentNodes('full'),
    /node "ask" cannot retry: agent:pi at full access is not safe to repeat/],
];

for (const [label, nodes, message] of REFUSED) {
  test(`a retry on ${label} is refused at load, naming the node and the action`, async (t) => {
    const { root } = seed(t, nodes);
    await assert.rejects(load(root), message);
  });
}

test('a retry on a step whose body is code in bodies.ts is refused (its actions are unknown)', async (t) => {
  const { root } = seed(
    t,
    [{ id: 'mystery', kind: 'step', retry: RETRY }],
    { bodies: 'export default () => ({ mystery: async () => "x" });\n' },
  );
  await assert.rejects(load(root), /node "mystery" cannot retry: its code in bodies.ts performs actions the host cannot see/);
});

test('every refusal is reported, not just the first', async (t) => {
  const { root } = seed(t, [
    { id: 'a', kind: 'step', type: 'file', retry: RETRY, config: { op: 'write', path: '{{ run.folder }}/o.txt', content: 'x' } },
    { id: 'b', kind: 'step', type: 'table', retry: RETRY, config: { table: 'clients', op: 'append', row: { a: 'b' } } },
  ], { edges: [{ from: 'wake', to: 'a' }, { from: 'wake', to: 'b' }] });
  await assert.rejects(load(root), (err) => /node "a" cannot retry/.test(err.message) && /node "b" cannot retry/.test(err.message));
});

const ALLOWED = [
  ['write (llm)', [{ id: 'w', kind: 'step', type: 'write', retry: RETRY, config: { prompt: 'Say hi', output: 'text' } }]],
  ['decide (llm branch)', [{ id: 'd', kind: 'branch', type: 'decide', outputs: ['yes', 'no'], retry: RETRY, config: { prompt: 'ok?' } }]],
  ['google read', [{ id: 'g', kind: 'step', type: 'google', retry: RETRY, config: { command: 'gmail-search', args: { query: 'x' } } }]],
  ['file read', [{ id: 'f', kind: 'step', type: 'file', retry: RETRY, config: { op: 'read', path: 'notes.txt' } }]],
  ['notify', [{ id: 'n', kind: 'step', type: 'notify', retry: RETRY, config: { text: 'hi' } }]],
  ['pure logic (set)', [{ id: 's', kind: 'step', type: 'set', retry: RETRY, config: { fields: { a: '1' } } }]],
  ['read-only agent', agentNodes('read-only')],
];

for (const [label, nodes] of ALLOWED) {
  test(`a retry on ${label} loads`, async (t) => {
    const { root } = seed(t, nodes);
    const loaded = await load(root);
    assert.ok(loaded.workflow.graph.nodes.some((n) => n.retry !== undefined), 'the parsed graph carries the retry');
  });
}

test('a node WITHOUT retry is not judged: a google write loads as before', async (t) => {
  const { root } = seed(t, [{ id: 'make-event', kind: 'step', type: 'google', config: { command: 'calendar-create', args: { summary: 'x' } } }]);
  await load(root);
});

test('the refusal is at LOAD, so the plan command and the dashboard load check both hit it', async (t) => {
  // `plan-automation.js`, `check-automation-bodies.js` and the dashboard all go through
  // `loadAutomation`; refusing there is what makes them agree. Prove the plan path.
  const { root } = seed(t, REFUSED[0][1]);
  const planning = () => loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'demo', makeCaps: () => caps() });
  await assert.rejects(planning(), /cannot retry/);
});

// ---- the plan --------------------------------------------------------------------

test('the plan shows retry per node, and the wait in seconds', async (t) => {
  const { root } = seed(t, [
    { id: 'w', kind: 'step', type: 'write', label: 'Write it', retry: { max: 3, waitMs: 5000 }, config: { prompt: 'Say hi', output: 'text' } },
  ]);
  const loaded = await load(root);
  const plan = buildPlan({ definition: loaded.definition, workflow: loaded.workflow, file: loaded.file });
  assert.deepEqual(plan.steps.find((s) => s.id === 'w').retry, { max: 3, waitMs: 5000 });
  assert.match(renderPlan(plan), /retries up to 3 times, 5s apart/);
});

test('a node with no retry has none in the plan', async (t) => {
  const { root } = seed(t, [{ id: 'w', kind: 'step', type: 'write', config: { prompt: 'Say hi', output: 'text' } }]);
  const loaded = await load(root);
  const plan = buildPlan({ definition: loaded.definition, workflow: loaded.workflow, file: loaded.file });
  assert.equal(plan.steps.find((s) => s.id === 'w').retry, null);
  assert.doesNotMatch(renderPlan(plan), /retries up to/);
});

test('one extra try reads as "1 time", and 0 wait as "no wait"', async (t) => {
  const { root } = seed(t, [{ id: 'w', kind: 'step', type: 'write', retry: { max: 1, waitMs: 0 }, config: { prompt: 'Say hi', output: 'text' } }]);
  const loaded = await load(root);
  const text = renderPlan(buildPlan({ definition: loaded.definition, workflow: loaded.workflow, file: loaded.file }));
  assert.match(text, /retries up to 1 time, no wait/);
});

// ---- the plan hash ---------------------------------------------------------------

test('changing retry changes the plan hash, so an approved plan must be re-approved', (t) => {
  const write = (retry) => ({ id: 'w', kind: 'step', type: 'write', ...(retry ? { retry } : {}), config: { prompt: 'Say hi', output: 'text' } });
  const hashWith = (retry) => {
    const { root } = seed(t, [write(retry)]);
    return planHash({ dataRoot: root, name: 'demo' });
  };
  const none = hashWith(undefined);
  const two = hashWith({ max: 2, waitMs: 0 });
  const three = hashWith({ max: 3, waitMs: 0 });
  const slower = hashWith({ max: 2, waitMs: 1000 });
  assert.equal(new Set([none, two, three, slower]).size, 4);
});
