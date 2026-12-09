/**
 * The SPLIT form: `AUTOMATIONS/<name>/graph.json` + `bodies.ts`.
 *
 * These live here rather than in `scripts/automation/test/` because assembling a
 * split automation is the HOST loader's job -- that subtree may not import from
 * the rest of `scripts/`, so a test of it cannot live there either.
 *
 * ---------------------------------------------------------------------------
 * THE HEADLINE CLAIM, AND HOW IT IS PROVED
 * ---------------------------------------------------------------------------
 *
 * `credential-canary` was converted from one TypeScript module into a graph plus
 * a bodies file. "It still works" is not an assertion anyone should take on
 * trust, so the module it was converted from is kept verbatim as
 * `credential-canary.legacy.ts` and BOTH are run here: same injected
 * capabilities, same trigger event, same run id, in two throwaway data roots
 * under the SAME automation name -- because `Ctx.key` carries the automation id,
 * so two names would make every idempotency key differ for an uninteresting
 * reason.
 *
 * What is compared: the canonical graph, the settle order, every outcome, and
 * every capability call in order. Not "it completed".
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAutomation, renderTemplate } from '../scripts/new-automation.js';
import {
  loadAutomation,
  resolveAutomationModule,
  resolveAutomationSplitDir,
  resolveAutomationsDir,
} from '../scripts/supervisor/automation-module.js';
import { canonical } from '../scripts/automation/src/graph/authoring.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

import { createNodeEnv } from '../scripts/supervisor/automation-node-env.js';
import { buildPlan, renderPlan } from '../scripts/supervisor/automation-plan.js';
const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// What every caller of `loadAutomation` must now supply; no typed node runs in these tests.
const NODE_ENV = createNodeEnv({ runDir: 'runs/test' }).nodeEnv;
const TEMPLATES = path.join(CODE_ROOT, 'scripts', 'automation', 'src', 'automations');
const NAME = 'credential-canary';
const ACCOUNT = 'owner@example.com';
const EVENT = { id: 'evt-canary-1', at: '2026-09-11T06:00:00.000Z', payload: null };

/** A throwaway data root. NEVER the live one -- see the root AGENTS.md. */
function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-split-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
  return root;
}

/**
 * A capability set that RECORDS every call in order.
 *
 * One cursor per harness, shared across the runs a test makes, which is what
 * makes "the second run behaves differently" assertable -- the canary's whole
 * point is that it speaks on the TRANSITION and stays quiet otherwise.
 */
function harness({ google, cursor = {}, sent = true } = {}) {
  const calls = [];
  let state = cursor;
  return {
    calls,
    cursor: () => state,
    caps: {
      account: ACCOUNT,
      google: async (cmd, args) => {
        calls.push(`google:${cmd}:${args.join(' ')}`);
        if (!google) throw new Error(`no google handler for "${cmd}"`);
        return google(cmd, args);
      },
      notify: async (key, text) => {
        calls.push(`notify:${key}:${text}`);
        return sent ? { sent: true } : { sent: false, reason: 'telegram-disabled' };
      },
      sink: async (key, summary) => { calls.push(`sink:${key}:${summary}`); },
      state: {
        read: async () => { calls.push('state:read'); return state; },
        write: async (value) => { calls.push(`state:write:${JSON.stringify(value)}`); state = value; },
      },
      file: {
        read: async () => { throw new Error('not used'); },
        write: async () => { throw new Error('not used'); },
        list: async () => { throw new Error('not used'); },
      },
      agent: async () => { throw new Error('not used'); },
    },
  };
}

/** The SPLIT form, copied into its own root exactly as a person would get it. */
async function loadSplit(t, makeCaps) {
  const root = tempRoot(t);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: NAME });
  return loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: NAME, makeCaps });
}

/**
 * The FROZEN TWIN, in its own root under the SAME name.
 *
 * `credential-canary.legacy.ts` is deliberately not a template any more (a name
 * may hold one automation), so it is rendered here with the same transform
 * `new-automation.js` applies -- which is also a check that the twin has not
 * drifted into something the copier could no longer handle.
 */
