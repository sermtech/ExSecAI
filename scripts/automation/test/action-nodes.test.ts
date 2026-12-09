/**
 * Wave 2B node types `google`, `file`, `notify`, `new-only`, built through the
 * registry and RUN by the real executor against fake capabilities. Fixtures vary
 * on purpose: trigger shapes, loop and no loop, parallel branches, repeated events.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Body } from '../src/graph/contracts.ts';
import type { AutomationCapabilities } from '../src/graph/define.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { execute, type Bodies } from '../src/run/execute.ts';
import { buildTypedBody, derivedActions, graphProblems, type NodeEnv } from '../src/nodes/registry.ts';
import { GOOGLE_WRITE_COMMANDS, LEDGER_CAP, argvOf } from '../src/nodes/types/google.ts';
import { SEEN_CAP } from '../src/nodes/types/new-only.ts';

const RUN_DIR = 'TASKS/demo_output/runs/r1';
const AUTO_DIR = 'AUTOMATIONS/demo';

interface Rig {
  state: Record<string, unknown>;
  googleCalls: { command: string; args: string[] }[];
  notifyCalls: { key: string; text: string }[];
  files: Map<string, string>;
  successCallbacks: (() => Promise<void>)[];
  caps: AutomationCapabilities;
  env: NodeEnv;
}

/**
 * `slowState` makes every state read and write yield, which is what exposes a
 * lost update: two unserialized read-modify-writes interleave at the yield.
 */
function rig(opts: { account?: string | null; slowState?: boolean; google?: (c: string, a: string[]) => Promise<unknown> } = {}): Rig {
  const r = {
    state: {} as Record<string, unknown>,
    googleCalls: [] as Rig['googleCalls'],
    notifyCalls: [] as Rig['notifyCalls'],
    files: new Map<string, string>(),
    successCallbacks: [] as Rig['successCallbacks'],
  };
  const tick = (): Promise<void> => (opts.slowState ? new Promise((res) => setTimeout(res, 2)) : Promise.resolve());
  const state = {
    read: async () => { await tick(); return structuredClone(r.state); },
    write: async (v: Record<string, unknown>) => { await tick(); r.state = structuredClone(v); },
  };
  const caps = {
    account: opts.account === undefined ? null : opts.account,
    state,
    google: async (command: string, args: readonly string[]) => {
      r.googleCalls.push({ command, args: [...args] });
      return opts.google ? opts.google(command, [...args]) : { ok: true, n: r.googleCalls.length };
    },
    notify: async (key: string, text: string) => { r.notifyCalls.push({ key, text }); return { sent: true }; },
    file: {
      read: async (p: string) => { const v = r.files.get(p); if (v === undefined) throw new Error(`no file ${p}`); return v; },
      write: async (p: string, c: string) => { r.files.set(p, c); },
      list: async (d: string) => [...r.files.keys()].filter((k) => k.startsWith(`${d}/`)).map((k) => k.slice(d.length + 1)),
    },
  } as unknown as AutomationCapabilities;

  // The host's serialized queue, restated: one promise chain per run.
  let tail: Promise<unknown> = Promise.resolve();
  const updateState: NodeEnv['updateState'] = (mutator) => {
    const job = tail.then(async () => {
      const current = await state.read();
      const next = await mutator(current);
      if (next === undefined) return current;
      await state.write(next);
      return next;
    });
    tail = job.catch(() => undefined);
    return job;
  };

  const env: NodeEnv = {
    caps,
    automationDir: AUTO_DIR,
    runDir: RUN_DIR,
    timeZone: 'America/New_York',
    now: () => new Date('2026-06-15T16:00:00Z'),
    llmBackend: 'pi',
    onRunSuccess: (fn) => { r.successCallbacks.push(fn); },
    updateState,
    resolveDataPath: (rel) => {
      if (rel.includes('..')) throw new Error('escape');
      return `/data/${rel}`;
    },
  };
  return { ...r, caps, env, get state() { return r.state; }, set state(v) { r.state = v; } } as Rig;
}

const n = (id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, label: id, ...extra });
const edge = (from: string, to: string, port = 0) => ({ from, to, kind: 'main' as const, port, inputPort: 0 });
const graphOf = (nodes: GraphNode[], edges: Graph['edges']): Graph => ({ id: 'g', label: 'g', nodes, edges });

