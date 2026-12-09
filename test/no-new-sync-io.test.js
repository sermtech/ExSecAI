/**
 * Ratchet: no NEW synchronous fs / child_process call in the dashboard server or
 * core. A sync call on a request path freezes the single main thread (the stall
 * log named eight in October 2026); this makes adding one a red test. Counting
 * rules live in scripts/sync-io-scan.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSyncIo, countSyncCalls, stripNonCode, BASELINE_PATH } from '../scripts/sync-io-scan.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const GUIDANCE = [
  'Use fs/promises on any request path. Synchronous calls are acceptable only at boot,',
  'in the crash path (crash-log.js logFatal) or in CLI-only code. For a legitimate',
  'increase run `node scripts/update-sync-io-baseline.js` and justify it in the commit message.',
].join(' ');

test('no file gains a synchronous fs / child_process call, and none loses one without lowering the baseline', () => {
  const baseline = JSON.parse(fs.readFileSync(path.join(repoRoot, BASELINE_PATH), 'utf8'));
  const current = scanSyncIo(repoRoot);
  const rose = [];
  const fell = [];
  for (const file of new Set([...Object.keys(baseline), ...Object.keys(current)])) {
    const was = baseline[file] || 0;
    const now = current[file] || 0;
    if (now > was) rose.push(`  ${file}: baseline ${was}, now ${now}`);
    else if (now < was) fell.push(`  ${file}: baseline ${was}, now ${now}`);
  }
  assert.equal(rose.length, 0, `Synchronous I/O calls rose:\n${rose.join('\n')}\n${GUIDANCE}`);
  assert.equal(fell.length, 0,
    `Synchronous I/O calls fell below the baseline (good). Lower it so they cannot silently return:\n${fell.join('\n')}\nRun: node scripts/update-sync-io-baseline.js`);
});

test('counter: calls count; comments, strings, regexes and bare imports do not', () => {
  const src = [
    "import { readFileSync } from 'fs';",
    '// fs.readFileSync(x) in a comment',
    '/* execSync( in a block',
    '   comment */',
    "const s = 'writeFileSync(a)';",
    'const t = `statSync(a) ${fs.existsSync(p)}`;',
    'const r = /https?:\\/\\/x/; const u = a / b;',
    'fs.readFileSync(p); readdirSync (d); cp.execFileSync("x");',
  ].join('\n');
  // existsSync inside ${}, readFileSync, readdirSync, execFileSync
  assert.equal(countSyncCalls(src), 4);
  assert.ok(!stripNonCode(src).includes('writeFileSync'));
});
