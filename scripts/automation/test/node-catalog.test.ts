/**
 * The node catalog (`nodes/catalog.ts`) and its committed JSON. The dashboard
 * serves the JSON because it may not import this TypeScript at boot, so what
 * matters is that the file is never stale and that every `starter` is something
 * the engine accepts once the canvas has asked for what it left empty.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { buildNodeCatalog, type NodeCatalog } from '../src/nodes/catalog.ts';
import { CONDITION_OPS } from '../src/nodes/conditions.ts';
import { derivedActions, graphProblems, listNodeTypes, nodeType } from '../src/nodes/registry.ts';
import { FILTER_ARITY, RESERVED_ROOTS } from '../src/nodes/template.ts';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'schema', 'node-catalog.json');
const onDisk = (): NodeCatalog => JSON.parse(fs.readFileSync(FILE, 'utf8')) as NodeCatalog;

test('DRIFT: node-catalog.json is exactly what buildNodeCatalog() produces (run scripts/gen-node-catalog.js)', () => {
  assert.equal(
    fs.readFileSync(FILE, 'utf8'),
    `${JSON.stringify(buildNodeCatalog(), null, 2)}\n`,
    'the committed catalog is stale: node --import tsx/esm scripts/gen-node-catalog.js',
  );
});

test('DRIFT: the file lists every registered type, every operator, every reference root and every filter', () => {
  const file = onDisk();
  assert.deepEqual(file.types.map((t) => t.type), [...listNodeTypes().map((t) => t.type), 'agent']);
  assert.deepEqual(file.conditionOps.map((o) => o.op), Object.keys(CONDITION_OPS));
  assert.deepEqual(file.referenceRoots, [...RESERVED_ROOTS]);
  for (const root of ['run', 'automation', 'account']) assert.ok(file.referenceRoots.includes(root), root);
  assert.deepEqual(file.filters, Object.keys(FILTER_ARITY));
});

test('every operator has a label and an operand shape drawn from the closed set', () => {
  const ops = buildNodeCatalog().conditionOps;
  for (const o of ops) {
    assert.ok(o.label.length > 0, o.op);
    assert.ok(['none', 'value', 'number', 'numbers'].includes(o.operand), `${o.op}: ${o.operand}`);
  }
  const byOp = Object.fromEntries(ops.map((o) => [o.op, o.operand]));
  assert.equal(byOp['exists'], 'none');
  assert.equal(byOp['equals'], 'value');
  assert.equal(byOp['gt'], 'number');
  assert.equal(byOp['nthWeekdayOfMonth'], 'numbers');
});

test('the agent pseudo-type is a think step whose starter asks for the prompt', () => {
  const agent = buildNodeCatalog().types.find((t) => t.type === 'agent');
  assert.ok(agent);
  assert.equal(agent.group, 'think');
  assert.deepEqual(agent.kinds, ['step']);
  assert.deepEqual(agent.starter, { kind: 'step', config: { agent: { access: 'read-only', cwd: null, prompt: '' } } });
});

/** trigger -> node: the smallest graph a typed node can sit in. */
function around(node: GraphNode): Graph {
  return {
    id: 'g',
    label: 'g',
    nodes: [{ id: 'wake', kind: 'trigger', label: 'wake' }, node],
    edges: [{ from: 'wake', to: node.id, kind: 'main', port: 0, inputPort: 0 }],
  };
}

test('every starter has each required setting, a kind its type allows, and outputs that fit its type', () => {
  for (const type of listNodeTypes()) {
    const start = type.starter();
    assert.ok(type.kinds.includes(start.kind), `${type.type}: starter kind ${start.kind}`);
    for (const [key, spec] of Object.entries(type.settings)) {
      if (spec.required) assert.ok(Object.hasOwn(start.config, key), `${type.type} starter lacks required "${key}"`);
    }
    for (const key of Object.keys(start.config)) assert.ok(Object.hasOwn(type.settings, key), `${type.type} starter has unknown "${key}"`);
    if (type.outputs?.mode === 'fixed') assert.deepEqual(start.outputs, type.outputs.fixed, type.type);
    if (type.outputs?.mode === 'choices') assert.ok((start.outputs?.length ?? 0) >= 2, `${type.type} needs at least two starter choices`);
    if (type.outputs === undefined) assert.equal(start.outputs, undefined, `${type.type} has no ports`);
  }
});

