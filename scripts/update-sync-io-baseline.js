/**
 * Rewrites test/fixtures/sync-io-baseline.json from the current tree.
 *
 * Run it after REMOVING sync calls (the ratchet demands the baseline fall with
 * them). Raising a count is the rare exception -- boot-only, crash-path or
 * CLI-only code -- and the commit message must justify it.
 *
 *   node scripts/update-sync-io-baseline.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSyncIo, serializeBaseline, BASELINE_PATH } from './sync-io-scan.js';
import { exitOnHelp } from './core/cli-help.js';

exitOnHelp(`usage: node scripts/update-sync-io-baseline.js   (rewrites ${BASELINE_PATH} from the tree)`);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(repoRoot, BASELINE_PATH);
const next = scanSyncIo(repoRoot);

let before = {};
if (fs.existsSync(target)) before = JSON.parse(fs.readFileSync(target, 'utf8'));

fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, serializeBaseline(next));

const total = (o) => Object.values(o).reduce((a, b) => a + b, 0);
console.log(`baseline: ${Object.keys(before).length} files / ${total(before)} calls -> ${Object.keys(next).length} files / ${total(next)} calls`);
for (const file of new Set([...Object.keys(before), ...Object.keys(next)])) {
  const a = before[file] || 0;
  const b = next[file] || 0;
  if (a !== b) console.log(`  ${file}: ${a} -> ${b}`);
}
