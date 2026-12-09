/**
 * READ-ONLY probe: time each app_index reader against a data root, and report
 * how long the Node event loop was blocked while each ran.
 *
 * Usage: node --import tsx/esm test/manual/_freeze-probe-appindex.mjs <dataRoot>
 * Writes nothing. Diagnostic only.
 */
import { KIND_NAMES } from '../../scripts/supervisor/app-index.js';
import { listEntities } from '../../scripts/supervisor/app-index.js';

const root = process.argv[2];
if (!root) throw new Error('usage: _freeze-probe-appindex.mjs <dataRoot>');

// Event-loop lag sampler: a 50ms interval that reports how late it actually fired.
let maxLag = 0;
let last = Date.now();
const sampler = setInterval(() => {
  const now = Date.now();
  const lag = now - last - 50;
  if (lag > maxLag) maxLag = lag;
  last = now;
}, 50);

console.log(`root=${root}`);
for (const kind of KIND_NAMES) {
  maxLag = 0;
  last = Date.now();
  const t0 = Date.now();
  let out;
  try {
    out = listEntities(root, kind, { limit: 40 });
  } catch (e) {
    console.log(`${kind.padEnd(11)} THREW after ${Date.now() - t0}ms: ${e.message}`);
    continue;
  }
  const ms = Date.now() - t0;
  // Give the sampler one tick to record the block that just ended.
  await new Promise(r => setTimeout(r, 60));
  console.log(`${kind.padEnd(11)} ${String(ms).padStart(7)}ms  total=${out.total}  loopBlocked=${maxLag}ms${out.error ? '  error=' + out.error : ''}`);
}
clearInterval(sampler);
