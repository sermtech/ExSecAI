/**
 * Guard: scripts/core/agent-pack.js is the ONE place that builds an agent file path
 * (packDir, agentFile, memoryFile, oldFlatRoleFile). Any other line that names an
 * agents directory AND a `.md` file name is a second path rule that can drift from the
 * pack layout, so it fails here. The detector is proven to fire on a sample below.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptsDir = path.join(repoRoot, 'scripts');
const THE_PATH_MODULE = 'scripts/core/agent-pack.js';

const DIR_TOKEN = /agentsDir|AGENTS_DIR|_agentsDir|'AGENTS'|"AGENTS"/;
const MD_TOKEN = /\.md'|\.md"|\.md`|'agent\.md'/;

/** @param {string} text @returns {number[]} 1-based numbers of the lines that build an agent file path */
function offendingLines(text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    if (DIR_TOKEN.test(line) && MD_TOKEN.test(line)) hits.push(i + 1);
  });
  return hits;
}

function* sourceFiles(dir) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) {
      if (d.name === 'node_modules') continue;
      if (full === path.join(scriptsDir, 'dashboard', 'client')) continue;
      yield* sourceFiles(full);
    } else if (/\.(js|ts|mjs)$/.test(d.name)) {
      yield full;
    }
  }
}

test('the detector flags a flat agent path and a pack path built by hand', () => {
  assert.deepEqual(offendingLines("const f = path.join(agentsDir, name + '.md');"), [1]);
  assert.deepEqual(offendingLines("ok\nconst f = path.join(AGENTS_DIR, slug, 'agent.md');"), [2]);
  assert.deepEqual(offendingLines("const f = path.join(root, 'AGENTS', `${n}.md`);"), [1]);
  assert.deepEqual(offendingLines('const dir = path.join(agentsDir, slug);'), []);
});

test('only scripts/core/agent-pack.js builds an agent file path', () => {
  const offenders = [];
  for (const file of sourceFiles(scriptsDir)) {
    const rel = path.relative(repoRoot, file).split(path.sep).join('/');
    if (rel === THE_PATH_MODULE) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (const n of offendingLines(lines.join('\n'))) offenders.push(`${rel}:${n}: ${lines[n - 1].trim()}`);
  }
  assert.deepEqual(offenders, [],
    `These lines build an agent file path outside ${THE_PATH_MODULE}; use packDir/agentFile/memoryFile there:\n  ${offenders.join('\n  ')}`);
});