async function loadLegacy(t, makeCaps) {
  const root = tempRoot(t);
  const source = fs.readFileSync(path.join(TEMPLATES, `${NAME}.legacy.ts`), 'utf8');
  fs.writeFileSync(resolveAutomationModule(root, NAME), renderTemplate(source, NAME, NAME), 'utf8');
  return loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: NAME, makeCaps });
}

const healthy = () => ({ data: { status: 'valid', scopes: ['a', 'b', 'c'] } });
const revoked = () => ({ data: { status: 'revoked', scopes: [] } });

/**
 * Every field of every node and edge, sorted -- NOT `canonical()`.
 *
 * `canonical` was built to compare a code-authored graph against an n8n export,
 * so it deliberately drops what n8n cannot carry: `label`, `outputs`, and a
 * subgraph's nested `graph`. Comparing a conversion with it would call two
 * graphs equal while one had lost the named ports of a branch -- which is the
 * difference between "healthy/broken" and two anonymous integers in every
 * rendering of it. Order-insensitive, because declaration order is not wiring.
 */
function fullShape(graph) {
  const key = (n) => n.id;
  return {
    nodes: [...graph.nodes].sort((a, b) => key(a).localeCompare(key(b))).map((n) => ({
      id: n.id,
      kind: n.kind,
      label: n.label,
      outputs: n.outputs ?? null,
      canFail: n.canFail ?? false,
      credential: n.credential ?? null,
      covers: [...(n.covers ?? [])].sort(),
      config: n.config ?? {},
      graph: n.graph ? fullShape(n.graph) : null,
    })),
    edges: [...graph.edges]
      .map((e) => `${e.from}|${e.to}|${e.kind}|${e.port}|${e.inputPort}`)
      .sort(),
  };
}

test('the converted graph is the SAME graph, node for node and edge for edge', async (t) => {
  const split = await loadSplit(t, () => harness({ google: healthy }).caps);
  const legacy = await loadLegacy(t, () => harness({ google: healthy }).caps);

  assert.deepEqual(fullShape(split.workflow.graph), fullShape(legacy.workflow.graph));
  // `canonical` too, since it is what the round trip uses -- but it is the weaker
  // of the two and must never be the only check on a conversion.
  assert.deepEqual(canonical(split.workflow.graph), canonical(legacy.workflow.graph));

  assert.equal(split.definition.id, legacy.definition.id);
  assert.equal(split.definition.label, legacy.definition.label);
  assert.deepEqual([...split.definition.uses].sort(), [...legacy.definition.uses].sort());

  // The named ports specifically, because they are what `canonical` drops and
  // what a canvas draws on a branch.
  assert.deepEqual(
    split.workflow.graph.nodes.find((n) => n.id === 'verdict').outputs,
    ['healthy', 'broken'],
  );
});

test('the split form ships its wiring as data and its bodies as code', async (t) => {
  const root = tempRoot(t);
  const { file, form } = createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: NAME });

  assert.equal(form, 'split');
  assert.equal(file, path.join(resolveAutomationSplitDir(root, NAME), 'graph.json'));
  assert.equal(fs.existsSync(path.join(resolveAutomationSplitDir(root, NAME), 'bodies.ts')), true);
  // The one that matters for a canvas: the wiring is JSON nobody has to parse.
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc.nodes.length, 7);
  assert.equal(doc.edges.length, 8);
});

/**
 * The same four runs, on both forms, compared call for call.
 *
 * Each case names a behaviour the canary's own header claims, so a divergence
 * reads as "the conversion changed X" rather than "something differs".
 */
