/**
 * `POST /api/automations/:name/resolve` and `POST /:name/references`
 * (slices D and B of docs/plans/2026-09-29-automation-canvas-n8n-pass.md).
 *
 * WHAT IS AT STAKE: an "resolves to" line that disagrees with the run (because a
 * client copy of the resolver drifted, or the scope leaked a non-ancestor), a
 * secret file read into a preview, and a read route that writes. Every fixture is
 * a different shape; temp data roots only, never the live one.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';

import automationsRouter from '../scripts/dashboard/server/routes/orchestration/automations.js';
import {
  resolveAutomationPreviewsDir,
  resolveAutomationRunsDir,
  resolveAutomationSplitDir,
  resolveAutomationsDir,
} from '../scripts/core/automation-paths.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const servers = [];
after(() => { for (const s of servers) s.close(); });

const edge = (from, to, port = 0) => ({ from, to, kind: 'main', port, inputPort: 0 });
const setNode = (id, fields) => ({ id, kind: 'step', type: 'set', config: { fields } });

/**
 * wake -> fetch -> triage -> gate -> target        (target is the node being edited)
 * wake -> sibling                                   (NOT upstream of target)
 * fetch -> each(loop) -> inner -> each              (loop body)
 */
const GRAPH = {
  id: 'demo',
  label: 'Demo',
  uses: [],
  nodes: [
    { id: 'wake', kind: 'trigger' },
    setNode('fetch', { n: '1' }),
    setNode('triage', { summary: 's' }),
    setNode('gate', { g: '1' }),
    setNode('target', { text: 'x' }),
    setNode('sibling', { s: '1' }),
    { id: 'each', kind: 'loop', type: 'for-each', outputs: ['done', 'each'], config: { list: '{{ fetch.mails }}' } },
    setNode('inner', { v: '{{ item.subject }}' }),
  ],
  edges: [
    edge('wake', 'fetch'), edge('fetch', 'triage'), edge('triage', 'gate'), edge('gate', 'target'),
    edge('wake', 'sibling'), edge('fetch', 'each'), edge('each', 'inner', 1), edge('inner', 'each'),
  ],
};

const LONG = 'y'.repeat(4000);
const OUT = {
  wake: { outcome: 'ok', at: '2026-09-25T10:00:01.000Z', output: { from: 'boss@example.com', subject: 'Budget', tags: ['a', 'b'] } },
  fetch: {
    outcome: 'ok', at: '2026-09-25T10:00:02.000Z',
    output: {
      mails: [{ subject: 'First', from: 'A@X.com' }, { subject: 'Second', from: 'b@x.com' }],
      body: `${LONG}\n[truncated 500 chars]`,
      many: [...Array.from({ length: 100 }, (_, i) => ({ i, pad: 'p'.repeat(40) })), { $truncated: 12 }],
      short: 'hello',
    },
  },
  triage: { outcome: 'ok', at: '2026-09-25T10:00:03.000Z', output: { summary: 'three urgent', count: 3 } },
  gate: { outcome: 'blocked', at: '2026-09-25T10:00:04.000Z' },
  sibling: { outcome: 'ok', at: '2026-09-25T10:00:03.500Z', output: { s: 'sib' } },
};

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-resolve-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
  return root;
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function seedAutomation(root, name, graph = GRAPH) {
  write(path.join(resolveAutomationSplitDir(root, name), 'graph.json'), JSON.stringify({ ...graph, id: name }));
}

function seedRun(dir, runId, { outputs = OUT, startedAt = '2026-09-25T10:00:00.000Z', runJson } = {}) {
  write(path.join(dir, 'run-record.json'), JSON.stringify({
    runId, automationId: 'demo', status: 'complete', startedAt, updatedAt: startedAt, nodes: {}, events: [],
  }));
  if (outputs) write(path.join(dir, 'node-outputs.json'), JSON.stringify({ runId, nodes: outputs }));
  if (runJson) write(path.join(dir, 'run.json'), JSON.stringify(runJson));
}

