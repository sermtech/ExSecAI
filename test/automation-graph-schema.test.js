/**
 * The JSON Schema for `graph.json` is an UNAVOIDABLE MIRROR, and this is its guard.
 *
 * The split form gives up TypeScript's types on the wiring. The schema is what
 * buys them back -- VS Code and the dashboard's Monaco both read it, so an author
 * gets completion, enum validation and inline errors on a JSON file. That only
 * holds while the schema says what the code does.
 *
 * IT IS NOT GENERATED, and this file is the reason that is acceptable. Generating
 * it would need a TypeScript type reflector, which is not a dependency of this
 * repo and cannot become one on the server side (`typescript` is a GLOBAL install
 * here; the only copies live in the client's node_modules, which the server may
 * not reach into). This is the same arrangement `AGENT_ACCESS_TIERS` and
 * `CAPABILITY_NAMES` already use: mirror plus drift test, which the root rail
 * permits where one definition site is impossible.
 *
 * NO `ajv` HERE, deliberately. It is present in node_modules only as a
 * transitive dependency of something else, so a test that validated against it
 * would go red on an unrelated upgrade. `parseGraphFile` is the validator that
 * actually runs; what this file checks is that the schema AGREES with it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ensureAutomationScaffold,
  resolveAutomationsDir,
} from '../scripts/supervisor/automation-module.js';
import { GRAPH_SCHEMA_FILE, parseGraphFile } from '../scripts/automation/src/graph/graph-file.ts';
import { CONFIG_DESCRIPTOR_FIELDS, EDGE_KINDS, NODE_KINDS, RETRY_MAX_LIMIT, RETRY_WAIT_MS_LIMIT } from '../scripts/automation/src/graph/schema.ts';
import {
  AGENT_ACCESS_TIERS,
  BARE_CAPABILITIES,
  CLOSED_ACTIONS,
  NAMESPACED_CAPABILITIES,
} from '../scripts/automation/src/graph/define.ts';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_PATH = path.join(CODE_ROOT, 'scripts', 'automation', 'schema', GRAPH_SCHEMA_FILE);
const SCHEMA_TEXT = fs.readFileSync(SCHEMA_PATH, 'utf8');
const SCHEMA = JSON.parse(SCHEMA_TEXT);

test('DRIFT: the node kinds the schema offers are the nine the executor has', () => {
  assert.deepEqual(SCHEMA.$defs.node.properties.kind.enum, [...NODE_KINDS]);
});

test('DRIFT: the edge kinds the schema offers are the ones the validator accepts', () => {
  assert.deepEqual(SCHEMA.$defs.edge.properties.kind.enum, [...EDGE_KINDS]);
});

test('DRIFT: the access tiers the schema offers are the two that exist', () => {
  // The safe tier and the useful one differ, so the schema must not invent a
  // third or drop one -- an editor offering "sandboxed" would be a control that
  // exists and is wrong.
  assert.deepEqual(SCHEMA.$defs.config.properties.agent.properties.access.enum, [...AGENT_ACCESS_TIERS]);
  assert.deepEqual(SCHEMA.$defs.config.properties.agent.required, ['access', 'prompt']);
});

test('DRIFT: the node `type` pattern the schema offers matches the parser, and refuses what it refuses', () => {
  const type = SCHEMA.$defs.node.properties.type;
  assert.equal(type.type, 'string');
  const re = new RegExp(type.pattern);
  for (const ok of ['set', 'for-each', 'a1-b2']) {
    assert.ok(re.test(ok), ok);
    assert.doesNotThrow(() => parseGraphFile({
      id: 'x', label: 'X', nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'step', type: ok }],
      edges: [{ from: 'wake', to: 'one' }],
    }, 'x'), ok);
  }
  for (const bad of ['Set', '1a', 'a_b', '', '-a']) {
    assert.equal(re.test(bad), false, bad);
    assert.throws(() => parseGraphFile({
      id: 'x', label: 'X', nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'step', type: bad }],
      edges: [{ from: 'wake', to: 'one' }],
    }, 'x'), /type/, bad);
  }
});

test('DRIFT: the "uses" vocabulary the schema offers is the one define.ts enforces', () => {
  const branches = SCHEMA.properties.uses.items.anyOf;
  const enums = branches.filter((b) => b.enum).map((b) => b.enum);
  const patterns = branches.filter((b) => b.pattern).map((b) => b.pattern);

  // The bare capabilities, verbatim.
  assert.ok(
    enums.some((e) => JSON.stringify(e) === JSON.stringify([...BARE_CAPABILITIES])),
    `no enum branch matches BARE_CAPABILITIES (${BARE_CAPABILITIES.join(', ')})`,
  );

  // One branch per namespaced capability: a pattern for the open ones, an
  // explicit enum for a CLOSED one, because that is exactly the difference
  // `defineAutomation` enforces.
  for (const capability of NAMESPACED_CAPABILITIES) {
    const closed = CLOSED_ACTIONS[capability];
    if (closed) {
      const expected = closed.map((a) => `${capability}:${a}`);
      assert.ok(
        enums.some((e) => JSON.stringify(e) === JSON.stringify(expected)),
        `${capability} has a CLOSED action set (${expected.join(', ')}) and the schema does not pin it`,
      );
    } else {
      assert.ok(
        patterns.includes(`^${capability}:.+$`),
        `${capability} takes any action and the schema has no pattern branch for it`,
      );
    }
  }
});

test('DRIFT: the configSchema descriptor fields the schema offers are the ones the parser accepts', () => {
  // The parser REFUSES an unknown descriptor field, so an editor offering one the
  // parser lacks would autocomplete a field that makes the file unloadable.
  const offered = Object.keys(SCHEMA.$defs.configDescriptor.properties).sort();
  assert.deepEqual(offered, [...CONFIG_DESCRIPTOR_FIELDS].sort());
  assert.equal(SCHEMA.$defs.configDescriptor.additionalProperties, false);
  assert.equal(SCHEMA.$defs.node.properties.configSchema.additionalProperties.$ref, '#/$defs/configDescriptor');
});

test('DRIFT: every property the schema declares is one the parser actually reads', () => {
  // A MAXIMAL document, using every declared property once. If the schema grows a
  // field the parser ignores, an editor would accept it and the runtime would
  // drop it -- a control that exists and does nothing, which reads as a feature.
  const doc = {
    $schema: `../${GRAPH_SCHEMA_FILE}`,
    id: 'maximal',
    label: 'Maximal',
    uses: ['notify', 'state', 'google:calendar-list', 'agent:pi', 'file:read', 'file:write'],
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'model#0', kind: 'attachment', config: { harness: 'pi', model: 'claude-opus-5' } },
      {
        id: 'work',
        kind: 'step',
        label: 'Do the work',
        canFail: true,
        credential: 'gmailOAuth2',
        config: { agent: { access: 'read-only', prompt: 'Summarise', cwd: null, timeoutMinutes: 5 } },
      },
      {
        id: 'handler',
        kind: 'step',
        type: 'set',
        config: { days: 30, zone: 'UTC', notes: 'x' },
        configSchema: {
          days: { label: 'Days', description: 'd', unit: 'days', min: 1, max: 90, integer: true },
          zone: { choices: ['UTC', 'America/New_York'] },
          notes: { multiline: true },
        },
      },
      { id: 'pick', kind: 'branch', outputs: ['yes', 'no'] },
      { id: 'note-1', kind: 'note', covers: ['work'] },
      {
        id: 'phase',
        kind: 'subgraph',
        graph: {
          id: 'phase-1',
          label: 'Phase one',
          nodes: [{ id: 'inner', kind: 'trigger' }, { id: 'inner-step', kind: 'step' }],
          edges: [{ from: 'inner', to: 'inner-step' }],
        },
      },
    ],
    edges: [
      { from: 'wake', to: 'work' },
      { from: 'model#0', to: 'work', kind: 'model' },
      { from: 'work', to: 'handler', kind: 'error', port: 1 },
      { from: 'work', to: 'pick' },
      { from: 'pick', to: 'phase', port: 0, inputPort: 0 },
      { from: 'handler', to: 'phase', port: 0, inputPort: 1 },
    ],
  };

  const parsed = parseGraphFile(doc, 'maximal');

  // Every node-level property survived, including the two `canonical()` drops.
  const work = parsed.graph.nodes.find((n) => n.id === 'work');
  assert.equal(work.label, 'Do the work');
  assert.equal(work.canFail, true);
  assert.equal(work.credential, 'gmailOAuth2');
  assert.equal(work.config.agent.access, 'read-only');
  assert.deepEqual(parsed.graph.nodes.find((n) => n.id === 'pick').outputs, ['yes', 'no']);
  assert.deepEqual(parsed.graph.nodes.find((n) => n.id === 'note-1').covers, ['work']);
  assert.equal(parsed.graph.nodes.find((n) => n.id === 'handler').configSchema.days.max, 90);
  assert.equal(parsed.graph.nodes.find((n) => n.id === 'handler').type, 'set');
  assert.equal(parsed.graph.nodes.find((n) => n.id === 'phase').graph.nodes.length, 2);

  // And the edges kept their kinds and both port numbers.
  assert.ok(parsed.graph.edges.some((e) => e.kind === 'model' && e.to === 'work'));
  assert.ok(parsed.graph.edges.some((e) => e.kind === 'error' && e.port === 1));
  assert.ok(parsed.graph.edges.some((e) => e.to === 'phase' && e.inputPort === 1));

  // Every top-level key the schema declares was used above, so this document is
  // genuinely maximal rather than merely large.
  assert.deepEqual(Object.keys(doc).sort(), Object.keys(SCHEMA.properties).sort());
});

test('a node LABEL defaults to its id, as a code-authored node does', () => {
  // `buildGraph` sets `label: d.id`. If the parser left it undefined, the two
  // forms would diverge on the first node anybody draws.
  const parsed = parseGraphFile({
    id: 'x', label: 'X',
    nodes: [{ id: 'wake', kind: 'trigger' }],
    edges: [],
  }, 'x');
  assert.equal(parsed.graph.nodes[0].label, 'wake');
});

test('an edge KIND defaults to main, so the deliberate kinds cannot be chosen by accident', () => {
  const parsed = parseGraphFile({
    id: 'x', label: 'X',
    nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'step' }],
    edges: [{ from: 'wake', to: 'one' }],
  }, 'x');
  assert.equal(parsed.graph.edges[0].kind, 'main');
  assert.equal(parsed.graph.edges[0].port, 0);
  assert.equal(parsed.graph.edges[0].inputPort, 0);
});

test('every problem is reported at once, not one per run', () => {
  // Fixing a format one field at a time through five separate failures is how a
  // format gets a reputation.
  assert.throws(
    () => parseGraphFile({ id: '', nodes: 'no', edges: 3 }, 'bad'),
    (err) => /"id" must be a non-empty string/.test(err.message)
      && /"label" must be a non-empty string/.test(err.message)
      && /"nodes" must be an array/.test(err.message)
      && /"edges" must be an array/.test(err.message),
  );
});

test('the scaffold writes the schema into the data root, byte for byte', (t) => {
  // It is what a copied `graph.json` points `$schema` at, so a data root without
  // it gets a plain JSON file with no completion and no validation -- the
  // feature silently absent rather than broken.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-schema-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const dir = resolveAutomationsDir(root);
  ensureAutomationScaffold(dir, CODE_ROOT);
  assert.equal(fs.readFileSync(path.join(dir, GRAPH_SCHEMA_FILE), 'utf8'), SCHEMA_TEXT);
});

test('the shipped split template validates against its own parser', () => {
  // The template is the first thing anyone copies. A template the loader would
  // refuse is worse than no template.
  const file = path.join(
    CODE_ROOT, 'scripts', 'automation', 'src', 'automations', 'credential-canary', 'graph.json',
  );
  const parsed = parseGraphFile(JSON.parse(fs.readFileSync(file, 'utf8')), file);
  assert.equal(parsed.id, 'credential-canary');
  assert.deepEqual(parsed.uses, ['google:auth-status', 'notify', 'state']);
});

test('DRIFT: the retry bounds the schema offers are the ones the parser enforces', () => {
  const retry = SCHEMA.$defs.node.properties.retry;
  assert.equal(retry.additionalProperties, false);
  assert.deepEqual(retry.required, ['max', 'waitMs']);
  assert.equal(retry.properties.max.minimum, 1);
  assert.equal(retry.properties.max.maximum, RETRY_MAX_LIMIT);
  assert.equal(retry.properties.waitMs.minimum, 0);
  assert.equal(retry.properties.waitMs.maximum, RETRY_WAIT_MS_LIMIT);
  assert.equal(retry.properties.max.type, 'integer');
  assert.equal(retry.properties.waitMs.type, 'integer');
});