const CASES = [
  {
    name: 'a healthy account is SILENT',
    google: healthy,
    cursor: {},
    expect: (result, calls) => {
      assert.equal(result.outcomes['healthy'], 'ok');
      assert.equal(result.outcomes['broken'], 'blocked');
      assert.equal(calls.filter((c) => c.startsWith('notify:')).length, 0);
    },
  },
  {
    name: 'a RECOVERY speaks, because it closes an alert already sent',
    google: healthy,
    cursor: { consecutiveFailures: 2, lastOkAt: '2026-09-01T00:00:00.000Z', lastStatus: 'revoked' },
    expect: (result, calls) => {
      assert.equal(result.outcomes['healthy'], 'ok');
      assert.equal(calls.filter((c) => c.startsWith('notify:')).length, 1);
      assert.match(calls.find((c) => c.startsWith('notify:')), /working again after 2 failed check/);
    },
  },
  {
    name: 'the FIRST failure speaks and the second only counts',
    google: revoked,
    cursor: { consecutiveFailures: 1, lastOkAt: null, lastStatus: 'revoked' },
    expect: (result, calls) => {
      assert.equal(result.outcomes['broken'], 'ok');
      assert.equal(result.outcomes['healthy'], 'blocked');
      assert.equal(calls.filter((c) => c.startsWith('notify:')).length, 0, 'failure #2 is silent');
      assert.match(calls.find((c) => c.startsWith('state:write:')), /"consecutiveFailures":2/);
    },
  },
  {
    name: 'an UNREACHABLE probe is broken, not a crash -- the error edge carries it',
    google: () => { throw new Error('gw: no credentials on this machine'); },
    cursor: {},
    expect: (result, calls) => {
      assert.equal(result.outcomes['probe'], 'failed');
      assert.equal(result.outcomes['probe-unreachable'], 'ok');
      assert.equal(result.outcomes['broken'], 'ok');
      assert.match(calls.find((c) => c.startsWith('notify:')), /no credentials on this machine/);
    },
  },
];

for (const c of CASES) {
  test(`${c.name} -- identically in both forms`, async (t) => {
    const splitHarness = harness({ google: c.google, cursor: { ...c.cursor } });
    const legacyHarness = harness({ google: c.google, cursor: { ...c.cursor } });

    const split = await loadSplit(t, () => splitHarness.caps);
    const legacy = await loadLegacy(t, () => legacyHarness.caps);

    const a = await execute(split.workflow, split.bodies, EVENT, 'run-1');
    const b = await execute(legacy.workflow, legacy.bodies, EVENT, 'run-1');

    // The behaviour the case is named for actually happened, on the split form.
    c.expect(a, splitHarness.calls);

    // And the two forms are the same run: same order of nodes, same outcomes,
    // same capability calls with the same arguments and the same keys.
    assert.deepEqual(a.outcomes, b.outcomes, 'outcomes diverged');
    assert.deepEqual(a.executed, b.executed, 'settle order diverged');
    assert.deepEqual(splitHarness.calls, legacyHarness.calls, 'capability calls diverged');
    assert.deepEqual(splitHarness.cursor(), legacyHarness.cursor(), 'cursor diverged');
  });
}

// ---------------------------------------------------------------------------
// Refusals. The split form is a TRUST BOUNDARY: hand-written JSON in the data
// root, reaching the host through JSON.parse with nothing having typechecked it.
// Every refusal gets its own message naming the field.
// ---------------------------------------------------------------------------

/** Write a split automation by hand, with no template involved. */
function seedSplit(t, name, { graph, bodies }) {
  const root = tempRoot(t);
  const dir = resolveAutomationSplitDir(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), typeof graph === 'string' ? graph : JSON.stringify(graph), 'utf8');
  if (bodies !== undefined) fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  return root;
}

const load = (root, name) => loadAutomation({
  dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name, makeCaps: () => harness({ google: healthy }).caps,
});

const ONE_STEP = {
  id: 'demo',
  label: 'Demo',
  nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'step' }],
  edges: [{ from: 'wake', to: 'one' }],
};

