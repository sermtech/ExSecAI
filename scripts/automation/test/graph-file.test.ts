/**
 * `graph.json` -- the file format's READER and its WRITER, held to one standard.
 *
 * WHAT IS ACTUALLY AT STAKE is not "does it emit valid JSON". It is that
 * `bodies.ts` and `graph.json` are files a HUMAN owns and edits in a real
 * editor. A canvas that reformats the whole document on every save -- expanding
 * every terse line into a verbose one -- buries the one line that changed in a
 * 200-line diff. So the binding rule is that an UNMODIFIED SAVE IS A NO-OP DIFF,
 * and the acceptance test is a byte comparison against the shipped template.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseGraphFile, serialiseGraphFile, type GraphFile } from '../src/graph/graph-file.ts';
import type { Graph } from '../src/graph/schema.ts';

/** Resolved from THIS FILE, never from `process.cwd()`. */
const CANARY = join(
  import.meta.dirname, '..', 'src', 'automations', 'credential-canary', 'graph.json',
);

/** Parse a document and hand back both the parsed form and its `$schema`. */
function roundTrip(text: string, where: string): string {
  const doc = JSON.parse(text) as Record<string, unknown>;
  const parsed = parseGraphFile(doc, where);
  const schema = typeof doc['$schema'] === 'string' ? doc['$schema'] : undefined;
  return serialiseGraphFile(parsed, { schema });
}

function fileOf(graph: Graph, uses: readonly string[] = []): GraphFile {
  return { id: graph.id, label: graph.label, uses, graph };
}

// ---------------------------------------------------------------------------
// THE ACCEPTANCE TEST
// ---------------------------------------------------------------------------

test('the shipped credential-canary graph.json round-trips BYTE FOR BYTE', () => {
  // If this fails, the SERIALISER is wrong, not the fixture. An unmodified save
  // that rewrites a line the author did not touch is the defect this catches.
  const original = readFileSync(CANARY, 'utf8');
  const written = roundTrip(original, CANARY);
  assert.equal(written, original);
});

test('and the bytes it wrote parse back to the same graph', () => {
  const original = readFileSync(CANARY, 'utf8');
  const once = parseGraphFile(JSON.parse(original), CANARY);
  const twice = parseGraphFile(JSON.parse(roundTrip(original, CANARY)), CANARY);
  assert.deepEqual(twice, once);
});

// ---------------------------------------------------------------------------
// the default-omission rules, one at a time
// ---------------------------------------------------------------------------

test('a node label EQUAL to its id is omitted; a different one is kept', () => {
  // Parsing MATERIALISES this default, so a naive `JSON.stringify(parsed)` adds
  // a `"label"` to every node in the shipped template.
  const text = serialiseGraphFile(fileOf({
    id: 'demo',
    label: 'Demo',
    nodes: [
      { id: 'wake', kind: 'trigger', label: 'wake' },
      { id: 'one', kind: 'step', label: 'Step one' },
    ],
    edges: [{ from: 'wake', to: 'one', kind: 'main', port: 0, inputPort: 0 }],
  }));
  assert.match(text, /\{ "id": "wake", "kind": "trigger" \}/);
  assert.match(text, /\{ "id": "one", "kind": "step", "label": "Step one" \}/);
});

test('an edge kind of "main" and a zero inputPort are omitted; anything else is kept', () => {
  const text = serialiseGraphFile(fileOf({
    id: 'demo',
    label: 'Demo',
    nodes: [
      { id: 'wake', kind: 'trigger', label: 'wake' },
      { id: 'one', kind: 'step', label: 'one', canFail: true },
      { id: 'boom', kind: 'step', label: 'boom' },
      { id: 'join', kind: 'merge', label: 'join' },
    ],
    edges: [
      { from: 'wake', to: 'one', kind: 'main', port: 0, inputPort: 0 },
      { from: 'one', to: 'boom', kind: 'error', port: 1, inputPort: 0 },
      { from: 'one', to: 'join', kind: 'main', port: 0, inputPort: 0 },
      { from: 'boom', to: 'join', kind: 'main', port: 0, inputPort: 1 },
    ],
  }));
  assert.match(text, /\{ "from": "wake", "to": "one" \}/);
  assert.match(text, /\{ "from": "one", "to": "boom", "kind": "error", "port": 1 \}/);
  assert.match(text, /\{ "from": "boom", "to": "join", "inputPort": 1 \}/);
});