const event = (id: string, payload: unknown) => ({ id, at: '2026-06-15T12:00:00.000Z', payload });

async function run(graph: Graph, rg: Rig, ev = event('e-1', {}), runId = 'r-1') {
  assert.deepEqual(graphProblems(graph.id, graph, 'pi'), [], 'the fixture must itself be valid');
  const bodies: Bodies = {};
  for (const node of graph.nodes) if (node.type !== undefined) bodies[node.id] = buildTypedBody(node, graph, rg.env) as Body;
  return execute({ id: graph.id, label: graph.id, decls: [], graph }, bodies, ev, runId);
}

const one = (node: GraphNode): Graph => graphOf([n('wake', 'trigger'), node], [edge('wake', node.id)]);
const problemsOf = (node: GraphNode): string[] => graphProblems('g', one(node), 'pi');

// ---------------------------------------------------------------------------
// google
// ---------------------------------------------------------------------------

const draft = (config: Record<string, unknown> = {}): GraphNode =>
  n('mk', 'step', { type: 'google', config: { command: 'gmail-draft', args: { to: '{{ trigger.who }}', subject: 'Hi {{ trigger.who }}' }, ...config } });

test('google read: argv follows the flag rules and a read is never ledgered', async () => {
  const rg = rig({ account: 'me@x.org' });
  const g = one(n('find', 'step', {
    type: 'google',
    config: { command: 'gmail-search', args: { query: 'from:{{ trigger.who }}', 'max-results': 5, 'include-spam': true, quiet: false, label: ['a', '{{ trigger.who }}'], raw: '{{ trigger.obj }}' } },
  }));
  const ev = event('e-1', { who: 'ann', obj: { k: 1 } });
  await run(g, rg, ev);
  await run(g, rg, ev, 'r-2');
  assert.equal(rg.googleCalls.length, 2, 'a read runs every time');
  assert.deepEqual(rg.googleCalls[0], {
    command: 'gmail-search',
    args: ['--account', 'me@x.org', '--query', 'from:ann', '--max-results', '5', '--include-spam', '--label', 'a', '--label', 'ann', '--raw', '{"k":1}'],
  });
  assert.deepEqual(rg.state, {}, 'a read writes no ledger');
});

test('google: an explicit account argument beats the task account; no account at all adds none', async () => {
  const explicit = rig({ account: 'task@x.org' });
  await run(one(n('c', 'step', { type: 'google', config: { command: 'calendar-list', args: { account: 'other@x.org' } } })), explicit);
  assert.deepEqual(explicit.googleCalls[0]?.args, ['--account', 'other@x.org']);

  const none = rig({ account: null });
  await run(one(n('c', 'step', { type: 'google', config: { command: 'tasks-lists' } })), none);
  assert.deepEqual(none.googleCalls[0]?.args, []);
});

test('google write: the same trigger twice calls google once and returns the stored result', async () => {
  const rg = rig({ account: 'me@x.org' });
  const g = one(draft());
  const ev = event('mail-7', { who: 'ann' });
  const first = await run(g, rg, ev);
  const second = await run(g, rg, ev, 'r-2');
  assert.equal(rg.googleCalls.length, 1);
  assert.deepEqual(second.outputs['mk'], first.outputs['mk'], 'the repeat hands back what the first call returned');
  const ledger = (rg.state['once'] as Record<string, { key: string }[]>)['mk'];
  assert.equal(ledger?.length, 1);
  assert.match(ledger![0]!.key, /^[0-9a-f]{40}$/);
});

test('google write: a different event, different args or different attachment each write again', async () => {
  const rg = rig({ account: 'me@x.org' });
  const g = one(draft({ attach: '{{ trigger.file }}' }));
  await run(g, rg, event('e-1', { who: 'ann', file: 'a.pdf' }));
  await run(g, rg, event('e-2', { who: 'ann', file: 'a.pdf' }), 'r-2'); // other trigger
  await run(g, rg, event('e-1', { who: 'bo', file: 'a.pdf' }), 'r-3');  // other args
  await run(g, rg, event('e-1', { who: 'ann', file: 'b.pdf' }), 'r-4'); // other attachment
  assert.equal(rg.googleCalls.length, 4);
  await run(g, rg, event('e-1', { who: 'ann', file: 'a.pdf' }), 'r-5'); // exact repeat of the first
  assert.equal(rg.googleCalls.length, 4);
});

