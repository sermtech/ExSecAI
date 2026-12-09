/**
 * `outlineBodies`: which node ids a split automation's `bodies.ts` defines, and
 * on which lines -- read by PARSING the file, never by importing it.
 *
 * WHAT IS AT STAKE. The canvas used a regex for this (`bodyIdsIn`) and it found
 * 0 of the 13 bodies in the owner's only deployed automation, because every body
 * there carries a doc comment the regex did not allow for. The inspector then
 * told him every step "carries no work". So the truth these tests compare
 * against is not a hand-written list: it is the keys of the object each REAL
 * shipped `bodies.ts` factory returns when called.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import { outlineBodies } from '../scripts/dashboard/server/lib/automation-bodies.js';

const TEMPLATES = path.join(
  path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'automation', 'src', 'automations',
);

const SPLIT_TEMPLATES = fs.readdirSync(TEMPLATES, { withFileTypes: true })
  .filter((e) => e.isDirectory() && fs.existsSync(path.join(TEMPLATES, e.name, 'bodies.ts')))
  .map((e) => e.name);

/** Capabilities that do nothing: building the bodies map must not call any of them. */
const inert = new Proxy({}, { get: () => new Proxy(() => {}, { get: () => () => {} }) });

test('the corpus is what this file assumes it is', () => {
  // Three split templates today. If one is added it is covered automatically;
  // if they all vanish this file would pass having checked nothing.
  assert.ok(SPLIT_TEMPLATES.length >= 3, `found ${SPLIT_TEMPLATES.join(', ')}`);
  assert.ok(SPLIT_TEMPLATES.includes('priority-inbox'));
});

for (const name of SPLIT_TEMPLATES) {
  test(`${name}: the outline names exactly the bodies the factory returns`, async () => {
    const file = path.join(TEMPLATES, name, 'bodies.ts');
    const mod = await import(pathToFileURL(file).href);
    const truth = Object.keys(mod.default({ ...inert, account: 'someone@example.com' })).sort();

    const outline = outlineBodies(fs.readFileSync(file, 'utf8'), file);
    assert.equal(outline.problem, null);
    assert.deepEqual(outline.bodies.map((b) => b.id).sort(), truth);
  });
}

test('each body\'s span covers its own definition, doc comment included', () => {
  const file = path.join(TEMPLATES, 'priority-inbox', 'bodies.ts');
  const source = fs.readFileSync(file, 'utf8');
  const lines = source.split(/\r?\n/);
  const { bodies } = outlineBodies(source, file);

  const summarise = bodies.find((b) => b.id === 'summarise');
  assert.ok(summarise);
  const text = lines.slice(summarise.startLine - 1, summarise.endLine).join('\n');
  // The doc comment above it is part of what a reader needs...
  assert.match(lines[summarise.startLine - 1], /^\s*\/\*\*/);
  // ...the definition itself is inside the span...
  assert.match(text, /summarise: async \(ctx/);
  // ...and the span stops at its own closing brace, before the next body.
  assert.doesNotMatch(text, /compose: async/);
  assert.match(lines[summarise.endLine - 1], /^\s*\},?\s*$/);
});

test('bodies are listed in source order with 1-based, non-overlapping spans', () => {
  const file = path.join(TEMPLATES, 'priority-inbox', 'bodies.ts');
  const { bodies } = outlineBodies(fs.readFileSync(file, 'utf8'), file);
  for (let i = 1; i < bodies.length; i += 1) {
    assert.ok(bodies[i].startLine > bodies[i - 1].endLine, `${bodies[i - 1].id} overlaps ${bodies[i].id}`);
  }
  assert.ok(bodies[0].startLine >= 1);
});

test('the shapes an author may write: arrow expression, function, method, quoted key', () => {
  const src = [
    'export default (caps) => ({',
    '  /** doc */',
    '  plain: async (ctx) => 1,',
    "  'dashed-id': async function (ctx) { return 2; },",
    '  method(ctx) { return 3; },',
    '});',
  ].join('\n');
  const { bodies, problem } = outlineBodies(src, 'bodies.ts');
  assert.equal(problem, null);
  assert.deepEqual(bodies, [
    { id: 'plain', startLine: 2, endLine: 3 },
    { id: 'dashed-id', startLine: 4, endLine: 4 },
    { id: 'method', startLine: 5, endLine: 5 },
  ]);
});

test('a factory with a block body is read from its TOP-LEVEL return only', () => {
  // A helper inside the factory that itself returns an object literal must not
  // be mistaken for the bodies map.
  const src = [
    'export default function build(caps) {',
    '  const helper = () => { return { notABody: 1 }; };',
    '  return {',
    '    one: async () => helper(),',
    '  };',
    '}',
  ].join('\n');
  assert.deepEqual(outlineBodies(src, 'bodies.ts').bodies.map((b) => b.id), ['one']);
});

test('a file with no default-exported factory is REPORTED, never guessed at', () => {
  const { bodies, problem } = outlineBodies('export const x = 1;\n', 'bodies.ts');
  assert.deepEqual(bodies, []);
  assert.match(problem, /default export/);
});

test('a factory whose return is not an object literal is reported by name', () => {
  const src = 'const make = (caps) => ({ a: async () => 1 });\nexport default (caps) => make(caps);\n';
  const { bodies, problem } = outlineBodies(src, 'bodies.ts');
  assert.deepEqual(bodies, []);
  assert.match(problem, /object literal/);
});

test('a SPREAD in the bodies map is reported, because its ids cannot be read from source', () => {
  const src = 'export default (caps) => ({ ...shared(caps), one: async () => 1 });\n';
  const { bodies, problem } = outlineBodies(src, 'bodies.ts');
  assert.deepEqual(bodies.map((b) => b.id), ['one']);
  assert.match(problem, /spread/);
});

test('a syntax error elsewhere does not blank the outline', () => {
  // The file is how a broken body gets fixed, so a typo in one body must not
  // hide where every other body is.
  const src = [
    'export default (caps) => ({',
    '  one: async () => { this is not valid },',
    '  two: async () => 2,',
    '});',
  ].join('\n');
  const { bodies } = outlineBodies(src, 'bodies.ts');
  assert.deepEqual(bodies.map((b) => b.id), ['one', 'two']);
});