test('PORT 0 IS KEPT when the source node genuinely has several outputs', () => {
  // On a `branch`, port 0 is a DECISION -- it names the first declared output --
  // and dropping it leaves `{from: verdict, to: healthy}` sitting beside
  // `{..., "port": 1}`, where the reader cannot see which output was chosen.
  // On a `step` there is only one output, so a 0 carries no information.
  // This is what makes the shipped template's explicit `"port": 0` survive.
  const text = serialiseGraphFile(fileOf({
    id: 'demo',
    label: 'Demo',
    nodes: [
      { id: 'wake', kind: 'trigger', label: 'wake' },
      { id: 'pick', kind: 'branch', label: 'pick', outputs: ['yes', 'no'] },
      { id: 'yes', kind: 'step', label: 'yes' },
      { id: 'no', kind: 'step', label: 'no' },
    ],
    edges: [
      { from: 'wake', to: 'pick', kind: 'main', port: 0, inputPort: 0 },
      { from: 'pick', to: 'yes', kind: 'main', port: 0, inputPort: 0 },
      { from: 'pick', to: 'no', kind: 'main', port: 1, inputPort: 0 },
    ],
  }));
  assert.match(text, /\{ "from": "wake", "to": "pick" \}/, 'a step-like source drops its 0');
  assert.match(text, /\{ "from": "pick", "to": "yes", "port": 0 \}/);
  assert.match(text, /\{ "from": "pick", "to": "no", "port": 1 \}/);
});

test('`uses` IS ALWAYS EMITTED, even empty', () => {
  // Absent and `[]` mean the same thing to the parser and NOT to a human: `[]`
  // is the explicit fail-closed statement "this automation reaches nothing".
  const text = serialiseGraphFile(fileOf({
    id: 'demo',
    label: 'Demo',
    nodes: [{ id: 'wake', kind: 'trigger', label: 'wake' }],
    edges: [],
  }));
  assert.match(text, /^ {2}"uses": \[\],$/m);
  assert.match(text, /^ {2}"edges": \[\]$/m, 'an empty edge list stays on one line');
});