/** A data root holding the `demo` automation, an armed task with an account, and one run of each kind. */
function fixture(t) {
  const root = tempRoot(t);
  seedAutomation(root, 'demo');
  write(path.join(root, 'TASKS', 'Personal', 'demo-task.md'),
    '# demo-task\n\nType: automation\nAutomation: demo\nAutomation Account: me@example.com\n');
  const runs = resolveAutomationRunsDir(root, 'demo');
  // Older ok run in slot s1 (what `previous` reads), and a newer FAILED one that the tests resolve against.
  seedRun(path.join(runs, '20260924-090000_live-0'), 'live-0', {
    startedAt: '2026-09-24T09:00:00.000Z',
    outputs: { fetch: { outcome: 'ok', at: 'x', output: { n: 7, deep: { list: ['p', 'q'] } } } },
    runJson: { task: 'Personal/demo-task.md', slot: 's1', status: 'ok', startedAt: '2026-09-24T09:00:00.000Z' },
  });
  seedRun(path.join(runs, '20260925-100000_live-1'), 'live-1', {
    runJson: { task: 'Personal/demo-task.md', slot: 's1', status: 'failed', startedAt: '2026-09-25T10:00:00.000Z' },
  });
  seedRun(path.join(resolveAutomationPreviewsDir(root, 'demo'), 'preview-1'), 'preview-1');
  seedRun(path.join(runs, '20260925-110000_old-1'), 'old-1', { outputs: null }); // predates node-outputs.json
  // Another automation's run: must never resolve under `demo`.
  seedAutomation(root, 'other');
  seedRun(path.join(resolveAutomationRunsDir(root, 'other'), '20260925-120000_other-1'), 'other-1');
  // Files a template may read.
  write(path.join(resolveAutomationSplitDir(root, 'demo'), 'rules', 'voice.md'), 'be brief');
  write(path.join(root, 'MEMORY', 'voice.md'), 'shared voice');
  write(path.join(root, '.env'), 'API_KEY=hunter2-do-not-leak');
  write(path.join(root, 'ssl', 'key.pem'), 'PRIVATE KEY MATERIAL');

  const app = express();
  app.use(express.json());
  app.use('/api/automations', automationsRouter(root, CODE_ROOT));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/automations`;
  const post = async (p, body) => {
    const res = await fetch(`${base}${p}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const resolve = (text, extra = {}) => post('/demo/resolve', { runId: 'live-1', nodeId: 'target', text, ...extra });
  return { root, post, resolve };
}

/** Every file under `root` with its size and mtime, so a read route can be shown to have written nothing. */
function tree(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else { const s = fs.statSync(full); out.push(`${path.relative(root, full)}|${s.size}|${s.mtimeMs}`); }
    }
  };
  walk(root);
  return out.sort();
}

// ---------------------------------------------------------------------------
// resolve: answers
// ---------------------------------------------------------------------------

test('resolve: a nested path and an array index come from the run\'s recorded output', async (t) => {
  const { resolve } = fixture(t);
  const r = await resolve('{{ fetch.mails[1].subject }}');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    ok: true, value: 'Second', rendered: 'Second', approximate: false,
    refs: [{ expr: 'fetch.mails[1].subject', from: 'fetch', root: 'node' }],
    source: 'live', runId: 'live-1',
  });
});

test('resolve: mixed text renders with filters; an exact reference keeps its type', async (t) => {
  const { resolve } = fixture(t);
  const text = await resolve('Hi {{ triage.summary | upper }}, {{ triage.count }} unread from {{ wake.from | email }}');
  assert.equal(text.body.ok, true);
  assert.equal(text.body.value, 'Hi THREE URGENT, 3 unread from boss@example.com');
  assert.deepEqual(text.body.refs.map((x) => x.from), ['triage', 'triage', 'wake']);

  const list = await resolve('{{ fetch.mails }}');
  assert.deepEqual(list.body.value, OUT.fetch.output.mails);
  assert.match(list.body.rendered, /"subject": "First"/);
  const trig = await resolve('{{ trigger.tags[0] }}');
  assert.equal(trig.body.value, 'a');
  assert.deepEqual(trig.body.refs, [{ expr: 'trigger.tags[0]', from: 'wake', root: 'trigger' }]);
});

test('resolve: account is the run\'s task account, and now is the RUN\'S start, not the wall clock', async (t) => {
  const { resolve } = fixture(t);
  assert.equal((await resolve('{{ account }}')).body.value, 'me@example.com');
  const day = await resolve('{{ now | date "yyyy-MM-dd" }}');
  assert.match(day.body.value, /^2026-09-2[45]$/);
  // A preview has no task, so no account: the resolver's own refusal, as a normal answer.
  const preview = await resolve('{{ account }}', { runId: 'preview-1' });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.ok, false);
  assert.equal(preview.body.error.kind, 'template');
  assert.equal(preview.body.source, 'preview');
});

