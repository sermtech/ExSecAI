/**
 * REGRESSION GATE: the full-text (BM25) arms of MemoryIndex must actually run.
 *
 * Measured 2026-09-03 against the live store: all three FTS arms in
 * memory-index.js had been silently dead in production. Each called
 * `table.search(query, '<column>')`, but in @lancedb/lancedb 0.26 the second
 * positional argument of Table.search is the QUERY TYPE ('vector' | 'fts' |
 * 'hybrid' | 'auto'), not the column. Passing a column name there sends the
 * call down the vector path, which throws "No embedding functions are defined
 * in the table" -- and a blanket `catch {}` at each site swallowed it. So
 * `search()` and `graphSearch()` were vector-only, while the architecture doc
 * advertised hybrid vector + full-text with RRF.
 *
 * Two classes of test here:
 *   1. Stub-based contract tests -- deterministic, fast, guard the call
 *      signature and the error discipline directly.
 *   2. Real LanceDB integration tests -- prove the arm works against an actual
 *      table, and that search() can find a token only BM25 can match.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { MemoryIndex, ftsSearch } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

function makeMemoryDir(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-fts-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(memDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return memDir;
}

/**
 * Minimal stand-in for a LanceDB table. Records how search() was called and
 * replays a scripted outcome, so the call signature can be asserted without
 * paying for a real index.
 */
function makeStubTable({ searchImpl, indices = [] }) {
  const calls = [];
  return {
    calls,
    listIndices: async () => indices,
    search(...args) {
      calls.push(args);
      const rows = searchImpl ? searchImpl(...args) : [];
      return {
        limit() { return this; },
        toArray: async () => {
          if (rows instanceof Error) throw rows;
          return rows;
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Contract tests
// ---------------------------------------------------------------------------

test('ftsSearch calls Table.search with the fts query type and the column', async () => {
  const table = makeStubTable({ searchImpl: () => [{ text: 'hit' }] });

  const rows = await ftsSearch(table, 'invoice ZQX7741', 'text', 5);

  assert.deepStrictEqual(rows, [{ text: 'hit' }]);
  assert.strictEqual(table.calls.length, 1, 'search must be called exactly once');
  assert.deepStrictEqual(
    table.calls[0],
    ['invoice ZQX7741', 'fts', 'text'],
    'the column belongs in the THIRD argument; the second is the query type. '
    + 'Passing the column second is the 2026-09-03 production bug this gate exists to catch.',
  );
});

test('ftsSearch returns empty when the column genuinely has no FTS index yet', async () => {
  // Real, checkable state: between createTable and the first createIndex there
  // is no FTS index, and an empty result is the correct answer.
  const table = makeStubTable({
    searchImpl: () => new Error('No embedding functions are defined in the table'),
    indices: [],
  });

  const rows = await ftsSearch(table, 'anything', 'text', 5);

  assert.deepStrictEqual(rows, [], 'missing FTS index must degrade to an empty arm');
});

test('ftsSearch rethrows when an FTS index EXISTS but the call still failed', async () => {
  // This is the shape of the production bug: the index was present and healthy,
  // the call itself was malformed. Swallowing it is what hid the defect for
  // weeks, so it must now surface.
  const boom = new Error('No embedding functions are defined in the table');
  const table = makeStubTable({
    searchImpl: () => boom,
    indices: [{ name: 'text_idx', indexType: 'FTS', columns: ['text'] }],
  });

  await assert.rejects(
    () => ftsSearch(table, 'anything', 'text', 5),
    /No embedding functions/,
    'a failure against a healthy FTS index must propagate, not degrade silently',
  );
});

test('ftsSearch rethrows when listIndices itself is unreadable', async () => {
  const boom = new Error('search exploded');
  const table = {
    listIndices: async () => { throw new Error('table unreadable'); },
    search() {
      return { limit() { return this; }, toArray: async () => { throw boom; } };
    },
  };

  await assert.rejects(() => ftsSearch(table, 'q', 'text', 5), /search exploded/);
});

// ---------------------------------------------------------------------------
// 2. Real LanceDB integration
// ---------------------------------------------------------------------------

const RARE = 'ZQX7741';

test('ftsSearch finds an exact rare token against a real LanceDB table', async () => {
  const memDir = makeMemoryDir({
    'a.md': 'the kettle boils water for tea in the small kitchen by the window\n',
    'b.md': 'a bicycle needs its chain oiled every few hundred miles of riding\n',
    'target.md': `reference ${RARE} was filed with the quarterly paperwork\n`,
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  const rows = await ftsSearch(idx.table, RARE, 'text', 5);

  assert.ok(rows.length > 0, 'BM25 must match a unique literal token');
  assert.ok(
    rows.some(r => r.source === 'target.md'),
    `expected target.md among FTS hits, got ${JSON.stringify(rows.map(r => r.source))}`,
  );

  idx.close();
});

/**
 * search() must actually CONSULT the full-text arm against a real table.
 *
 * An end-to-end "only BM25 can find this" assertion was tried first and
 * rejected as an unreliable instrument: MiniLM tokenises 'ZQX7741' into
 * subwords, so the vector arm ranked the target chunk 4th of 78 on a corpus
 * where the token appeared exactly once, buried mid-document. A rare literal
 * token is therefore NOT semantically null to this embedder, and any such test
 * would have passed while the FTS arm stayed dead. Asserting the call itself is
 * the honest discriminator; the preceding test proves the arm returns real rows.
 */
test('search() consults the FTS arm with the correct signature', async () => {
  const memDir = makeMemoryDir({
    'a.md': 'the kettle boils water for tea in the small kitchen by the window\n',
    'b.md': 'a bicycle needs its chain oiled every few hundred miles of riding\n',
    'target.md': `reference ${RARE} was filed with the quarterly paperwork\n`,
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  const realSearch = idx.table.search.bind(idx.table);
  const calls = [];
  idx.table.search = (...args) => { calls.push(args); return realSearch(...args); };

  await idx.search(RARE, 6);

  assert.strictEqual(calls.length, 1, 'search() must invoke the full-text arm exactly once');
  assert.deepStrictEqual(
    calls[0],
    [RARE, 'fts', 'text'],
    'search() passed the column as the query type -- the 2026-09-03 production bug',
  );

  idx.close();
});