test('$schema is carried forward VERBATIM, and omitted when there is none', () => {
  // It is a path relative to the data root that the scaffold controls. Dropping
  // it kills editor completion and inline validation for that file.
  const graph: Graph = {
    id: 'demo', label: 'Demo',
    nodes: [{ id: 'wake', kind: 'trigger', label: 'wake' }], edges: [],
  };
  const withSchema = serialiseGraphFile(fileOf(graph), { schema: '../automation-graph.schema.json' });
  assert.match(withSchema, /^\{\n {2}"\$schema": "\.\.\/automation-graph\.schema\.json",\n {2}"id"/);
  assert.match(serialiseGraphFile(fileOf(graph)), /^\{\n {2}"id": "demo",/);
});

test('the key order is fixed: $schema, id, label, uses, nodes, edges', () => {
  const text = serialiseGraphFile(fileOf({
    id: 'demo', label: 'Demo',
    nodes: [{ id: 'wake', kind: 'trigger', label: 'wake' }], edges: [],
  }, ['notify']), { schema: 's.json' });
  const keys = [...text.matchAll(/^ {2}"([^"]+)":/gm)].map((m) => m[1]);
  assert.deepEqual(keys, ['$schema', 'id', 'label', 'uses', 'nodes', 'edges']);
  assert.ok(text.endsWith('\n'), 'and the file ends with a newline, as every editor writes it');
});

test('a node carrying CONFIG is written as a block, and re-parses unchanged', () => {
  // An agent step's `config.agent` holds a prompt. One line is unreadable and a
  // prompt with a newline is unreadable twice over -- so a node with nested data
  // expands, and a node without it stays terse.
  const graph: Graph = {
    id: 'demo', label: 'Demo',
    nodes: [
      { id: 'wake', kind: 'trigger', label: 'wake' },
      {
        id: 'draft', kind: 'step', label: 'draft',
        config: { agent: { access: 'read-only', prompt: 'Summarise the inbox.' } },
      },
    ],
    edges: [{ from: 'wake', to: 'draft', kind: 'main', port: 0, inputPort: 0 }],
  };
  const text = serialiseGraphFile(fileOf(graph));
  assert.match(text, /^ {6}"config": \{$/m, 'the config opens a block');
  assert.match(text, /\{ "id": "wake", "kind": "trigger" \}/, 'its neighbour stays on one line');
  assert.deepEqual(parseGraphFile(JSON.parse(text), 'reparse').graph, graph);
});

test('a SUBGRAPH survives the round trip, nested defaults and all', () => {
  const graph: Graph = {
    id: 'demo', label: 'Demo',
    nodes: [
      { id: 'wake', kind: 'trigger', label: 'wake' },
      {
        id: 'phase', kind: 'subgraph', label: 'phase',
        graph: {
          id: 'inner', label: 'inner',
          nodes: [{ id: 'a', kind: 'step', label: 'a' }],
          edges: [],
        },
      },
    ],
    edges: [{ from: 'wake', to: 'phase', kind: 'main', port: 0, inputPort: 0 }],
  };
  assert.deepEqual(parseGraphFile(JSON.parse(serialiseGraphFile(fileOf(graph))), 'reparse').graph, graph);
});

// ---------------------------------------------------------------------------
// configSchema -- settings that describe themselves (D, 2026-09-26)
//
// WHAT IS AT STAKE: the parser used to DROP any node field it did not know, and
// the canvas save writes the parsed document back -- so metadata an author wrote
// was destroyed by the first save. And the file is a trust boundary: a typo'd
// key or descriptor field must be refused by name, not ignored.
// ---------------------------------------------------------------------------

/** A one-step document whose step carries `config` and `configSchema`. */
function describedDoc(config: Record<string, unknown>, configSchema: unknown): Record<string, unknown> {
  return {
    id: 'demo',
    label: 'Demo',
    uses: [],
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'gather', kind: 'step', config, configSchema },
    ],
    edges: [{ from: 'wake', to: 'gather' }],
  };
}

const HISTORY = {
  label: 'History',
  unit: 'days',
  description: 'How far back to read this sender.',
  min: 1,
  max: 365,
  integer: true,
};

test('configSchema is PARSED onto the node, not dropped', () => {
  const parsed = parseGraphFile(describedDoc({ historyDays: 30 }, { historyDays: HISTORY }), 'demo');
  const node = parsed.graph.nodes.find((n) => n.id === 'gather');
  assert.deepEqual(node?.configSchema, { historyDays: HISTORY });
});

test('configSchema SURVIVES a save: parse then serialise then parse is unchanged', () => {
  const doc = describedDoc(
    { historyDays: 30, timezone: 'UTC', voice: 'x' },
    {
      historyDays: HISTORY,
      timezone: { choices: ['UTC', 'America/New_York'] },
      voice: { multiline: true },
    },
  );
  const once = serialiseGraphFile(parseGraphFile(doc, 'demo'));
  assert.equal(serialiseGraphFile(parseGraphFile(JSON.parse(once), 'demo')), once, 'a second save is a no-op');
  assert.deepEqual(parseGraphFile(JSON.parse(once), 'demo').graph, parseGraphFile(doc, 'demo').graph);
});

test('a descriptor for a key config DOES NOT HAVE is refused by name', () => {
  assert.throws(
    () => parseGraphFile(describedDoc({ historyDays: 30 }, { historyDyas: HISTORY }), 'demo'),
    /nodes\[1\]\.configSchema\.historyDyas describes a setting config does not have/,
  );
});

test('an UNKNOWN descriptor field is refused by name', () => {
  assert.throws(
    () => parseGraphFile(describedDoc({ historyDays: 30 }, { historyDays: { desciption: 'x' } }), 'demo'),
    /configSchema\.historyDays\.desciption is not a descriptor field/,
  );
});

test('a constraint that does not fit the value\'s TYPE is refused', () => {
  assert.throws(
    () => parseGraphFile(describedDoc({ timezone: 'UTC' }, { timezone: { min: 1 } }), 'demo'),
    /configSchema\.timezone\.min applies to a number/,
  );
  assert.throws(
    () => parseGraphFile(describedDoc({ historyDays: 30 }, { historyDays: { multiline: true } }), 'demo'),
    /configSchema\.historyDays\.multiline applies to a string/,
  );
  assert.throws(
    () => parseGraphFile(describedDoc({ historyDays: 30 }, { historyDays: { choices: ['30', '60'] } }), 'demo'),
    /configSchema\.historyDays\.choices must all be numbers/,
  );
});

test('a NESTED config value cannot be described -- the form edits scalars only', () => {
  assert.throws(
    () => parseGraphFile(describedDoc({ accounts: ['a'] }, { accounts: { label: 'Accounts' } }), 'demo'),
    /configSchema\.accounts describes a nested value/,
  );
});

test('a CURRENT value outside its own constraint is refused at load', () => {
  // Fail fast: a hand edit to 0 would otherwise run with a value the author
  // declared impossible, and the first sign would be the 04:00 run.
  assert.throws(
    () => parseGraphFile(describedDoc({ historyDays: 0 }, { historyDays: HISTORY }), 'demo'),
    /config\.historyDays is 0, below its min of 1/,
  );
  assert.throws(
    () => parseGraphFile(describedDoc({ historyDays: 2.5 }, { historyDays: HISTORY }), 'demo'),
    /config\.historyDays is 2\.5, which is not a whole number/,
  );
  assert.throws(
    () => parseGraphFile(describedDoc({ timezone: 'Mars' }, { timezone: { choices: ['UTC'] } }), 'demo'),
    /config\.timezone is "Mars", which is not one of its choices/,
  );
});

test('NULL -- "not set" -- always passes its constraint', () => {
  const parsed = parseGraphFile(describedDoc({ historyDays: null }, { historyDays: HISTORY }), 'demo');
  assert.equal(parsed.graph.nodes[1]?.config?.['historyDays'], null);
});

test('a node with config and no configSchema is exactly as before', () => {
  const parsed = parseGraphFile(describedDoc({ historyDays: 30 }, undefined), 'demo');
  assert.equal('configSchema' in (parsed.graph.nodes[1] ?? {}), false);
});

// ---------------------------------------------------------------------------
// Node `type` -- BEHAVIOUR, distinct from `kind` (STRUCTURE)
// ---------------------------------------------------------------------------

function typedDoc(node: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'demo',
    label: 'Demo',
    nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'step', ...node }],
    edges: [{ from: 'wake', to: 'one' }],
  };
}

