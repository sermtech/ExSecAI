/**
 * Data-root reads: a path that starts with "/" means "relative to the DATA ROOT"
 * and is READ-ONLY. It is allowed where text is read (`{{ file "/x" }}`, the
 * `file` node's read and list) and refused everywhere something is written or
 * sent out (the `file` write, `google` attachments).
 *
 * Containment (no "..", no drive letters, no UNC) is asserted here on the
 * automation side; the junction escape is the host capability's
 * (`core/safe-path.js`) and is covered by its own tests.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Body } from '../src/graph/contracts.ts';
import type { AutomationCapabilities } from '../src/graph/define.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { execute, type Bodies } from '../src/run/execute.ts';
import { derivedActions, buildTypedBody, graphProblems, type NodeEnv } from '../src/nodes/registry.ts';
import { folderPath, readPath, readPathProblem } from '../src/nodes/paths.ts';

const AUTO_DIR = 'AUTOMATIONS/demo';
const RUN_DIR = 'runs/r1';

function rig() {
  const files = new Map<string, string>([
    ['MEMORY/voice/email-voice.md', 'He signs off "Owner".'],
    ['MEMORY/voice/other.md', 'other'],
    [`${AUTO_DIR}/rules/a.md`, 'RULE A'],
  ]);
  const reads: string[] = [];
  const caps = {
    account: null,
    google: async () => ({ ok: true }),
    file: {
      read: async (p: string) => { reads.push(p); const v = files.get(p); if (v === undefined) throw new Error(`ENOENT: no such file '${p}'`); return v; },
      write: async (p: string, c: string) => { files.set(p, c); },
      list: async (d: string) => [...files.keys()].filter((k) => k.startsWith(`${d}/`)).map((k) => k.slice(d.length + 1)),
    },
  } as unknown as AutomationCapabilities;
  const env: NodeEnv = {
    caps, automationDir: AUTO_DIR, runDir: RUN_DIR, timeZone: 'America/New_York',
    now: () => new Date('2026-06-15T16:00:00Z'), llmBackend: 'pi',
    onRunSuccess: () => undefined,
    updateState: async () => ({}),
    resolveDataPath: (rel) => `/data/${rel}`,
  };
  return { files, reads, env };
}

const n = (id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, label: id, ...extra });
const edge = (from: string, to: string) => ({ from, to, kind: 'main' as const, port: 0, inputPort: 0 });
const one = (node: GraphNode): Graph => ({ id: 'g', label: 'g', nodes: [n('wake', 'trigger'), node], edges: [edge('wake', node.id)] });
const event = (payload: unknown = {}) => ({ id: 'e-1', at: '2026-06-15T12:00:00.000Z', payload });

async function run(graph: Graph, rg: ReturnType<typeof rig>, payload: unknown = {}) {
  assert.deepEqual(graphProblems(graph.id, graph, 'pi'), [], 'the fixture must itself be valid');
  const bodies: Bodies = {};
  for (const node of graph.nodes) if (node.type !== undefined) bodies[node.id] = buildTypedBody(node, graph, rg.env) as Body;
  return execute({ id: graph.id, label: graph.id, decls: [], graph }, bodies, event(payload), 'r-1');
}

const set = (fields: Record<string, unknown>) => n('s', 'step', { type: 'set', config: { fields } });

// ---- the path rules --------------------------------------------------------

test('readPath maps "/x/y" to the data-root path "x/y" and leaves a relative path in the automation folder', () => {
  const { env } = rig();
  assert.equal(readPath(env, '/MEMORY/voice/a.md', 'w'), 'MEMORY/voice/a.md');
  assert.equal(readPath(env, '/MEMORY//voice/./a.md', 'w'), 'MEMORY/voice/a.md');
  assert.equal(readPath(env, 'rules/a.md', 'w'), `${AUTO_DIR}/rules/a.md`);
  assert.equal(readPath(env, `${RUN_DIR}/out.txt`, 'w'), `${RUN_DIR}/out.txt`);
});

test('a data-root read of a SECRET is refused: dot segments (.env, .git) and ssl/', () => {
  // A read lands in a prompt, and a prompt leaves the machine: `/.env` holds the
  // API keys and `ssl/` the private key. Dot folders are never content either.
  for (const bad of ['/.env', '/ssl/key.pem', '/SSL/key.pem', '/MEMORY/.lancedb/x', '/a/.git/config']) {
    assert.notEqual(readPathProblem(bad), null, `${bad} must be refused`);
    assert.throws(() => readPath(rig().env, bad, 'w'), /secret/, bad);
  }
  for (const good of ['/MEMORY/voice/email-voice.md', '/TASKS/a.env.md', '/sslnotes/a.md']) {
    assert.equal(readPathProblem(good), null, `${good} must pass`);
  }
});

test('a data-root path that could escape is refused: "..", drive letters, UNC, a bare slash', () => {
  for (const bad of ['/', '/..', '/../x', '/a/../../x', '/a/..', '//srv/share/x', '/C:/x', '/c:x', '\\\\srv\\x', '/\\x', '/a\\..\\b']) {
    assert.notEqual(readPathProblem(bad), null, `${bad} must be refused`);
    assert.throws(() => readPath(rig().env, bad, 'w'), /path/, bad);
  }
  for (const good of ['/MEMORY/x.md', '/a', 'rules/x.md', '{{ run.folder }}/x']) {
    assert.equal(readPathProblem(good), null, `${good} must pass`);
  }
});

test('folderPath (writes and attachments) refuses a data-root path and says why', () => {
  assert.throws(() => folderPath(rig().env, '/MEMORY/x.md', 'file "w" (write)'), /read-only/);
});

// ---- templates -------------------------------------------------------------

test('{{ file "/MEMORY/..." }} reads the data-root file; a relative one still reads the automation folder', async () => {
  const rg = rig();
  const r = await run(one(set({ voice: '{{ file "/MEMORY/voice/email-voice.md" }}', rule: '{{ file "rules/a.md" }}' })), rg);
  assert.deepEqual(r.outputs['s'], { voice: 'He signs off "Owner".', rule: 'RULE A' });
  assert.deepEqual([...rg.reads].sort(), ['MEMORY/voice/email-voice.md', `${AUTO_DIR}/rules/a.md`].sort());
});

test('a missing data-root file fails the run BY NAME, with no fallback text', async () => {
  const rg = rig();
  await assert.rejects(run(one(set({ v: '{{ file "/MEMORY/voice/missing.md" }}' })), rg), /file "\/MEMORY\/voice\/missing\.md".*could not be read/);
});

test('load time: unsafe data-root file references are refused, safe ones derive file:read', () => {
  const bad = graphProblems('g', one(set({ v: '{{ file "/../secret" }}' })), 'pi').join('\n');
  assert.match(bad, /file "\/\.\.\/secret"/);
  assert.notEqual(graphProblems('g', one(set({ v: '{{ file "//srv/x" }}' })), 'pi').length, 0);
  const ok = one(set({ v: '{{ file "/MEMORY/voice/email-voice.md" }}' }));
  assert.deepEqual(graphProblems('g', ok, 'pi'), []);
  assert.ok(derivedActions(ok, 'pi').includes('file:read'));
});

// ---- the file node ---------------------------------------------------------

test('file node: read and list accept a data-root path', async () => {
  const rg = rig();
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      n('wake', 'trigger'),
      n('rd', 'step', { type: 'file', config: { op: 'read', path: '/MEMORY/voice/email-voice.md' } }),
      n('ls', 'step', { type: 'file', config: { op: 'list', path: '/MEMORY/voice' } }),
    ],
    edges: [edge('wake', 'rd'), edge('wake', 'ls')],
  };
  const r = await run(g, rg);
  assert.equal(r.outputs['rd'], 'He signs off "Owner".');
  assert.deepEqual([...(r.outputs['ls'] as string[])].sort(), ['email-voice.md', 'other.md']);
});

test('file node: a write to a data-root path is refused at load (literal) and at run time (computed), touching nothing', async () => {
  const literal = graphProblems('g', one(n('w', 'step', { type: 'file', config: { op: 'write', path: '/MEMORY/x.md', content: 'x' } })), 'pi').join('\n');
  assert.match(literal, /read-only/);
  const rg = rig();
  const before = rg.files.size;
  await assert.rejects(
    run(one(n('w', 'step', { type: 'file', config: { op: 'write', path: '{{ trigger.p }}', content: 'x' } })), rg, { p: '/MEMORY/x.md' }),
    /read-only/,
  );
  assert.equal(rg.files.size, before);
});

test('file node: a computed data-root read that climbs out is refused at run time', async () => {
  const rg = rig();
  await assert.rejects(
    run(one(n('f', 'step', { type: 'file', config: { op: 'read', path: '{{ trigger.p }}' } })), rg, { p: '/MEMORY/../.env' }),
    /"\.\."/,
  );
  assert.deepEqual(rg.reads, []);
});

test('google --attach refuses a data-root path: what is attached leaves the machine', async () => {
  const rg = rig();
  const g = one(n('d', 'step', { type: 'google', config: { command: 'gmail-draft', args: { subject: 's', body: 'b' }, attach: '/MEMORY/voice/email-voice.md' } }));
  const bodies: Bodies = { d: buildTypedBody(g.nodes[1]!, g, rg.env) as Body };
  await assert.rejects(execute({ id: 'g', label: 'g', decls: [], graph: g }, bodies, event(), 'r-1'), /read-only/);
});