test('a step with NO BODY is refused, not run as a pass-through', async (t) => {
  // THE SILENT-GREEN CASE. `execute` runs a body-less step as a pass-through, so
  // a graph naming five steps with no bodies.ts beside it would complete, report
  // every node ok, and have done nothing.
  const root = seedSplit(t, 'demo', { graph: ONE_STEP });
  await assert.rejects(load(root, 'demo'), (err) =>
    /node\(s\) with no body/.test(err.message) && err.message.includes('"one" (step)'));
});

test('a body for a node that does not exist is NOT an error', async (t) => {
  // Deliberately: `bodies.ts` is the author's file and a key left behind after a
  // node was deleted on the canvas is dead code, not a broken automation. The
  // reverse -- a node with no body -- is what stops the run.
  const root = seedSplit(t, 'demo', {
    graph: ONE_STEP,
    bodies: 'export default () => ({ one: async () => 1, ghost: async () => 2 });\n',
  });
  const { workflow } = await load(root, 'demo');
  assert.equal(workflow.graph.nodes.length, 2);
});

test('a graph whose id disagrees with its directory is refused', async (t) => {
  const root = seedSplit(t, 'demo', {
    graph: { ...ONE_STEP, id: 'something-else' },
    bodies: 'export default () => ({ one: async () => 1 });\n',
  });
  await assert.rejects(load(root, 'demo'), /declares id "something-else" but sits in a directory named "demo"/);
});

test('an unknown node kind is refused by name, with the list of legal ones', async (t) => {
  const root = seedSplit(t, 'demo', {
    graph: { ...ONE_STEP, nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'widget' }] },
  });
  await assert.rejects(load(root, 'demo'), (err) =>
    /nodes\[1\]\.kind is "widget"/.test(err.message) && /trigger, step, branch/.test(err.message));
});

test('a malformed "uses" entry is refused in the SAME WORDS a module gets', async (t) => {
  // One rule, one reader: `malformedAction` is shared with `defineAutomation`, so
  // a typo cannot be legal in one form and refused in the other.
  const root = seedSplit(t, 'demo', {
    graph: { ...ONE_STEP, uses: ['googl:auth-status'] },
    bodies: 'export default () => ({ one: async () => 1 });\n',
  });
  await assert.rejects(load(root, 'demo'), /names capability "googl", which does not take a namespaced action/);
});

test('an absent "uses" permits nothing, exactly as an absent one in a module does', async (t) => {
  const root = seedSplit(t, 'demo', {
    graph: ONE_STEP,
    bodies: 'export default () => ({ one: async () => 1 });\n',
  });
  const { definition } = await load(root, 'demo');
  assert.deepEqual(definition.uses, []);
});

test('unreadable JSON says so rather than failing somewhere downstream', async (t) => {
  const root = seedSplit(t, 'demo', { graph: '{ not json' });
  await assert.rejects(load(root, 'demo'), /is not readable JSON/);
});

test('a bodies.ts that does not default-export a factory is refused', async (t) => {
  const root = seedSplit(t, 'demo', {
    graph: ONE_STEP,
    bodies: 'export const bodies = {};\n',
  });
  await assert.rejects(load(root, 'demo'), /does not default-export a factory/);
});

test('BOTH forms of one name is refused rather than ordered', async (t) => {
  const root = seedSplit(t, 'demo', {
    graph: ONE_STEP,
    bodies: 'export default () => ({ one: async () => 1 });\n',
  });
  fs.writeFileSync(resolveAutomationModule(root, 'demo'), 'export default 1;\n', 'utf8');
  await assert.rejects(load(root, 'demo'), (err) =>
    /exists in BOTH forms/.test(err.message)
    && err.message.includes(path.join('AUTOMATIONS', 'demo.ts'))
    && err.message.includes(path.join('AUTOMATIONS', 'demo', 'graph.json')));
});

// ---------------------------------------------------------------------------
// Config-declared agent steps: the reason the split form exists.
// ---------------------------------------------------------------------------

