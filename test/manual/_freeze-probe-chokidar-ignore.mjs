/**
 * Empirical probe: does chokidar 5's `ignored` option actually exclude anything
 * the way memory-index-singleton.js#_buildIgnored assumes?
 *
 * Builds a throwaway tree in os.tmpdir(), watches it with the EXACT shape of
 * patterns _buildIgnored produces (an absolute path.join + '**' globs), then
 * writes into each supposedly-ignored location and reports which events arrived.
 *
 * An event from an "ignored" path means the pattern is inert.
 * Writes only under os.tmpdir(). Touches no data root.
 *
 * Usage: node test/manual/_freeze-probe-chokidar-ignore.mjs
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import chokidar from 'chokidar';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chokidar-ignore-'));
const dirs = ['.lancedb', '.lancedb.old-20260729', 'announcements', 'locks', 'plain'];
for (const d of dirs) fs.mkdirSync(path.join(root, d));

// Byte-for-byte the shape memory-index-singleton.js#_buildIgnored returns.
const ignored = [
  path.join(root, '.lancedb'),
  path.join(root, '.lancedb', '**'),
  '**/announcements',
  '**/announcements/**',
  '**/locks',
  '**/locks/**',
  '**/daily_cost.json',
  '**/events.jsonl',
];

const seen = [];
const watcher = chokidar.watch(root, {
  ignored,
  ignoreInitial: true,
  persistent: true,
  awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 250 },
});

watcher.on('add', (p) => seen.push(path.relative(root, p)));
watcher.on('change', (p) => seen.push(path.relative(root, p)));

await new Promise((r) => watcher.once('ready', r));

// How many paths did chokidar actually register a watch on?
const watched = watcher.getWatched();
const registered = Object.keys(watched).map((d) => path.relative(root, d) || '.').sort();

const writes = [
  ['.lancedb/frag.lance', 'ignored: absolute path, no glob'],
  ['.lancedb.old-20260729/frag.lance', 'NOT in ignore list at all'],
  ['announcements/a.md', 'ignored: **/ glob'],
  ['locks/l.json', 'ignored: **/ glob'],
  ['daily_cost.json', 'ignored: **/ glob'],
  ['events.jsonl', 'ignored: **/ glob'],
  ['plain/p.md', 'control: should fire'],
];
for (const [rel] of writes) fs.writeFileSync(path.join(root, rel), 'x');

await new Promise((r) => setTimeout(r, 4000));
await watcher.close();

console.log(`chokidar ${JSON.parse(fs.readFileSync(new URL('../../node_modules/chokidar/package.json', import.meta.url), 'utf8')).version}`);
console.log(`\ndirs chokidar registered a watch on: ${registered.join(', ')}`);
console.log('\nwrite                                  intent                          event?');
for (const [rel, intent] of writes) {
  const fired = seen.some((s) => s.split(path.sep).join('/') === rel);
  console.log(`${rel.padEnd(38)} ${intent.padEnd(31)} ${fired ? 'FIRED  <-- not ignored' : 'silent'}`);
}
fs.rmSync(root, { recursive: true, force: true });