test('a node `type` is PARSED onto the node on step, branch and loop', () => {
  for (const kind of ['step', 'branch', 'loop']) {
    const doc = {
      id: 'demo', label: 'Demo',
      nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind, type: 'some-type-2' }],
      edges: [{ from: 'wake', to: 'one' }],
    };
    assert.equal(parseGraphFile(doc, 'demo').graph.nodes[1]?.type, 'some-type-2', kind);
  }
});

test('the parser accepts ANY well-formed type name; the loader, not the parser, knows which exist', () => {
  assert.equal(parseGraphFile(typedDoc({ type: 'never-heard-of-it' }), 'demo').graph.nodes[1]?.type, 'never-heard-of-it');
});

test('an absent `type` stays absent (no default is materialised)', () => {
  assert.equal('type' in (parseGraphFile(typedDoc({}), 'demo').graph.nodes[1] ?? {}), false);
});

test('a malformed `type` is refused, naming the node path', () => {
  for (const bad of ['Set', '1set', 'a_b', 'a b', '', '-x']) {
    assert.throws(() => parseGraphFile(typedDoc({ type: bad }), 'demo'), /nodes\[1\]\.type/, JSON.stringify(bad));
  }
  assert.throws(() => parseGraphFile(typedDoc({ type: 5 }), 'demo'), /nodes\[1\]\.type must be a string/);
});

test('`type` is refused on a kind that has no behaviour to name', () => {
  for (const kind of ['trigger', 'merge', 'wait', 'attachment', 'note', 'subgraph']) {
    const one: Record<string, unknown> = { id: 'one', kind, type: 'set' };
    if (kind === 'subgraph') {
      one['graph'] = { id: 'g', nodes: [{ id: 'gt', kind: 'trigger' }], edges: [] };
    }
    const doc = { id: 'demo', label: 'Demo', nodes: [{ id: 'wake', kind: 'trigger' }, one], edges: [] };
    assert.throws(() => parseGraphFile(doc, 'demo'), /nodes\[1\]\.type.*"one"|"one".*type/s, kind);
  }
});

test('a `type` inside a nested subgraph is validated too', () => {
  const doc = {
    id: 'demo', label: 'Demo',
    nodes: [{
      id: 'phase', kind: 'subgraph',
      graph: { id: 'g', nodes: [{ id: 'gt', kind: 'trigger' }, { id: 'gs', kind: 'step', type: 'BAD' }], edges: [{ from: 'gt', to: 'gs' }] },
    }],
    edges: [],
  };
  assert.throws(() => parseGraphFile(doc, 'demo'), /graph\.nodes\[1\]\.type/);
});

