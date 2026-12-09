/**
 * BUILD-26: /api/ralph-loops and /grouped were 8.9 s / 16.7 s cold. A page load
 * starts FOUR listings at once (the ralph-loops and ralph-loops-grouped topics,
 * GET / and GET /grouped), each a full walk of every loop's files (1,255 fs
 * operations on a copy of the live 159 pointers: a stat before every read).
 * Now: one listing in flight; callers that arrive during it share ONE follow-up
 * listing that starts after they arrived (never a result read before their
 * call); and one fs operation per path.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RalphLoopService } from '../scripts/dashboard/server/lib/ralph-loop-service.js';

function fixture(n = 6) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-coalesce-'));
  const configDir = path.join(root, 'CONFIG');
  const pointers = path.join(configDir, 'ralph-loops');
  fs.mkdirSync(pointers, { recursive: true });
  const prdPaths = [];
  for (let i = 0; i < n; i++) {
    const id = `loop${i}`;
    const dir = path.join(root, 'RALPH', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(pointers, `${id}.json`), JSON.stringify({ id, directory: dir }));
    fs.writeFileSync(path.join(dir, 'ralph-loop.json'), JSON.stringify({ id, name: id, directory: dir, mode: 'prd', createdAt: `2026-10-0${i + 1}T00:00:00Z` }));
    fs.writeFileSync(path.join(dir, 'prd.md'), '### US-001: a\n- [ ] todo\n');
    prdPaths.push(path.join(dir, 'prd.md'));
  }
  return { root, configDir, pointers, prdPaths };
}

/** Count fs.promises calls while `fn` runs. */
async function counting(fn, onRead = () => {}) {
  const counts = { stat: 0, readFile: 0, readdir: 0 };
  const saved = {};
  for (const k of Object.keys(counts)) {
    saved[k] = fs.promises[k];
    fs.promises[k] = async (...args) => {
      counts[k]++;
      const out = await saved[k].apply(fs.promises, args);
      if (k === 'readFile') onRead(String(args[0]));
      return out;
    };
  }
  try {
    return { result: await fn(), counts };
  } finally {
    for (const k of Object.keys(saved)) fs.promises[k] = saved[k];
  }
}

test('four concurrent listings walk the loops at most twice and each caller gets its own copy', async () => {
  const { root, configDir } = fixture();
  const svc = new RalphLoopService(configDir, root);
  const expected = svc.listLoops();
  const { result, counts } = await counting(() => Promise.all([1, 2, 3, 4].map(() => svc.listLoopsAsync())));
  for (const r of result) assert.deepEqual(r, expected);
  assert.ok(counts.readdir <= 2, `pointer dir listed ${counts.readdir} times`);
  result[0][0].name = 'mutated by one caller';
  assert.notEqual(result[1][0].name, 'mutated by one caller', 'callers do not share objects');
});

test('a caller arriving during a listing never gets a result read before its call', async () => {
  const { root, configDir, prdPaths } = fixture();
  const svc = new RalphLoopService(configDir, root);
  let late = null;
  await counting(async () => {
    const first = svc.listLoopsAsync();
    await first;
    return late;
  }, (p) => {
    // The first listing has just READ loop0's PRD: change it, then ask again.
    if (late || path.resolve(p) !== path.resolve(prdPaths[0])) return;
    fs.writeFileSync(prdPaths[0], '### US-001: a\n- [x] done\n');
    late = svc.listLoopsAsync();
  });
  const seen = (await late).find(l => l.id === 'loop0');
  assert.equal(seen.storiesDone, 1, 'the late caller sees the PRD as it was when it asked');
});

test('one fs operation per path: no stat before a read', async () => {
  const { root, configDir } = fixture();
  const svc = new RalphLoopService(configDir, root);
  const { counts } = await counting(() => svc.listLoopsAsync());
  // Per loop: pointer, directory, ralph-loop.json, prd.md, ralph-loop.log (missing).
  assert.ok(counts.stat + counts.readFile <= 6 * 5, JSON.stringify(counts));
});