test('google write: two nodes with the same args do not share a ledger', async () => {
  const rg = rig();
  const g = graphOf(
    [n('wake', 'trigger'), draft(), { ...draft(), id: 'mk2', label: 'mk2' }],
    [edge('wake', 'mk'), edge('wake', 'mk2')],
  );
  await run(g, rg, event('e-1', { who: 'ann' }));
  assert.equal(rg.googleCalls.length, 2);
});

test('google write: a call that throws is not recorded, so a retry calls again', async () => {
  let failing = true;
  const rg = rig({ google: async () => { if (failing) throw new Error('quota'); return { ok: true }; } });
  const g = one(draft());
  const ev = event('e-1', { who: 'ann' });
  await assert.rejects(run(g, rg, ev), /quota/);
  assert.deepEqual(rg.state, {});
  failing = false;
  await run(g, rg, ev, 'r-2');
  assert.equal(rg.googleCalls.length, 2);
});

test('google write: the ledger keeps the newest LEDGER_CAP entries', async () => {
  const rg = rig();
  const g = one(draft());
  for (let i = 0; i < LEDGER_CAP + 3; i++) await run(g, rg, event(`e-${i}`, { who: 'ann' }), `r-${i}`);
  const ledger = (rg.state['once'] as Record<string, unknown[]>)['mk']!;
  assert.equal(ledger.length, LEDGER_CAP);
  const before = rg.googleCalls.length;
  await run(g, rg, event(`e-${LEDGER_CAP + 2}`, { who: 'ann' }), 'again'); // newest: still remembered
  assert.equal(rg.googleCalls.length, before);
  await run(g, rg, event('e-0', { who: 'ann' }), 'again-2'); // oldest: aged out
  assert.equal(rg.googleCalls.length, before + 1);
});

test('google write: two ledger writes started together both survive (state is serialized)', async () => {
  const rg = rig({ slowState: true });
  const g = graphOf(
    [n('wake', 'trigger'), draft(), { ...draft(), id: 'mk2', label: 'mk2' }, { ...draft(), id: 'mk3', label: 'mk3' }],
    [edge('wake', 'mk'), edge('wake', 'mk2'), edge('wake', 'mk3')],
  );
  await run(g, rg, event('e-1', { who: 'ann' }));
  const once = rg.state['once'] as Record<string, unknown[]>;
  assert.deepEqual(Object.keys(once).sort(), ['mk', 'mk2', 'mk3']);
  for (const id of ['mk', 'mk2', 'mk3']) assert.equal(once[id]?.length, 1, id);
});

test('google write: a corrupt ledger fails the node instead of reading as empty', async () => {
  for (const bad of [{ once: 'oops' }, { once: { mk: 'oops' } }]) {
    const rg = rig();
    rg.state = bad;
    await assert.rejects(run(one(draft()), rg, event('e-1', { who: 'ann' })), /state\.once/);
    assert.equal(rg.googleCalls.length, 0, 'nothing was sent on top of a ledger it could not read');
  }
});

test('google: attachments resolve inside the automation or run folder and become --attach absolute paths', async () => {
  const rg = rig();
  const g = one(draft({ attach: '{{ trigger.files }}' }));
  await run(g, rg, event('e-1', { who: 'ann', files: ['assets/logo.png', `${RUN_DIR}/report.pdf`, `${AUTO_DIR}/x/y.txt`] }));
  const args = rg.googleCalls[0]!.args;
  const attached = args.flatMap((a, i) => (a === '--attach' ? [args[i + 1]] : []));
  assert.deepEqual(attached, [`/data/${AUTO_DIR}/assets/logo.png`, `/data/${RUN_DIR}/report.pdf`, `/data/${AUTO_DIR}/x/y.txt`]);

  const single = rig();
  await run(one(draft({ attach: '{{ run.folder }}/one.pdf' })), single, event('e-1', { who: 'ann' }));
  assert.deepEqual(single.googleCalls[0]!.args.slice(-2), ['--attach', `/data/${RUN_DIR}/one.pdf`]);
});

