/**
 * The councils list without blocking (docs/plans/2026-10-07-read-model.md,
 * phase 6). `listCouncils` read every council.json and every messages.jsonl
 * synchronously, and the `councils` topic re-ran it for every line a running
 * council appended under COUNCILS/ -- one stall of 13.2 s on 2026-10-07.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listCouncils, listCouncilsAsync } from '../scripts/dashboard/server/lib/council/council-store.js';
import { COUNCILS_WATCH_IGNORED } from '../scripts/dashboard/server/routes/orchestration/councils.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'council-list-'));
  const put = (rel, body) => {
    const p = path.join(root, 'COUNCILS', rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body));
  };
  put('alpha/council.json', { id: 'a1', name: 'Alpha', panel: [1, 2, 3], status: 'running', currentRound: 2, createdAt: '2026-10-02' });
  put('alpha/messages.jsonl', '{"m":1}\n{"m":2}\n');
  put('beta/council.json', { id: 'b1', name: 'Beta', topology: { nodes: [1] }, createdAt: '2026-10-05', workspaceDir: 'E:/W' });
  put('gamma/notes.txt', 'no council.json: not a council');
  put('delta/council.json', '{ broken');
  return root;
}

test('listCouncilsAsync returns exactly what listCouncils returns', async () => {
  const root = fixture();
  const sync = listCouncils(root);
  assert.equal(sync.length, 2);
  assert.deepEqual(await listCouncilsAsync(root), sync);
});

test('no COUNCILS directory is an empty list', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'council-none-'));
  assert.deepEqual(await listCouncilsAsync(root), []);
});

test('a malformed messages line fails the listing, as the sync listing does', async () => {
  const root = fixture();
  fs.appendFileSync(path.join(root, 'COUNCILS', 'alpha', 'messages.jsonl'), 'not json\n');
  assert.throws(() => listCouncils(root));
  await assert.rejects(listCouncilsAsync(root));
});

test('listCouncilsAsync makes no synchronous filesystem call', async () => {
  const root = fixture();
  const names = ['readdirSync', 'existsSync', 'readFileSync', 'statSync'];
  const saved = Object.fromEntries(names.map((n) => [n, fs[n]]));
  let list;
  try {
    for (const n of names) fs[n] = () => { throw new Error(`synchronous ${n} listing councils`); };
    list = await listCouncilsAsync(root);
  } finally {
    for (const n of names) fs[n] = saved[n];
  }
  assert.equal(list.length, 2);
});

test('the councils watcher skips the run log and the event stream, not the files the list reads', () => {
  const ignores = (p) => COUNCILS_WATCH_IGNORED.some((re) => re.test(p));
  assert.ok(ignores('E:/D/COUNCILS/alpha/council.log'));
  assert.ok(ignores('E:/D/COUNCILS/alpha/council-events.jsonl'));
  assert.ok(!ignores('E:/D/COUNCILS/alpha/council.json'));
  assert.ok(!ignores('E:/D/COUNCILS/alpha/messages.jsonl'));
});