test('resolve: a wrong key is a template error in the resolver\'s own words, with the keys that exist', async (t) => {
  const { resolve } = fixture(t);
  const r = await resolve('{{ triage.summry }}');
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error.kind, 'template');
  assert.match(r.body.error.message, /summry/);
  assert.match(r.body.error.message, /summary/);
  assert.equal(r.body.refs[0].expr, 'triage.summry');
});

test('resolve: syntax error, missing node and non-ancestor are template errors; a blocked ancestor is no-data', async (t) => {
  const { resolve } = fixture(t);
  const syntax = await resolve('{{ fetch..n }}');
  assert.equal(syntax.status, 200);
  assert.deepEqual([syntax.body.ok, syntax.body.error.kind, syntax.body.refs], [false, 'template', []]);

  const ghost = await resolve('{{ ghost.x }}');
  assert.equal(ghost.body.error.kind, 'template');
  assert.equal(ghost.body.error.node, 'ghost');
  assert.match(ghost.body.error.message, /does not exist/);

  // sibling ran and has an output in this run, but it is not upstream of target.
  const sib = await resolve('{{ sibling.s }}');
  assert.equal(sib.body.error.kind, 'template');
  assert.match(sib.body.error.message, /not upstream/);

  const gate = await resolve('{{ gate.g }}');
  assert.deepEqual([gate.body.ok, gate.body.error.kind, gate.body.error.node, gate.body.error.status], [false, 'no-data', 'gate', 'blocked']);
  assert.match(gate.body.error.message, /"gate" was blocked in this run/);

  // A node that exists and is upstream but was never recorded in the run.
  const unrecorded = await post_draft_with_extra_ancestor(t);
  assert.equal(unrecorded.body.error.kind, 'no-data');
  assert.match(unrecorded.body.error.message, /no recorded output/);
});

async function post_draft_with_extra_ancestor(t) {
  const { post } = fixture(t);
  const draft = {
    nodes: [...GRAPH.nodes, setNode('fresh', { z: '1' })],
    edges: [...GRAPH.edges.filter((e) => e.to !== 'target'), edge('gate', 'fresh'), edge('fresh', 'target')],
  };
  return post('/demo/resolve', { runId: 'live-1', nodeId: 'target', text: '{{ fresh.z }}', graph: draft });
}

test('resolve: item is unavailable (only exists while a loop runs)', async (t) => {
  const { post } = fixture(t);
  const r = await post('/demo/resolve', { runId: 'live-1', nodeId: 'inner', text: '{{ item.subject }}' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.ok, r.body.error.kind], [false, 'unavailable']);
  assert.deepEqual(r.body.refs, [{ expr: 'item.subject', from: 'each', root: 'item' }]);
});

test('resolve: previous reads the newest OK run of the slot; a preview has none', async (t) => {
  const { resolve } = fixture(t);
  const ok = await resolve('{{ previous.fetch.n }} / {{ previous.fetch.deep.list[1] }}');
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.value, '7 / q');
  const preview = await resolve('{{ previous.fetch.n }}', { runId: 'preview-1' });
  assert.deepEqual([preview.body.ok, preview.body.error.kind], [false, 'unavailable']);
  assert.match(preview.body.error.message, /preview has no previous run/);
});

test('resolve: files -- automation-relative and data-root reads work; secrets, escapes and missing files do not', async (t) => {
  const { resolve, root } = fixture(t);
  assert.equal((await resolve('{{ file "rules/voice.md" }}')).body.value, 'be brief');
  assert.equal((await resolve('{{ file "/MEMORY/voice.md" }}')).body.value, 'shared voice');

  for (const secret of ['/.env', '/ssl/key.pem', '/MEMORY/.git/config']) {
    const r = await resolve(`{{ file "${secret}" }}`);
    assert.equal(r.status, 200, secret);
    assert.deepEqual([r.body.ok, r.body.error.kind], [false, 'template'], secret);
    assert.match(r.body.error.message, /secret/, secret);
    assert.ok(!JSON.stringify(r.body).includes('hunter2'), 'the secret file content must not be in the response');
    assert.ok(!JSON.stringify(r.body).includes('PRIVATE KEY'), 'the key material must not be in the response');
  }
  for (const escape of ['../graph.json', '/../x', '//host/share/x', 'C:/x']) {
    const r = await resolve(`{{ file "${escape}" }}`);
    assert.equal(r.body.ok, false, escape);
    assert.equal(r.body.error.kind, 'template', escape);
  }
  const missing = await resolve('{{ file "rules/nope.md" }}');
  assert.deepEqual([missing.body.ok, missing.body.error.kind], [false, 'no-data']);
  assert.match(missing.body.error.message, /no such file/);
  assert.ok(!missing.body.error.message.includes(root), 'no absolute path in the message');
});