test('google: an attachment that is absolute or climbs out is refused before google is called', async () => {
  for (const bad of ['/etc/passwd', 'C:\\Windows\\win.ini', '../secrets.txt', 'a/../../b', '\\\\server\\share\\f']) {
    const rg = rig();
    await assert.rejects(
      run(one(draft({ attach: '{{ trigger.f }}' })), rg, event('e-1', { who: 'ann', f: bad })),
      /attachment.*(absolute|"\.\.")/s,
      bad,
    );
    assert.equal(rg.googleCalls.length, 0, bad);
  }
});

const download = (args: Record<string, unknown>, command = 'drive-download'): GraphNode =>
  n('dl', 'step', { type: 'google', config: { command, args: { 'file-id': 'F1', ...args } } });
const flagOf = (args: string[], flag: string): string | undefined => args[args.indexOf(flag) + 1];

test('google drive-download: output-dir and output-path resolve like an attachment, to absolute paths inside the run or automation folder', async () => {
  const rg = rig({ account: 'me@x.org' });
  await run(one(download({ 'output-dir': '{{ run.folder }}' })), rg);
  assert.equal(flagOf(rg.googleCalls[0]!.args, '--output-dir'), `/data/${RUN_DIR}`);

  const path = rig();
  await run(one(download({ 'output-path': '{{ run.folder }}/guide.pdf' })), path);
  assert.equal(flagOf(path.googleCalls[0]!.args, '--output-path'), `/data/${RUN_DIR}/guide.pdf`);

  const rel = rig();
  await run(one(download({ 'output-dir': 'downloads', 'export-format': 'pdf' })), rel);
  assert.equal(flagOf(rel.googleCalls[0]!.args, '--output-dir'), `/data/${AUTO_DIR}/downloads`, 'a bare path is the automation folder');
  assert.equal(flagOf(rel.googleCalls[0]!.args, '--export-format'), 'pdf', 'other args are untouched');
  assert.equal(flagOf(rel.googleCalls[0]!.args, '--file-id'), 'F1');
});

test('google drive-download / gmail-download-attachment: a destination that is absolute, climbs out or is a data-root path is refused before google is called', async () => {
  for (const [command, flag] of [['drive-download', 'output-dir'], ['drive-download', 'output-path'], ['gmail-download-attachment', 'output-dir']] as const) {
    for (const bad of ['/etc/passwd', '/MEMORY/x', 'C:\\Windows', '../out', 'a/../../b', '\\\\server\\share']) {
      const rg = rig();
      await assert.rejects(
        run(one(download({ [flag]: '{{ trigger.f }}' }, command)), rg, event('e-1', { f: bad })),
        /(absolute|"\.\."|data-root)/,
        `${command} ${flag} ${bad}`,
      );
      assert.equal(rg.googleCalls.length, 0, `${command} ${flag} ${bad}`);
    }
  }
});

test('google drive-download: a LITERAL bad destination is refused at load, a templated one is left to run time', () => {
  const at = (args: Record<string, unknown>) => problemsOf(download(args)).join('\n');
  assert.match(at({ 'output-dir': '/etc' }), /"output-dir".*data-root/s);
  assert.match(at({ 'output-path': 'C:\\x\\a.pdf' }), /"output-path".*absolute/s);
  assert.match(at({ 'output-dir': '../elsewhere' }), /"output-dir".*"\.\."/s);
  assert.equal(at({ 'output-dir': '{{ run.folder }}' }), '');
  assert.equal(at({ 'output-dir': 'downloads' }), '');
  assert.match(problemsOf(download({ 'output-dir': '/etc' }, 'gmail-download-attachment')).join('\n'), /data-root/);
  // Only the local-destination flags of the download commands are checked.
  assert.equal(problemsOf(n('g', 'step', { type: 'google', config: { command: 'gmail-search', args: { query: '/etc' } } })).join(''), '');
});