test('a starter loads once the settings the canvas asks for are filled: the ONLY problems are those empty asks', () => {
  const asks: Record<string, string[]> = {
    notify: ['text'], write: ['prompt'], decide: ['prompt'], guard: ['message'], file: ['path'],
    table: ['table'], compose: ['template'], publish: ['path', 'name'], http: ['url'],
  };
  // A value each ask accepts: a table or site name is a slug, a path is a path, the rest is prose.
  const fillFor = (k: string): string => (k === 'path' || k === 'template' ? 'rules/notes.md' : k === 'table' || k === 'name' ? 'filled-in' : k === 'url' ? 'https://example.org/x' : 'filled in');
  for (const type of listNodeTypes()) {
    const start = type.starter();
    const node: GraphNode = {
      id: 'n', kind: start.kind, label: 'n', type: type.type,
      config: start.config as Record<string, unknown>,
      ...(start.outputs ? { outputs: [...start.outputs] } : {}),
    };
    const problems = graphProblems('g', around(node), 'pi');
    const allowed = (asks[type.type] ?? []).map((k) => `setting "${k}" must not be empty`);
    // The `if` starter leaves its condition's left side empty on purpose: a default that is always true is a trap.
    if (type.type === 'if') allowed.push('the left side is empty');
    const unexpected = problems.filter((p) => !allowed.some((a) => p.includes(a)));
    assert.deepEqual(unexpected, [], `${type.type} starter has problems beyond its declared asks`);
    assert.equal(problems.length, allowed.length, `${type.type}: every declared ask should be reported as empty`);

    // Fill the asks in and the whole graph must be clean.
    const filled = { ...start.config } as Record<string, unknown>;
    for (const k of asks[type.type] ?? []) filled[k] = fillFor(k);
    if (type.type === 'if') filled['conditions'] = [{ left: '{{ trigger.field }}', op: 'exists' }];
    assert.deepEqual(graphProblems('g', around({ ...node, config: filled }), 'pi'), [], `${type.type} filled starter`);
  }
});

test('the starter check CAN fail: an unknown key is reported by the shared validator', () => {
  const start = nodeType('set').starter();
  const bad: GraphNode = { id: 'n', kind: start.kind, label: 'n', type: 'set', config: { ...start.config, extra: 1 } };
  assert.ok(graphProblems('g', around(bad), 'pi').some((p) => p.includes('unknown setting "extra"')));
});

function agentGraph(attachment: GraphNode | null): Graph {
  const step: GraphNode = { id: 'ask', kind: 'step', label: 'ask', config: { agent: { access: 'read-only', cwd: null, prompt: 'p' } } };
  return {
    id: 'g',
    label: 'g',
    nodes: [{ id: 'wake', kind: 'trigger', label: 'wake' }, step, ...(attachment ? [attachment] : [])],
    edges: [
      { from: 'wake', to: 'ask', kind: 'main', port: 0, inputPort: 0 },
      ...(attachment ? [{ from: attachment.id, to: 'ask', kind: 'model' as const, port: 0, inputPort: 0 }] : []),
    ],
  };
}

test('derivedActions adds agent:<harness> for a config-declared agent step, from its model attachment', () => {
  const pi = agentGraph({ id: 'ask.model', kind: 'attachment', label: 'm', config: { harness: 'pi', model: null } });
  assert.deepEqual(derivedActions(pi, 'pi'), ['agent:pi']);
  const claude = agentGraph({ id: 'ask.model', kind: 'attachment', label: 'm', config: { harness: 'claude-code', model: null } });
  assert.deepEqual(derivedActions(claude, 'pi'), ['agent:claude-code']);
});

test('derivedActions derives nothing for an agent step with no harness; the loader refuses that step by name', () => {
  assert.deepEqual(derivedActions(agentGraph(null), 'pi'), []);
});