test('the writer emits `type` right after `kind`, before `label`, and a save is a no-op', () => {
  const text = serialiseGraphFile(parseGraphFile(typedDoc({ type: 'set', label: 'Shape it', config: { a: 1 } }), 'demo'));
  const at = (key: string): number => text.indexOf(`"${key}": `, text.indexOf('"one"'));
  assert.ok(at('kind') < at('type') && at('type') < at('label') && at('label') < at('config'), text);
  assert.equal(roundTrip(text, 'demo'), text);
});

test('a node without `type` is written without one', () => {
  assert.equal(serialiseGraphFile(parseGraphFile(typedDoc({}), 'demo')).includes('"type"'), false);
});

// ---------------------------------------------------------------------------
// node.retry (spec 2026-09-29-n8n-parity-nodes.md section 1)
// ---------------------------------------------------------------------------

function retryDoc(kind: string, retry: unknown): Record<string, unknown> {
  const one: Record<string, unknown> = { id: 'one', kind, retry };
  if (kind === 'subgraph') one['graph'] = { id: 'g', nodes: [{ id: 'gt', kind: 'trigger' }], edges: [] };
  return { id: 'demo', label: 'Demo', nodes: [{ id: 'wake', kind: 'trigger' }, one], edges: kind === 'note' ? [] : [{ from: 'wake', to: 'one' }] };
}

test('retry parses on a step and a branch, and is written back after canFail', () => {
  for (const kind of ['step', 'branch']) {
    const parsed = parseGraphFile(retryDoc(kind, { max: 3, waitMs: 5000 }), 'demo');
    assert.deepEqual(parsed.graph.nodes[1]!.retry, { max: 3, waitMs: 5000 }, kind);
  }
  const doc = retryDoc('step', { max: 2, waitMs: 0 });
  (doc['nodes'] as Record<string, unknown>[])[1]!['canFail'] = true;
  const text = serialiseGraphFile(parseGraphFile(doc, 'demo'));
  // A record with nested data is written block-style (`render`), so retry is a small block.
  const at = (needle: string): number => text.indexOf(needle);
  assert.ok(at('"canFail"') > 0 && at('"canFail"') < at('"retry"'), text);
  assert.ok(at('"max": 2') < at('"waitMs": 0'), text);
  assert.equal(roundTrip(text, 'demo'), text, 'a save is a no-op');
  assert.equal(serialiseGraphFile(parseGraphFile(retryDoc('step', undefined), 'demo')).includes('retry'), false);
});

test('retry is refused on every kind but step and branch, naming the node', () => {
  for (const kind of ['loop', 'merge', 'note', 'trigger', 'attachment', 'wait', 'subgraph']) {
    assert.throws(() => parseGraphFile(retryDoc(kind, { max: 1, waitMs: 0 }), 'demo'), /"one" \(.*\) declares retry, but only a step or branch may/, kind);
  }
});

test('retry bounds and shape are refused by name: max 1..5 integer, waitMs 0..60000 integer, no extra fields', () => {
  const bad: [unknown, RegExp][] = [
    [{ max: 0, waitMs: 0 }, /retry\.max must be an integer from 1 to 5/],
    [{ max: 6, waitMs: 0 }, /retry\.max must be an integer from 1 to 5/],
    [{ max: 1.5, waitMs: 0 }, /retry\.max/],
    [{ max: '2', waitMs: 0 }, /retry\.max/],
    [{ waitMs: 0 }, /retry\.max/],
    [{ max: 1, waitMs: -1 }, /retry\.waitMs must be an integer from 0 to 60000/],
    [{ max: 1, waitMs: 60001 }, /retry\.waitMs/],
    [{ max: 1 }, /retry\.waitMs/],
    [{ max: 1, waitMs: 0, jitter: true }, /unknown field\(s\) jitter/],
    [3, /retry must be an object/],
    [[1], /retry must be an object/],
  ];
  for (const [retry, message] of bad) {
    assert.throws(() => parseGraphFile(retryDoc('step', retry), 'demo'), message, JSON.stringify(retry));
  }
  assert.doesNotThrow(() => parseGraphFile(retryDoc('step', { max: 5, waitMs: 60000 }), 'demo'));
});