test('google: settings are validated at load', () => {
  const at = (config: Record<string, unknown>) => problemsOf(n('g1', 'step', { type: 'google', config }));
  assert.match(at({ command: 'Gmail_Search' }).join('\n'), /"command".*must look like/);
  assert.match(at({ command: '1x' }).join('\n'), /must look like/);
  assert.match(at({ command: 'gmail search' }).join('\n'), /must look like/);
  assert.match(at({ command: 'batch' }).join('\n'), /not available as a node/);
  assert.match(at({ command: 'authorize' }).join('\n'), /not available as a node/);
  assert.match(at({ command: 'gmail-search', args: { '--query': 'x' } }).join('\n'), /not a flag name/);
  assert.match(at({ command: 'gmail-search', args: { Query: 'x' } }).join('\n'), /not a flag name/);
  assert.match(at({ command: 'gmail-search', args: { query: { deep: 1 } } }).join('\n'), /must be text, a number/);
  assert.match(at({ command: 'gmail-search', args: { query: [true] } }).join('\n'), /must be text, a number/);
  assert.match(at({ command: 'gmail-search', bogus: 1 }).join('\n'), /unknown setting "bogus"/);
  assert.match(at({}).join('\n'), /"command" is required/);
  assert.deepEqual(at({ command: 'gmail-search', args: { query: 'x', n: 3, all: true, l: ['a', 2] } }), []);
  assert.deepEqual(at({ command: 'calendar-list' }), [], 'args is optional');
});

test('google: references in args and attach are checked at load like any template', () => {
  const p = problemsOf(n('g1', 'step', { type: 'google', config: { command: 'gmail-send', args: { to: '{{ nobody.x }}' }, attach: '{{ ghost.f }}' } }));
  assert.equal(p.filter((x) => /which does not exist/.test(x)).length, 2, p.join('\n'));
});

test('google: a write derives exactly google:<command> plus state; a read derives only google:<command>', () => {
  const acts = (node: GraphNode) => derivedActions(one(node), 'pi');
  assert.deepEqual(acts(draft()), ['google:gmail-draft', 'state']);
  assert.ok(!acts(draft()).includes('google:gmail-send'), 'the destructive twin stays out of uses');
  assert.deepEqual(acts(n('r', 'step', { type: 'google', config: { command: 'gmail-search' } })), ['google:gmail-search']);
});

test('google: every listed write command is a write; argvOf rejects values it cannot say', () => {
  assert.equal(new Set(GOOGLE_WRITE_COMMANDS).size, GOOGLE_WRITE_COMMANDS.length);
  for (const c of GOOGLE_WRITE_COMMANDS) assert.equal(derivedActionsFor(c).includes('state'), true, c);
  assert.throws(() => argvOf({ a: null }), /resolved to null/);
  assert.throws(() => argvOf({ a: [true] }), /inside a list/);
  assert.deepEqual(argvOf({ a: [], b: 0 }), ['--b', '0'], 'an empty list omits the flag; 0 is a value');
});

function derivedActionsFor(command: string): string[] {
  return derivedActions(one(n('x', 'step', { type: 'google', config: { command } })), 'pi');
}

// ---------------------------------------------------------------------------
// file
// ---------------------------------------------------------------------------

test('file: read, write and list stay in the automation folder; a run-folder path stays in the run folder', async () => {
  const rg = rig();
  rg.files.set(`${AUTO_DIR}/notes/a.md`, 'hello');
  rg.files.set(`${AUTO_DIR}/notes/b.md`, 'world');
  const g = graphOf(
    [
      n('wake', 'trigger'),
      n('rd', 'step', { type: 'file', config: { op: 'read', path: 'notes/{{ trigger.name }}.md' } }),
      n('ls', 'step', { type: 'file', config: { op: 'list', path: 'notes' } }),
      n('wr', 'step', { type: 'file', config: { op: 'write', path: '{{ run.folder }}/out/{{ trigger.name }}.txt', content: 'got {{ rd }}' } }),
      n('wr2', 'step', { type: 'file', config: { op: 'write', path: 'saved.txt', content: 'x' } }),
    ],
    [edge('wake', 'rd'), edge('wake', 'ls'), edge('rd', 'wr'), edge('rd', 'wr2')],
  );
  const r = await run(g, rg, event('e-1', { name: 'a' }));
  assert.equal(r.outputs['rd'], 'hello');
  assert.deepEqual((r.outputs['ls'] as string[]).sort(), ['a.md', 'b.md']);
  assert.deepEqual(r.outputs['wr'], { path: `${RUN_DIR}/out/a.txt`, bytes: 9 });
  assert.equal(rg.files.get(`${RUN_DIR}/out/a.txt`), 'got hello');
  assert.equal(rg.files.get(`${AUTO_DIR}/saved.txt`), 'x');
});

