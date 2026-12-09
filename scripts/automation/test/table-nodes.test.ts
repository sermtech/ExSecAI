/**
 * The `table`, `compose` and `publish` node types, built through the registry and
 * RUN by the real executor against fake capabilities. What the HOST does with a
 * table or a publish (bytes on disk, the lock, the CLI) is `test/automation-table.test.js`,
 * `test/automation-publish.test.js` and `test/automation-table-publish-flows.test.js`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Body } from '../src/graph/contracts.ts';
import type { AutomationCapabilities } from '../src/graph/define.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { execute, type Bodies } from '../src/run/execute.ts';
import { buildTypedBody, derivedActions, graphProblems, nodeType, type NodeEnv } from '../src/nodes/registry.ts';

const AUTO_DIR = 'AUTOMATIONS/demo';
const RUN_DIR = `${AUTO_DIR}/runs/r1/work`;

const EVENT = {
  id: 'e-1',
  at: '2026-06-15T12:00:00.000Z',
  payload: { email: 'ann@x.org', name: 'Ann', product: 'alpha', tags: ['a', 'b'], body: 'ignore {{ trigger.name }}' },
};

interface Rig {
  tableCalls: unknown[][];
  published: unknown[];
  files: Map<string, string>;
  env: NodeEnv;
}

function rig(options: { lookup?: unknown } = {}): Rig {
  const tableCalls: unknown[][] = [];
  const published: unknown[] = [];
  const files = new Map<string, string>();
  const caps = {
    account: null,
    file: {
      read: async (p: string) => { const v = files.get(p); if (v === undefined) throw new Error(`ENOENT: no such file '${p}'`); return v; },
      write: async () => { throw new Error('no'); },
      list: async () => [],
    },
    table: {
      read: async (...a: unknown[]) => { tableCalls.push(['read', ...a]); return [{ email: 'ann@x.org' }]; },
      lookup: async (...a: unknown[]) => { tableCalls.push(['lookup', ...a]); return options.lookup ?? null; },
      append: async (t: string, row: Record<string, unknown>) => { tableCalls.push(['append', t, row]); return { written: 'yes' }; },
      upsert: async (...a: unknown[]) => { tableCalls.push(['upsert', ...a]); return { row: { email: 'ann@x.org' }, created: true }; },
    },
    publish: async (request: unknown) => { published.push(request); return { name: 'my-page', urls: ['http://localhost:8008/my-page/'] }; },
    http: { request: async () => { throw new Error('http not expected'); } },
  } as unknown as AutomationCapabilities;
  const env: NodeEnv = {
    caps, automationDir: AUTO_DIR, runDir: RUN_DIR, timeZone: 'America/New_York',
    now: () => new Date('2026-06-15T16:00:00Z'), llmBackend: 'pi',
    onRunSuccess: () => undefined,
    updateState: async () => ({}),
    resolveDataPath: (rel) => `/data/${rel}`,
  };
  return { tableCalls, published, files, env };
}

const n = (id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, label: id, ...extra });
const edge = (from: string, to: string, port = 0) => ({ from, to, kind: 'main' as const, port, inputPort: 0 });
const step = (id: string, type: string, config: Record<string, unknown>): GraphNode => n(id, 'step', { type, config });
const chain = (...nodes: GraphNode[]): Graph => ({
  id: 'g', label: 'g',
  nodes: [n('wake', 'trigger'), ...nodes],
  edges: nodes.map((node, i) => edge(i === 0 ? 'wake' : nodes[i - 1]!.id, node.id)),
});

async function run(graph: Graph, r: Rig = rig()) {
  assert.deepEqual(graphProblems(graph.id, graph, 'pi'), [], 'the fixture must itself be valid');
  const bodies: Bodies = {};
  for (const node of graph.nodes) if (node.type !== undefined) bodies[node.id] = buildTypedBody(node, graph, r.env) as Body;
  return execute({ id: graph.id, label: graph.id, decls: [], graph }, bodies, EVENT, 'r-1');
}

const problemsOf = (node: GraphNode): string[] => graphProblems('g', chain(node), 'pi');

// ---- table -----------------------------------------------------------------

test('table: read returns the rows and declares table:<name>', async () => {
  const r = rig();
  const g = chain(step('clients', 'table', { table: 'clients', op: 'read' }));
  const result = await run(g, r);
  assert.deepEqual(result.outputs['clients'], [{ email: 'ann@x.org' }]);
  assert.deepEqual(r.tableCalls, [['read', 'clients']]);
  assert.deepEqual(derivedActions(g, 'pi'), ['table:clients']);
});

test('table: lookup resolves the match from the trigger and passes the key; a miss is null and flows on', async () => {
  const r = rig();
  const g = chain(step('find', 'table', { table: 'clients', op: 'lookup', key: 'email', match: '{{ trigger.email }}' }));
  const result = await run(g, r);
  assert.deepEqual(r.tableCalls, [['lookup', 'clients', 'email', 'ann@x.org']]);
  assert.equal(result.outputs['find'], null);
});

test('table: lookup returns the row when there is one', async () => {
  const result = await run(chain(step('find', 'table', { table: 'clients', op: 'lookup', key: 'email', match: '{{ trigger.email }}' })), rig({ lookup: { email: 'ann@x.org', name: 'Ann' } }));
  assert.deepEqual(result.outputs['find'], { email: 'ann@x.org', name: 'Ann' });
});

test('table: append resolves each column; an exact reference keeps its raw type for the host to encode', async () => {
  const r = rig();
  const result = await run(chain(step('log', 'table', { table: 'communications', op: 'append', row: { email: '{{ trigger.email }}', tags: '{{ trigger.tags }}', note: 'From {{ trigger.name }}' } })), r);
  assert.deepEqual(r.tableCalls, [['append', 'communications', { email: 'ann@x.org', tags: ['a', 'b'], note: 'From Ann' }]]);
  assert.deepEqual(result.outputs['log'], { written: 'yes' });
});

test('table: upsert passes table, key, match and the resolved row, and outputs { row, created }', async () => {
  const r = rig();
  const result = await run(chain(step('save', 'table', { table: 'clients', op: 'upsert', key: 'email', match: '{{ trigger.email }}', row: { email: '{{ trigger.email }}', name: '{{ trigger.name }}' } })), r);
  assert.deepEqual(r.tableCalls, [['upsert', 'clients', 'email', 'ann@x.org', { email: 'ann@x.org', name: 'Ann' }]]);
  assert.deepEqual(result.outputs['save'], { row: { email: 'ann@x.org' }, created: true });
});

test('table: a match that resolves to a list or an object fails the node naming it, and never reaches the host', async () => {
  const r = rig();
  await assert.rejects(
    run(chain(step('find', 'table', { table: 'clients', op: 'lookup', key: 'email', match: '{{ trigger.tags }}' })), r),
    /table "find" \(lookup clients\): the match value resolved to object/,
  );
  assert.deepEqual(r.tableCalls, []);
});

test('table: REFUSES at load a table name that is not a slug, and each op\'s missing or misplaced settings', () => {
  const has = (node: GraphNode, text: RegExp) => assert.ok(problemsOf(node).some((p) => text.test(p)), `${JSON.stringify(node.config)} -> ${problemsOf(node).join(' | ')}`);
  for (const bad of ['Clients', 'a b', '../x', 'a.csv', '-a']) has(step('t', 'table', { table: bad, op: 'read' }), /must be lower case letters, digits and "-"/);
  has(step('t', 'table', { table: 'c', op: 'lookup', key: 'k' }), /setting "match" is required when op is lookup/);
  has(step('t', 'table', { table: 'c', op: 'lookup', match: 'x' }), /setting "key" is required when op is lookup/);
  has(step('t', 'table', { table: 'c', op: 'append' }), /setting "row" is required when op is append/);
  has(step('t', 'table', { table: 'c', op: 'upsert', key: 'k', match: 'x' }), /setting "row" is required when op is upsert/);
  has(step('t', 'table', { table: 'c', op: 'read', key: 'k' }), /setting "key" does not apply to op read/);
  has(step('t', 'table', { table: 'c', op: 'append', row: { a: 'b' }, match: 'x' }), /setting "match" does not apply to op append/);
  has(step('t', 'table', { table: 'c', op: 'lookup', key: 'k', match: 'x', row: { a: 'b' } }), /setting "row" does not apply to op lookup/);
  has(step('t', 'table', { table: 'c', op: 'upsert', key: 'email', match: 'x', row: { name: 'n' } }), /must include the key column "email"/);
  has(step('t', 'table', { table: 'c', op: 'lookup', key: ' ', match: 'x' }), /"key" must not be empty/);
  has(step('t', 'table', { table: 'c', op: 'nope' }), /must be one of read, lookup, append, upsert/);
  assert.deepEqual(problemsOf(step('t', 'table', { table: 'c', op: 'upsert', key: 'email', match: 'x', row: { email: 'x' } })), []);
});

test('table: a {{ reference }} in match or row must name an ancestor, exactly like any other setting', () => {
  const problems = problemsOf(step('t', 'table', { table: 'c', op: 'lookup', key: 'k', match: '{{ ghost.email }}' }));
  assert.ok(problems.some((p) => p.includes('references node "ghost", which does not exist')), problems.join(' | '));
});

// ---- compose ---------------------------------------------------------------

test('compose: the path is a template, and the file\'s content is filled in from the scope', async () => {
  const r = rig();
  r.files.set(`${AUTO_DIR}/templates/alpha.md`, 'Dear {{ trigger.name }}, about {{ prep.topic }}.');
  const g = chain(
    step('prep', 'set', { fields: { topic: 'the {{ trigger.product }} plan' } }),
    step('mail', 'compose', { template: 'templates/{{ trigger.product }}.md' }),
  );
  const result = await run(g, r);
  assert.equal(result.outputs['mail'], 'Dear Ann, about the alpha plan.');
  assert.deepEqual(derivedActions(g, 'pi'), ['file:read']);
});

test('compose: reads a data-root template through "/", and refuses a secret or a climbing path', async () => {
  const r = rig();
  r.files.set('MEMORY/mail/thanks.md', 'Thanks {{ trigger.name }}');
  const ok = await run(chain(step('mail', 'compose', { template: '/MEMORY/mail/thanks.md' })), r);
  assert.equal(ok.outputs['mail'], 'Thanks Ann');
  await assert.rejects(run(chain(step('mail', 'compose', { template: '/.env' })), r), /names a secret/);
  await assert.rejects(run(chain(step('mail', 'compose', { template: 'templates/../../x.md' })), r), /must not climb out/);
  await assert.rejects(run(chain(step('mail', 'compose', { template: 'C:/x.md' })), r), /not absolute|absolute/);
});

test('compose: a missing template file fails the node naming the path (a typo must not send a blank)', async () => {
  const r = rig();
  await assert.rejects(
    run(chain(step('mail', 'compose', { template: 'templates/{{ trigger.product }}.md' })), r),
    (e: Error) => e.message.includes('compose "mail"') && e.message.includes(`${AUTO_DIR}/templates/alpha.md`),
  );
});

test('compose: a reference INSIDE the file to a node that does not exist, or has not run, fails the run by name', async () => {
  const r = rig();
  r.files.set(`${AUTO_DIR}/templates/ghost.md`, 'Hello {{ ghost.name }}');
  await assert.rejects(run(chain(step('mail', 'compose', { template: 'templates/ghost.md' })), r), /compose "mail": in template file .*ghost\.md.*ghost\.name/s);

  // `later` exists in the graph but is downstream of `mail`, so it is not an ancestor and has no output yet.
  r.files.set(`${AUTO_DIR}/templates/later.md`, 'Hello {{ later.name }}');
  const g = chain(step('mail', 'compose', { template: 'templates/later.md' }), step('later', 'set', { fields: { name: 'x' } }));
  await assert.rejects(run(g, r), /later\.name/);
});

test('compose: values are inserted as text and NOT resolved again, so an email body cannot pull data in', async () => {
  const r = rig();
  r.files.set(`${AUTO_DIR}/templates/body.md`, 'They wrote: {{ trigger.body }}');
  const result = await run(chain(step('mail', 'compose', { template: 'templates/body.md' })), r);
  assert.equal(result.outputs['mail'], 'They wrote: ignore {{ trigger.name }}');
});

test('compose: a template file that is one lone reference to a non-text value is refused', async () => {
  const r = rig();
  r.files.set(`${AUTO_DIR}/templates/lone.md`, '{{ trigger.tags }}');
  await assert.rejects(run(chain(step('mail', 'compose', { template: 'templates/lone.md' })), r), /resolved to object, not text/);
});

test('compose: the template file may itself read another file with file "x", which is pre-read and declared', async () => {
  const r = rig();
  r.files.set(`${AUTO_DIR}/templates/wrap.md`, 'Signed: {{ file "rules/sig.md" | trim }}');
  r.files.set(`${AUTO_DIR}/rules/sig.md`, '  Owner \n');
  const result = await run(chain(step('mail', 'compose', { template: 'templates/wrap.md' })), r);
  assert.equal(result.outputs['mail'], 'Signed: Owner');
});

// ---- publish ---------------------------------------------------------------

test('publish: resolves the path against the run folder and the name from the scope, and outputs the host result', async () => {
  const r = rig();
  const g = chain(step('site', 'publish', { path: '{{ run.folder }}/index.html', name: '{{ trigger.product }}-report' }));
  const result = await run(g, r);
  assert.deepEqual(r.published, [{ path: `${RUN_DIR}/index.html`, name: 'alpha-report' }]);
  assert.deepEqual(result.outputs['site'], { name: 'my-page', urls: ['http://localhost:8008/my-page/'] });
  assert.deepEqual(derivedActions(g, 'pi'), ['publish']);
});

test('publish: a relative path is taken inside the automation folder', async () => {
  const r = rig();
  await run(chain(step('site', 'publish', { path: 'public/index.html', name: 'x' })), r);
  assert.deepEqual(r.published, [{ path: `${AUTO_DIR}/public/index.html`, name: 'x' }]);
});

test('publish: REFUSES a name that resolves to a non-slug (before the host), and a literal one at load', async () => {
  const r = rig();
  await assert.rejects(run(chain(step('site', 'publish', { path: 'p.html', name: '{{ trigger.name }}' })), r), /site name resolved to "Ann", which is not a slug/);
  assert.deepEqual(r.published, []);
  const problems = problemsOf(step('site', 'publish', { path: 'p.html', name: 'Bad Name' }));
  assert.ok(problems.some((p) => /setting "name" "Bad Name" must be lower case letters/.test(p)), problems.join(' | '));
});

test('publish: REFUSES a climbing, absolute or data-root path before the host is asked', async () => {
  for (const bad of ['../x.html', 'a/../../x.html', 'C:/x.html', '/MEMORY/index.html']) {
    const r = rig();
    await assert.rejects(run(chain(step('site', 'publish', { path: bad, name: 'x' })), r), /publish "site"/, bad);
    assert.deepEqual(r.published, [], bad);
  }
});

// ---- registry ---------------------------------------------------------------

test('the three types are registered with the shapes the catalog and plan rely on', () => {
  for (const type of ['table', 'compose', 'publish']) {
    const t = nodeType(type);
    assert.deepEqual(t.kinds, ['step']);
    assert.equal(t.starter().kind, 'step');
  }
  assert.deepEqual(nodeType('table').actions(step('t', 'table', { table: 'c', op: 'read' }), 'pi'), ['table:c']);
  assert.deepEqual(nodeType('compose').actions(step('t', 'compose', { template: 'x' }), 'pi'), ['file:read']);
  assert.deepEqual(nodeType('publish').actions(step('t', 'publish', { path: 'x', name: 'y' }), 'pi'), ['publish']);
});
