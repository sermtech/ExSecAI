import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { TERMINAL_COLORS } from '../scripts/dashboard/server/lib/terminal-registry.js';

/**
 * The terminal colours are named in three places, and only one is the
 * definition: the SERVER's `TERMINAL_COLORS` (terminal-registry.js), which
 * validates every PATCH. The client mirrors the list for its picker
 * (lib/api/terminal.ts) and index.css declares one `--term-color-<name>` per
 * colour. The mirror is unavoidable -- the client never imports server source
 * -- so this test is what keeps the three from drifting: a colour the picker
 * offers but the server refuses is a 400 on click, and a colour with no CSS
 * variable renders as no colour at all.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT_SRC = path.join(ROOT, 'scripts/dashboard/client/src');

function clientMirror() {
  const src = fs.readFileSync(path.join(CLIENT_SRC, 'lib/api/terminal.ts'), 'utf8');
  const m = /export const TERMINAL_COLORS = \[([^\]]*)\] as const;/.exec(src);
  assert.ok(m, 'lib/api/terminal.ts must export `TERMINAL_COLORS = [...] as const`');
  return [...m[1].matchAll(/'([a-z-]+)'/g)].map((x) => x[1]);
}

function cssColors() {
  const css = fs.readFileSync(path.join(CLIENT_SRC, 'index.css'), 'utf8');
  return [...css.matchAll(/^\s*--term-color-([a-z-]+)\s*:/gm)].map((x) => x[1]);
}

test('the client picker lists exactly the server colours, in the same order', () => {
  assert.deepStrictEqual(clientMirror(), [...TERMINAL_COLORS]);
});

test('index.css declares exactly one --term-color-<name> per server colour', () => {
  const declared = cssColors();
  assert.deepStrictEqual([...declared].sort(), [...TERMINAL_COLORS].sort());
  assert.strictEqual(new Set(declared).size, declared.length, 'no colour declared twice');
});
