/**
 * Code -> graph -> code: a graph written as TypeScript is recovered without loss.
 *
 * What is being claimed if this passes: WIRING and DECLARED CONFIG survive
 * graph -> code -> graph exactly. Step bodies do not, by design.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { canonical } from '../src/graph/authoring.ts';
import { toCode } from '../src/graph/codegen.ts';
import type { Graph } from '../src/graph/schema.ts';

test('code -> graph -> code preserves the graph and destroys the code', async () => {
  // The other direction, asked directly. Starting from a file a human wrote
  // rather than from an n8n export, the answer splits cleanly in two.
  const source = join(import.meta.dirname, '..', 'src', 'automations', 'chain-thinker.declared.ts');
  const declared = (await import('../src/automations/chain-thinker.declared.ts')).default;
  const original = readFileSync(source, 'utf8');
  const regenerated = toCode(declared.graph);

  // Anchored to this file, like `roundtrip.ts#OUT`: the regenerated code imports
  // `../../src/graph/authoring.ts` relative to where it is WRITTEN, so a
  // cwd-relative path puts it where that import cannot resolve.
  const outDir = resolve(import.meta.dirname, '..', '_output', 'roundtrip');
  const file = resolve(outDir, 'chain-thinker.regenerated.ts');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(file, regenerated, 'utf8');
  const recovered = (await import(pathToFileURL(file).href)) as { default: { graph: Graph } };

  // The graph survives exactly. This is the invariant worth having.
  assert.deepEqual(canonical(recovered.default.graph), canonical(declared.graph));

  // The source does not, and cannot: everything the graph deliberately does not
  // model is gone. Characterised here so that a future surgical-edit writer
  // visibly flips these assertions instead of quietly changing behaviour.
  assert.notEqual(regenerated, original);
  assert.equal(count(original, /async \(ctx\)/g), 5, 'the hand-written file has five bodies');
  assert.equal(count(regenerated, /async \(ctx\)/g), 0, 'regeneration keeps none of them');
  assert.ok(original.includes('Rewrite the prompt'), 'prompts live in the bodies');
  assert.ok(!regenerated.includes('Rewrite the prompt'), 'and do not survive');
  assert.ok(!regenerated.includes('const MODEL'), 'nor does a local constant');
  assert.ok(regenerated.length < original.length / 2, 'roughly two thirds of the file is lost');

  // Node order IS preserved, which is what makes a future surgical writer viable.
  assert.deepEqual(
    recovered.default.graph.nodes.map((n) => n.id),
    declared.graph.nodes.map((n) => n.id),
  );
});

function count(text: string, pattern: RegExp): number {
  return (text.match(pattern) ?? []).length;
}
