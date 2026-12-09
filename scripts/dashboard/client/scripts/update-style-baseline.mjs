/**
 * Rewrites scripts/style-baseline.json from the current tree.
 *
 * Run it after MIGRATING legacy styles (the ratchet demands the baseline fall
 * with them). Raising a count is the rare exception and the commit message
 * must justify it.
 *
 *   node scripts/dashboard/client/scripts/update-style-baseline.mjs [file ...]
 */
import fs from 'node:fs';
import { scanStyle, serializeBaseline, totals, BASELINE_PATH, CATEGORIES } from './style-scan.mjs';

// Optional file arguments (relative to the client folder or the repo root):
// update ONLY those files' entries and keep every other entry as it is, so one
// change can record its own falls while another change is still in flight.
const only = process.argv.slice(2).map((f) => f.split('\\').join('/').replace(/^scripts\/dashboard\/client\//, ''));
const scanned = scanStyle();
let before = {};
if (fs.existsSync(BASELINE_PATH)) before = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
let next = scanned;
if (only.length) {
  next = { ...before };
  for (const file of only) {
    if (scanned[file]) next[file] = scanned[file];
    else delete next[file];
  }
}
fs.writeFileSync(BASELINE_PATH, serializeBaseline(next));

const a = totals(before);
const b = totals(next);
console.log(`style baseline: ${Object.keys(before).length} -> ${Object.keys(next).length} files`);
for (const c of CATEGORIES) console.log(`  ${c}: ${a[c]} -> ${b[c]}`);
for (const file of new Set([...Object.keys(before), ...Object.keys(next)])) {
  for (const c of CATEGORIES) {
    const x = before[file]?.[c] || 0;
    const y = next[file]?.[c] || 0;
    if (x !== y) console.log(`  ${file} [${c}]: ${x} -> ${y}`);
  }
}