test('file: counts bytes, not characters', async () => {
  const rg = rig();
  const r = await run(one(n('wr', 'step', { type: 'file', config: { op: 'write', path: 'u.txt', content: 'h\u00e9llo' } })), rg);
  assert.deepEqual(r.outputs['wr'], { path: `${AUTO_DIR}/u.txt`, bytes: 6 });
});

test('file: absolute paths and ".." are refused at run time, on read, write and list', async () => {
  for (const op of ['read', 'write', 'list'] as const) {
    // A single leading "/" is a data-root path: refused on write only (data-root-reads.test.ts covers it).
    for (const bad of [...(op === 'write' ? ['/etc/passwd'] : []), 'C:\\x.txt', '../up.txt', 'a/../../b.txt', '\\\\srv\\share']) {
      const rg = rig();
      const config = op === 'write' ? { op, path: '{{ trigger.p }}', content: 'x' } : { op, path: '{{ trigger.p }}' };
      await assert.rejects(run(one(n('f', 'step', { type: 'file', config })), rg, event('e-1', { p: bad })), /absolute|"\.\."/, `${op} ${bad}`);
      assert.equal(rg.files.size, 0, `${op} ${bad} touched nothing`);
    }
  }
});

test('file: a path that is not text fails naming the problem', async () => {
  const rg = rig();
  await assert.rejects(run(one(n('f', 'step', { type: 'file', config: { op: 'read', path: '{{ trigger.p }}' } })), rg, event('e-1', { p: 5 })), /must resolve to text, not number/);
});

test('file: a write may not touch the automation graph or code, literal or computed', async () => {
  for (const name of ['graph.json', 'GRAPH.JSON', 'layout.json', 'bodies.ts', 'sub/dir/engine.ts']) {
    const p = problemsOf(n('w', 'step', { type: 'file', config: { op: 'write', path: name, content: 'x' } }));
    assert.match(p.join('\n'), /may not write/, `load: ${name}`);
    const rg = rig();
    await assert.rejects(
      run(one(n('w', 'step', { type: 'file', config: { op: 'write', path: '{{ trigger.p }}', content: 'x' } })), rg, event('e-1', { p: name })),
      /refuses to write/, `run: ${name}`,
    );
    assert.equal(rg.files.size, 0);
  }
  // reading them is fine, and so is writing a similarly named file in the run folder
  assert.deepEqual(problemsOf(n('r', 'step', { type: 'file', config: { op: 'read', path: 'graph.json' } })), []);
  assert.deepEqual(problemsOf(n('w', 'step', { type: 'file', config: { op: 'write', path: 'graph.json.bak', content: 'x' } })), []);
});

test('file: content is required for write only; op must be a known one', () => {
  const at = (config: Record<string, unknown>) => problemsOf(n('f', 'step', { type: 'file', config })).join('\n');
  assert.match(at({ op: 'write', path: 'a.txt' }), /"content" is required when op is write/);
  assert.match(at({ op: 'read', path: 'a.txt', content: 'x' }), /only applies to op write/);
  assert.match(at({ op: 'delete', path: 'a.txt' }), /"op" must be one of read, write, list/);
  assert.match(at({ op: 'read' }), /"path" is required/);
  assert.equal(at({ op: 'list', path: 'notes' }), '');
});

test('file: content that is not text fails, and "| json" saves a value', async () => {
  const bad = rig();
  await assert.rejects(run(one(n('w', 'step', { type: 'file', config: { op: 'write', path: 'a.txt', content: '{{ trigger.obj }}' } })), bad, event('e-1', { obj: { a: 1 } })), /not text/);
  assert.equal(bad.files.size, 0);
  const ok = rig();
  await run(one(n('w', 'step', { type: 'file', config: { op: 'write', path: 'a.json', content: '{{ trigger.obj | json }}' } })), ok, event('e-1', { obj: { a: 1 } }));
  assert.equal(JSON.parse(ok.files.get(`${AUTO_DIR}/a.json`)!).a, 1);
});

