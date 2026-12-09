/**
 * LIBB-14: `GET /api/memory/graph/search` (MemoryIndex#graphSearch) is semantic,
 * so it ALWAYS returns the nearest entities -- "zzqx" came back as seven
 * "matches". The client can only tell a match from a neighbour if the server
 * says how each entity was found, so every returned entity carries `score`:
 *
 *  - a number: the entity was itself ranked by the query. It is the Reciprocal
 *    Rank Fusion of the meaning (vector) arm and the text (BM25) arm, BEFORE the
 *    recency boost (recency still orders the list; it is not relevance). One arm
 *    alone can give at most 1/(RRF_K + 1) = 1/61; above that, BOTH arms ranked it.
 *  - null: the entity was reached through the graph (a neighbour of a hit, or an
 *    end of a matched relationship), never ranked by the query itself.
 *
 * Uses the real LanceDB-backed MemoryIndex + real embed worker in a temp dir.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { MemoryIndex } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

const SINGLE_ARM_MAX = 1 / 61;

const CORPUS = {
  'team.md':
    '## Team Roster\n\n' +
    'Alice Johnson reports to Bob Smith on the platform team.\n' +
    'Carol White also works with Alice Johnson on the platform team.\n',
  'project.md':
    '## Platform Project\n\n' +
    'Bob Smith leads the platform project with Carol White.\n',
};

let idxPromise;
function index() {
  idxPromise ??= (async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-score-'));
    const memDir = path.join(root, 'MEMORY');
    fs.mkdirSync(memDir, { recursive: true });
    for (const [rel, content] of Object.entries(CORPUS)) fs.writeFileSync(path.join(memDir, rel), content, 'utf8');
    const idx = new MemoryIndex(memDir);
    await idx.sync();
    return idx;
  })();
  return idxPromise;
}

const show = (res) => res.entities.map(e => `${e.entity_id}=${e.score === null ? 'null' : e.score.toFixed(5)}`).join(' ');

for (const mode of ['local', 'global', 'hybrid']) {
  test(`${mode}: every entity carries score (a number when ranked, null when reached through the graph)`, async () => {
    const res = await (await index()).graphSearch('platform team roster', { mode });
    console.log(`[score] ${mode} "platform team roster": ${show(res)}`);
    assert.ok(res.entities.length > 0);
    for (const e of res.entities) {
      assert.ok(e.score === null || (typeof e.score === 'number' && e.score > 0), `${e.entity_id}: ${e.score}`);
    }
  });
}

test('a query both arms rank lands above the single-arm maximum', async () => {
  const res = await (await index()).graphSearch('platform team roster', { mode: 'local' });
  const top = Math.max(...res.entities.map(e => e.score ?? 0));
  assert.ok(top > SINGLE_ARM_MAX, `top ${top} should exceed ${SINGLE_ARM_MAX}`);
});

test('nonsense ("zzqx") is ranked by meaning only, so no entity exceeds the single-arm maximum', async () => {
  const res = await (await index()).graphSearch('zzqx', { mode: 'hybrid' });
  console.log(`[score] hybrid "zzqx": ${show(res)}`);
  assert.ok(res.entities.length > 0, 'semantic search still returns the nearest entities');
  for (const e of res.entities) {
    assert.ok(e.score === null || e.score <= SINGLE_ARM_MAX, `${e.entity_id}: ${e.score}`);
  }
});