test('resolve: a value cut by the snapshot is flagged approximate; an untouched sibling is not', async (t) => {
  const { resolve } = fixture(t);
  assert.equal((await resolve('{{ fetch.body }}')).body.approximate, true);
  assert.equal((await resolve('{{ fetch.many }}')).body.approximate, true);
  assert.equal((await resolve('{{ fetch.many[3].i }}')).body.approximate, false);
  assert.equal((await resolve('{{ fetch.short }}')).body.approximate, false);
  assert.equal((await resolve('{{ previous.fetch.n }}')).body.approximate, false);
});

test('resolve: a long rendering is cut and says so, and the value still travels', async (t) => {
  const { resolve } = fixture(t);
  const r = await resolve('{{ fetch.many }}');
  assert.equal(r.body.ok, true);
  assert.equal(r.body.rendered.length, 4000);
  assert.match(r.body.cut, /showing 4000 of \d+ characters/);
  assert.equal(r.body.value.length, 101);
});

test('resolve: text that names no reference resolves to itself', async (t) => {
  const { resolve } = fixture(t);
  const r = await resolve('plain words');
  assert.deepEqual([r.body.ok, r.body.value, r.body.refs], [true, 'plain words', []]);
});

// ---------------------------------------------------------------------------
// resolve: draft graph
// ---------------------------------------------------------------------------

test('resolve: an unsaved draft graph changes what is upstream', async (t) => {
  const { post } = fixture(t);
  const saved = await post('/demo/resolve', { runId: 'live-1', nodeId: 'target', text: '{{ sibling.s }}' });
  assert.equal(saved.body.error.kind, 'template');
  const draft = { nodes: GRAPH.nodes, edges: [...GRAPH.edges, edge('sibling', 'target')] };
  const drafted = await post('/demo/resolve', { runId: 'live-1', nodeId: 'target', text: '{{ sibling.s }}', graph: draft });
  assert.deepEqual([drafted.body.ok, drafted.body.value], [true, 'sib']);
});

// ---------------------------------------------------------------------------
// resolve: refusals
// ---------------------------------------------------------------------------