test('file: derives file:read for read and list, file:write only for write', () => {
  const acts = (op: string) => derivedActions(one(n('f', 'step', { type: 'file', config: op === 'write' ? { op, path: 'a', content: 'x' } : { op, path: 'a' } })), 'pi');
  assert.deepEqual(acts('read'), ['file:read']);
  assert.deepEqual(acts('list'), ['file:read']);
  assert.deepEqual(acts('write'), ['file:write']);
});

// ---------------------------------------------------------------------------
// notify
// ---------------------------------------------------------------------------

test('notify: key is ctx.key(node) plus the given key, or a hash of the text', async () => {
  const withKey = rig();
  await run(one(n('tell', 'step', { type: 'notify', config: { text: 'Hi {{ trigger.who }}', key: 'greeting-{{ trigger.who }}' } })), withKey, event('e-9', { who: 'ann' }));
  assert.deepEqual(withKey.notifyCalls, [{ key: 'g|e-9|tell|greeting-ann', text: 'Hi ann' }]);

  const byText = rig();
  const g = one(n('tell', 'step', { type: 'notify', config: { text: 'Hi {{ trigger.who }}' } }));
  await run(g, byText, event('e-9', { who: 'ann' }));
  await run(g, byText, event('e-9', { who: 'bo' }), 'r-2');
  const [a, b] = byText.notifyCalls;
  assert.match(a!.key, /^g\|e-9\|tell\|[0-9a-f]{40}$/);
  assert.notEqual(a!.key, b!.key, 'other text, other key');
});

test('notify: a dead channel is surfaced in the output, not thrown', async () => {
  const rg = rig();
  (rg.caps as { notify: unknown }).notify = async () => ({ sent: false, reason: 'telegram-disabled' });
  const r = await run(one(n('tell', 'step', { type: 'notify', config: { text: 'x' } })), rg);
  assert.deepEqual(r.outputs['tell'], { sent: false, reason: 'telegram-disabled' });
});

test('notify: text and key must resolve to usable values', async () => {
  const rg = rig();
  await assert.rejects(run(one(n('t', 'step', { type: 'notify', config: { text: '{{ trigger.o }}' } })), rg, event('e', { o: { a: 1 } })), /text resolved to object/);
  await assert.rejects(run(one(n('t', 'step', { type: 'notify', config: { text: 'x', key: '{{ trigger.o }}' } })), rg, event('e', { o: { a: 1 } })), /key resolved to object/);
  await assert.rejects(run(one(n('t', 'step', { type: 'notify', config: { text: 'x', key: '{{ trigger.s }}' } })), rg, event('e', { s: '' })), /key resolved to nothing/);
  assert.equal(rg.notifyCalls.length, 0);
  assert.match(problemsOf(n('t', 'step', { type: 'notify', config: {} })).join('\n'), /"text" is required/);
  assert.deepEqual(derivedActions(one(n('t', 'step', { type: 'notify', config: { text: 'x' } })), 'pi'), ['notify']);
});

// ---------------------------------------------------------------------------
// new-only
// ---------------------------------------------------------------------------

const newOnly = (config: Record<string, unknown> = {}): GraphNode =>
  n('fresh', 'step', { type: 'new-only', config: { list: '{{ trigger.mail }}', key: '{{ item.id }}', ...config } });

const flush = async (rg: Rig) => { for (const fn of rg.successCallbacks.splice(0)) await fn(); };

test('new-only: everything is new on the first run; keys are recorded only when the success callbacks run', async () => {
  const rg = rig();
  const mail = [{ id: 'a', s: 1 }, { id: 'b', s: 2 }];
  const g = one(newOnly());
  const first = await run(g, rg, event('e-1', { mail }));
  assert.deepEqual(first.outputs['fresh'], mail);
  assert.deepEqual(rg.state, {}, 'nothing is recorded while the run is in flight');

  const again = await run(g, rg, event('e-2', { mail }), 'r-2'); // the first run "failed": callbacks never ran
  assert.deepEqual(again.outputs['fresh'], mail, 'a run that never succeeded re-offers everything');

  await flush(rg);
  assert.deepEqual((rg.state['newOnly'] as Record<string, string[]>)['fresh']?.sort(), ['a', 'b']);
  const third = await run(g, rg, event('e-3', { mail: [...mail, { id: 'c', s: 3 }] }), 'r-3');
  assert.deepEqual(third.outputs['fresh'], [{ id: 'c', s: 3 }]);
  await flush(rg);
  const fourth = await run(g, rg, event('e-4', { mail }), 'r-4');
  assert.deepEqual(fourth.outputs['fresh'], []);
  assert.equal(rg.successCallbacks.length, 0, 'nothing new, nothing to record');
});