const AGENT_GRAPH = {
  id: 'demo',
  label: 'Demo',
  uses: ['agent:claude-code'],
  nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'review.model', kind: 'attachment', config: { harness: 'claude-code', model: 'claude-opus-5' } },
    {
      id: 'review',
      kind: 'step',
      config: { agent: { access: 'read-only', prompt: 'Review the diff', cwd: null } },
    },
  ],
  edges: [
    { from: 'wake', to: 'review' },
    { from: 'review.model', to: 'review', kind: 'model' },
  ],
};

test('an agent step needs NO CODE: the host builds its body from the graph', async (t) => {
  // THE POINT OF THE WHOLE FORMAT. Model, harness and access tier are data, so a
  // canvas can change them with a JSON write and no parser anywhere.
  const root = seedSplit(t, 'demo', { graph: AGENT_GRAPH });
  const seen = [];
  const { workflow, bodies } = await loadAutomation({
    dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'demo',
    makeCaps: () => ({
      ...harness({ google: healthy }).caps,
      agent: async (spec, prompt) => { seen.push({ spec, prompt }); return { text: 'ok', costUsd: 0, turns: 1 }; },
    }),
  });

  assert.equal(typeof bodies['review'], 'function', 'no bodies.ts, and the step still has a body');
  const run = await execute(workflow, bodies, EVENT, 'run-1');
  assert.equal(run.outcomes['review'], 'ok');
  assert.deepEqual(seen[0].spec, {
    harness: 'claude-code', access: 'read-only', cwd: null, model: 'claude-opus-5',
  });
  assert.equal(seen[0].prompt, 'Review the diff');
});

test('an agent step that ALSO has a body is refused rather than ordered', async (t) => {
  // Same rule as everywhere else here: which one runs would be ambiguous, and a
  // precedence would mean the one you just edited is silently not it.
  const root = seedSplit(t, 'demo', {
    graph: AGENT_GRAPH,
    bodies: 'export default () => ({ review: async () => 1 });\n',
  });
  await assert.rejects(load(root, 'demo'), /declares config\.agent AND has a body/);
});

test('an agent step with no harness is refused AT LOAD, not at 04:00', async (t) => {
  const root = seedSplit(t, 'demo', {
    graph: {
      ...AGENT_GRAPH,
      nodes: AGENT_GRAPH.nodes.filter((n) => n.id !== 'review.model'),
      edges: AGENT_GRAPH.edges.filter((e) => e.kind !== 'model'),
    },
  });
  await assert.rejects(load(root, 'demo'), /names no harness/);
});

test('an EDITED bodies.ts is the one that runs, not the one node cached', async (t) => {
  // Node caches a module per URL for the life of the process. That is invisible
  // to `supervisor.js`, which is spawned per task and exits, and fatal to the
  // long-lived dashboard: an author would edit a body, save, re-run and watch the
  // previous one execute, silently.
  const root = seedSplit(t, 'demo', {
    graph: ONE_STEP,
    bodies: 'export default () => ({ one: async () => "first" });\n',
  });
  const first = await load(root, 'demo');
  assert.equal(await first.bodies['one']({}), 'first');

  const file = path.join(resolveAutomationSplitDir(root, 'demo'), 'bodies.ts');
  // mtime resolution is coarse enough on some filesystems that an immediate
  // rewrite can land on the same stamp; move it deliberately so the test is
  // measuring the cache key and not the clock.
  fs.writeFileSync(file, 'export default () => ({ one: async () => "second" });\n', 'utf8');
  const later = new Date(Date.now() + 2000);
  fs.utimesSync(file, later, later);

  const second = await load(root, 'demo');
  assert.equal(await second.bodies['one']({}), 'second');
});

// ---------------------------------------------------------------------------
// TYPED NODES: `node.type` names a behaviour and the HOST builds the body.
// ---------------------------------------------------------------------------