test('resolve: bad requests are 4xx and never a 200 guess', async (t) => {
  const { post } = fixture(t);
  const good = { runId: 'live-1', nodeId: 'target', text: '{{ fetch.short }}' };
  const cases = [
    ['not an object', '[1]', 400],
    ['no runId', { ...good, runId: undefined }, 400],
    ['a path-like runId', { ...good, runId: '../x' }, 400],
    ['no nodeId', { ...good, nodeId: '' }, 400],
    ['text not a string', { ...good, text: 5 }, 400],
    ['text over the limit', { ...good, text: 'a'.repeat(20001) }, 400],
    ['draft graph malformed', { ...good, graph: { nodes: 'x' } }, 400],
    ['draft graph invalid', { ...good, graph: { nodes: [{ id: 'a', kind: 'nonsense' }], edges: [] } }, 422],
    ['unknown node', { ...good, nodeId: 'nowhere' }, 404],
    ['unknown run', { ...good, runId: 'missing-run' }, 404],
    ['another automation\'s run', { ...good, runId: 'other-1' }, 404],
    ['a run with no node-outputs.json', { ...good, runId: 'old-1' }, 422],
  ];
  for (const [label, body, status] of cases) {
    const r = await post('/demo/resolve', body);
    assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`);
    assert.equal(typeof r.body.error, 'string', label);
  }
  assert.equal((await post('/ghost/resolve', good)).status, 404); // no such automation
});

test('resolve and references never write: the data root is byte-identical after a run of calls', async (t) => {
  const { root, resolve, post } = fixture(t);
  const before = tree(root);
  await resolve('{{ fetch.mails[0].subject }} {{ file "/MEMORY/voice.md" }} {{ previous.fetch.n }}');
  await resolve('{{ file "/.env" }}');
  await resolve('{{ nope }}');
  await post('/demo/references', {});
  await post('/demo/references', { graph: { nodes: GRAPH.nodes, edges: GRAPH.edges } });
  assert.deepEqual(tree(root), before);
});

// ---------------------------------------------------------------------------
// references
// ---------------------------------------------------------------------------

test('references: the saved graph, located by setting, with the loader\'s upstream rule', async (t) => {
  const { post } = fixture(t);
  const r = await post('/demo/references', {});
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.problems, []);
  assert.equal(r.body.partial, false);
  assert.deepEqual(r.body.references, [
    { to: 'each', setting: 'list', expr: 'fetch.mails', root: 'node', from: 'fetch', upstream: true, problem: null },
    { to: 'inner', setting: 'fields.v', expr: 'item.subject', root: 'item', from: 'each', upstream: true, problem: null },
  ]);
});

test('references: a draft graph is judged instead of the saved one, and problems are marked', async (t) => {
  const { post } = fixture(t);
  const draft = {
    nodes: [
      ...GRAPH.nodes.filter((n) => n.id !== 'target'),
      setNode('target', { a: '{{ fetch.short }}', b: '{{ sibling.s }}', c: '{{ ghost.z }}', d: '{{ previous.fetch.n }}', e: '{{ trigger.subject }}', f: '{{ file "rules/voice.md" }} {{ now }}' }),
    ],
    edges: GRAPH.edges,
  };
  const r = await post('/demo/references', { graph: draft });
  assert.equal(r.status, 200);
  const mine = r.body.references.filter((x) => x.to === 'target').map((x) => [x.setting, x.expr, x.from, x.upstream]);
  assert.deepEqual(mine, [
    ['fields.a', 'fetch.short', 'fetch', true],
    ['fields.b', 'sibling.s', 'sibling', false],
    ['fields.c', 'ghost.z', 'ghost', false],
    ['fields.d', 'previous.fetch.n', 'fetch', true],
    ['fields.e', 'trigger.subject', 'wake', true],
  ]); // file and now are not lines
  assert.match(r.body.references.find((x) => x.expr === 'sibling.s').problem, /not upstream of "target"/);
  assert.match(r.body.references.find((x) => x.expr === 'ghost.z').problem, /does not exist/);
});

test('references: an agent prompt is located as agent.prompt', async (t) => {
  const { post } = fixture(t);
  const draft = {
    nodes: [...GRAPH.nodes, { id: 'ask', kind: 'step', config: { agent: { access: 'read-only', prompt: 'Summarise {{ triage.summary }}' } } }],
    edges: [...GRAPH.edges, edge('target', 'ask')],
  };
  const r = await post('/demo/references', { graph: draft });
  assert.deepEqual(r.body.references.filter((x) => x.to === 'ask'), [
    { to: 'ask', setting: 'agent.prompt', expr: 'triage.summary', root: 'node', from: 'triage', upstream: true, problem: null },
  ]);
});

test('references: a syntax error is 422 with problems, and the references that parsed are still listed', async (t) => {
  const { post } = fixture(t);
  const draft = {
    nodes: [...GRAPH.nodes.filter((n) => n.id !== 'target'), setNode('target', { bad: '{{ fetch..x }}', good: '{{ fetch.short }}' })],
    edges: GRAPH.edges,
  };
  const r = await post('/demo/references', { graph: draft });
  assert.equal(r.status, 422);
  assert.equal(r.body.partial, true);
  assert.equal(r.body.problems.length, 1);
  assert.match(r.body.problems[0], /node "target" setting "fields\.bad"/);
  assert.ok(r.body.references.some((x) => x.to === 'target' && x.setting === 'fields.good'));
});

test('references: malformed bodies are 400, an unknown automation 404', async (t) => {
  const { post } = fixture(t);
  assert.equal((await post('/demo/references', '[]')).status, 400);
  assert.equal((await post('/demo/references', { graph: { nodes: [] } })).status, 400);
  assert.equal((await post('/ghost/references', {})).status, 404);
});