test('new-only: a duplicate key inside one list keeps the first; numeric keys work; ledgers are per node', async () => {
  const rg = rig();
  const g = graphOf(
    [n('wake', 'trigger'), newOnly({ list: '{{ trigger.rows }}', key: '{{ item.n }}' }), { ...newOnly({ list: '{{ trigger.rows }}', key: '{{ item.n }}' }), id: 'other', label: 'other' }],
    [edge('wake', 'fresh'), edge('wake', 'other')],
  );
  const rows = [{ n: 1, v: 'first' }, { n: 1, v: 'second' }, { n: 2, v: 'x' }];
  const r = await run(g, rg, event('e-1', { rows }));
  assert.deepEqual(r.outputs['fresh'], [rows[0], rows[2]]);
  await flush(rg);
  const st = rg.state['newOnly'] as Record<string, string[]>;
  assert.deepEqual(st['fresh'], ['1', '2']);
  assert.deepEqual(st['other'], ['1', '2'], 'each node has its own seen set');
});

test('new-only: two nodes recording at once both survive (state is serialized)', async () => {
  const rg = rig({ slowState: true });
  const g = graphOf(
    [n('wake', 'trigger'), newOnly(), { ...newOnly(), id: 'two', label: 'two' }, { ...newOnly(), id: 'three', label: 'three' }],
    [edge('wake', 'fresh'), edge('wake', 'two'), edge('wake', 'three')],
  );
  await run(g, rg, event('e-1', { mail: [{ id: 'a' }] }));
  await Promise.all(rg.successCallbacks.splice(0).map((fn) => fn()));
  assert.deepEqual(Object.keys(rg.state['newOnly'] as object).sort(), ['fresh', 'three', 'two']);
});

test('new-only: the seen set keeps the newest SEEN_CAP keys', async () => {
  const rg = rig();
  const g = one(newOnly());
  const mail = Array.from({ length: SEEN_CAP + 5 }, (_, i) => ({ id: `m${i}` }));
  await run(g, rg, event('e-1', { mail }));
  await flush(rg);
  const seen = (rg.state['newOnly'] as Record<string, string[]>)['fresh']!;
  assert.equal(seen.length, SEEN_CAP);
  assert.equal(seen.at(-1), `m${SEEN_CAP + 4}`);
  assert.equal(seen.includes('m0'), false);
});

test('new-only: an empty list, a non-list and an unusable key', async () => {
  const rg = rig();
  const empty = await run(one(newOnly()), rg, event('e-1', { mail: [] }));
  assert.deepEqual(empty.outputs['fresh'], []);
  await assert.rejects(run(one(newOnly()), rg, event('e-1', { mail: 'nope' })), /resolved to string, not a list/);
  await assert.rejects(run(one(newOnly()), rg, event('e-1', { mail: [{ id: { x: 1 } }] })), /resolved to an object/);
  await assert.rejects(run(one(newOnly()), rg, event('e-1', { mail: [{ id: '' }] })), /resolved to nothing/);
  assert.equal(rg.successCallbacks.length, 0);
});

test('new-only: a malformed seen set fails the node instead of reading as empty', async () => {
  for (const bad of [{ newOnly: 3 }, { newOnly: { fresh: 'abc' } }]) {
    const rg = rig();
    rg.state = bad;
    await assert.rejects(run(one(newOnly()), rg, event('e-1', { mail: [{ id: 'a' }] })), /state\.newOnly/);
  }
});

test('new-only: {{ item }} is allowed in key and nowhere else; action is state', () => {
  assert.deepEqual(problemsOf(newOnly()), []);
  assert.match(problemsOf(newOnly({ list: '{{ item.all }}' })).join('\n'), /item.*only available/);
  assert.deepEqual(derivedActions(one(newOnly()), 'pi'), ['state']);
  assert.match(problemsOf(n('x', 'step', { type: 'new-only', config: { list: '{{ trigger.a }}' } })).join('\n'), /"key" is required/);
});