const TYPED = {
  id: 'demo',
  label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'prep', kind: 'step', type: 'set', config: { fields: { who: '{{ trigger.name }}' } } },
    { id: 'gate', kind: 'branch', type: 'if', outputs: ['true', 'false'], config: { combinator: 'and', conditions: [{ left: '{{ prep.who }}', op: 'isNotEmpty' }] } },
    { id: 'yes', kind: 'step', type: 'set', config: { fields: { v: 'named' } } },
  ],
  edges: [
    { from: 'wake', to: 'prep' },
    { from: 'prep', to: 'gate' },
    { from: 'gate', to: 'yes', port: 0 },
  ],
};

/** A copy of `base` with one node's fields replaced. */
const withNode = (id, patch, base = TYPED) => ({
  ...base,
  nodes: base.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
});

test('an unknown node type is refused at LOAD, naming the node and the known types', async (t) => {
  const root = seedSplit(t, 'demo', { graph: withNode('prep', { type: 'teleport' }) });
  await assert.rejects(load(root, 'demo'), (err) =>
    /node "prep": unknown node type "teleport"/.test(err.message) && /set, if, filter, for-each/.test(err.message));
});

test('every problem in the typed nodes is reported together, not one per attempt', async (t) => {
  const graph = withNode('gate', { outputs: ['a', 'b'], config: { combinator: 'and', conditions: [{ left: 'x', op: 'nope' }], extra: 1 } },
    withNode('prep', { config: { fields: { who: '{{ ghost.name }}' } } }));
  const root = seedSplit(t, 'demo', { graph });
  await assert.rejects(load(root, 'demo'), (err) =>
    /[3-9] problem\(s\)/.test(err.message)
    && /unknown setting "extra"/.test(err.message)
    && /unknown operator "nope"/.test(err.message)
    && /node "ghost", which does not exist/.test(err.message)
    && /exactly \["true","false"\]/.test(err.message));
});

test('a reference to a node that is not an ancestor is refused at load', async (t) => {
  // `yes` is downstream of `prep`, so prep cannot read it.
  const root = seedSplit(t, 'demo', { graph: withNode('prep', { config: { fields: { who: '{{ yes.v }}' } } }) });
  await assert.rejects(load(root, 'demo'), /node "prep".*node "yes", which is not an ancestor of "prep"/);
});

test('a node id that shadows a reserved word is refused only once a template says the word', async (t) => {
  const renamed = {
    ...TYPED,
    nodes: TYPED.nodes.map((n) => (n.id === 'yes' ? { ...n, id: 'today' } : n)),
    edges: TYPED.edges.map((e) => (e.to === 'yes' ? { ...e, to: 'today' } : e)),
  };
  const quiet = seedSplit(t, 'demo', { graph: renamed });
  await load(quiet, 'demo');
  const says = seedSplit(t, 'demo', { graph: withNode('prep', { config: { fields: { who: 'on {{ today }}' } } }, renamed) });
  await assert.rejects(load(says, 'demo'), /"today" is ambiguous/);
});

test('a typed node that ALSO has a body in bodies.ts is refused as ambiguous', async (t) => {
  const root = seedSplit(t, 'demo', {
    graph: TYPED,
    bodies: 'export default () => ({ prep: async () => 1 });\n',
  });
  await assert.rejects(load(root, 'demo'), /node "prep" has type "set" AND a body in .*bodies\.ts.*ambiguous/);
});

test('typed nodes need no bodies.ts, and their bodies are built by the host', async (t) => {
  const root = seedSplit(t, 'demo', { graph: TYPED });
  const { bodies } = await load(root, 'demo');
  assert.deepEqual(Object.keys(bodies).sort(), ['gate', 'prep', 'yes']);
});

test('effective uses = graph uses + derived actions, and makeCaps already sees them', async (t) => {
  const graph = {
    ...withNode('prep', { config: { fields: { rules: '{{ file "rules/a.md" }}', more: '{{ file "rules/b.md" }}' } } }),
    uses: ['notify'],
  };
  const root = seedSplit(t, 'demo', { graph });
  let seenByCaps = null;
  const { definition } = await loadAutomation({
    dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'demo',
    makeCaps: (def) => { seenByCaps = [...def.uses]; return harness().caps; },
  });
  assert.deepEqual(definition.uses, ['notify', 'file:read']);
  // BEFORE makeCaps: the capability wrappers are built from this list, so a
  // derived action that arrived later would not be enforced.
  assert.deepEqual(seenByCaps, ['notify', 'file:read']);
});

