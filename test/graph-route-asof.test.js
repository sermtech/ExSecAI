/**
 * Temporal KG Phase 1, Increment 9: MemoryPage routes for temporal edges.
 *
 * - GET /api/memory/graph/search threads ?asOf= into graphSearch: an asOf
 *   BEFORE an edge's valid_from hides it (edges are "not yet begun"), while the
 *   default (no asOf) returns it -- proving the passthrough end-to-end.
 * - POST /api/memory/graph/relationship/supersede closes an edge's window
 *   (default search then hides it, include_superseded reveals it), 404s on an
 *   unknown edge, and 400s on missing source/target.
 *
 * Real LanceDB-backed MemoryIndex singleton + real embed worker (minutes). The
 * singleton's getOrCreate() kicks off a BACKGROUND sync and (by default) a file
 * watcher; we disable the watcher via auto_sync=off and force the sync to fully
 * settle before asserting, then shut the singleton down for a clean exit.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import memoryRouter from '../scripts/dashboard/server/routes/content/memory.js';
import { getSharedMemoryIndex, shutdownSharedMemoryIndex, configureMemoryIndexRole } from '../scripts/dashboard/server/lib/memory-index-singleton.js';

// This test plays the dashboard: the writer host. (Any other process is a reader.)
configureMemoryIndexRole('writer-host');

const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-route-'));
const memoryDir = path.join(projectRoot, 'MEMORY');
fs.mkdirSync(memoryDir, { recursive: true });
fs.mkdirSync(path.join(projectRoot, 'CONFIG'), { recursive: true });
// Disable the chokidar watcher so the process exits cleanly and no background
// re-sync races the assertions.
fs.writeFileSync(path.join(projectRoot, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ memory_index: { auto_sync: 'off' } }), 'utf8');
fs.writeFileSync(
  path.join(memoryDir, 'team.md'),
  '## Roster\n\nthe roster follows. Alice Johnson works with Bob Smith on the project.\n',
  'utf8',
);

const app = express();
app.use(express.json());
app.use('/api/memory', memoryRouter(memoryDir));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  // getOrCreate() fires a background sync; wait for it to settle, then run one
  // more full pass so the entities/relationships tables are ready.
  const idx = getSharedMemoryIndex(projectRoot);
  for (let i = 0; i < 600 && idx.syncing; i++) await sleep(100);
  await idx.sync();
});

after(async () => { server.close(); try { await shutdownSharedMemoryIndex(); } catch { /* */ } });

function req(method, urlPath, body) {
  return fetch(`${base()}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const hasAliceBob = (result) => result.relationships.some((r) => {
  const s = r.source || r.source_entity;
  const t = r.target || r.target_entity;
  return (s === 'alice_johnson' && t === 'bob_smith') || (s === 'bob_smith' && t === 'alice_johnson');
});

test('GET /graph/search threads asOf; POST supersede closes the edge window', async () => {
  const q = encodeURIComponent('roster project alice bob');

  // Default (no asOf): the edge is present.
  const now = await (await req('GET', `/api/memory/graph/search?query=${q}&mode=hybrid`)).json();
  assert.ok(hasAliceBob(now), 'edge present by default');

  // asOf far in the past (before valid_from ~= now): edge "not yet begun" -> hidden.
  const past = await (await req('GET', `/api/memory/graph/search?query=${q}&mode=hybrid&asOf=1970-01-01T00:00:00.000Z`)).json();
  assert.ok(!hasAliceBob(past), 'edge hidden at asOf before valid_from (passthrough works)');

  // Supersede the edge.
  const sup = await req('POST', '/api/memory/graph/relationship/supersede', { source: 'alice_johnson', target: 'bob_smith' });
  assert.equal(sup.status, 200);
  assert.equal((await sup.json()).ok, true);

  // Default search now hides it; include_superseded reveals it.
  const afterDefault = await (await req('GET', `/api/memory/graph/search?query=${q}&mode=hybrid`)).json();
  assert.ok(!hasAliceBob(afterDefault), 'superseded edge hidden by default');
  const afterInc = await (await req('GET', `/api/memory/graph/search?query=${q}&mode=hybrid&include_superseded=true`)).json();
  assert.ok(hasAliceBob(afterInc), 'include_superseded reveals the edge');

  // Missing fields -> 400; unknown edge -> 404.
  const missing = await req('POST', '/api/memory/graph/relationship/supersede', { source: 'ghost' });
  assert.equal(missing.status, 400);
  const unknown = await req('POST', '/api/memory/graph/relationship/supersede', { source: 'ghost', target: 'phantom' });
  assert.equal(unknown.status, 404);
});