test('with no typed node the declared uses (including none at all) are left exactly alone', async (t) => {
  const none = seedSplit(t, 'demo', { graph: ONE_STEP, bodies: 'export default () => ({ one: async () => 1 });\n' });
  assert.deepEqual((await load(none, 'demo')).definition.uses, []);
  const some = seedSplit(t, 'demo', { graph: { ...ONE_STEP, uses: ['state'] }, bodies: 'export default () => ({ one: async () => 1 });\n' });
  assert.deepEqual((await load(some, 'demo')).definition.uses, ['state']);
});

test('the loader refuses to run without a complete nodeEnv, naming what is missing', async (t) => {
  const root = seedSplit(t, 'demo', { graph: TYPED });
  const args = { dataRoot: root, codeRoot: CODE_ROOT, name: 'demo', makeCaps: () => harness().caps };
  await assert.rejects(loadAutomation(args), /needs nodeEnv/);
  for (const key of ['runDir', 'timeZone', 'now', 'onRunSuccess', 'llmBackend']) {
    const partial = { ...NODE_ENV };
    delete partial[key];
    await assert.rejects(loadAutomation({ ...args, nodeEnv: partial }), new RegExp(`nodeEnv\\.${key}`), key);
  }
  await assert.rejects(loadAutomation({ ...args, nodeEnv: { ...NODE_ENV, timeZone: 'Mars/Olympus' } }), /not a valid IANA time zone/);
});

test('a typed graph runs through execute: references resolve, a file is read from the automation folder', async (t) => {
  const graph = withNode('yes', { config: { fields: { v: '{{ file "rules/greeting.txt" | trim }} {{ prep.who }} @ {{ automation.folder }}' } } });
  const root = seedSplit(t, 'demo', { graph });
  const reads = [];
  const h = harness();
  h.caps.file.read = async (p) => { reads.push(p); return 'Hello \n'; };
  const { workflow, bodies, definition } = await loadAutomation({
    dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'demo', makeCaps: () => h.caps,
  });
  assert.ok(definition.uses.includes('file:read'));
  const run = await execute(workflow, bodies, { id: 'e1', at: '2026-09-28T12:00:00Z', payload: { name: 'Ann' } }, 'r1');
  assert.deepEqual(reads, ['AUTOMATIONS/demo/rules/greeting.txt']);
  assert.deepEqual(run.outputs['prep'], { who: 'Ann' });
  assert.deepEqual(run.outputs['yes'], { v: 'Hello Ann @ AUTOMATIONS/demo' });
});

test('the plan names a typed node by its type and prints derived actions like declared ones', async (t) => {
  const graph = {
    id: 'demo', label: 'Demo',
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'each', kind: 'loop', type: 'for-each', outputs: ['done', 'each'], config: { list: '{{ trigger.rows }}' } },
      { id: 'note', kind: 'step', type: 'set', config: { fields: { r: '{{ file "rules/r.md" }}' } } },
    ],
    edges: [
      { from: 'wake', to: 'each' },
      { from: 'each', to: 'note', port: 1 },
      { from: 'note', to: 'each' },
    ],
  };
  const root = seedSplit(t, 'demo', { graph });
  const { workflow, definition, file } = await loadAutomation({
    dataRoot: root, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: 'demo', makeCaps: () => harness().caps,
  });
  const text = renderPlan(buildPlan({ definition, workflow, file }));
  assert.match(text, /each\s+for-each over \{\{ trigger\.rows \}\} -> done \| each/);
  assert.match(text, /note\s+set r/);
  assert.match(text, /read\s+ANY FILE under your data root/, 'file:read was derived from the template, not declared');
});
