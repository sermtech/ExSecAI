/**
 * The curated arm: the user's authoritative profile files must ALWAYS be
 * candidates in memory search.
 *
 * Measured 2026-09-03 over the real 620-file corpus, before this existed:
 * "what is my role and where do I work" did not surface `core.md` in the top
 * 200 of EITHER the vector or the full-text arm. Four 100 KB transcripts
 * outrank a 9 KB profile on any general query. That is a RECALL failure, which
 * is why the fix is an extra ranked list rather than a score multiplier on the
 * existing ones.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { MemoryIndex, memoryIndexDbPath } from '../scripts/core/memory-index.js';
import { CURATED_SOURCES } from '../scripts/core/memory-file-scanner.js';
import { rrfFuse } from '../scripts/core/rrf.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

test('rrfFuse without weights is byte-identical to the unweighted fusion', () => {
  const a = [{ id: 'x' }, { id: 'y' }];
  const b = [{ id: 'y' }, { id: 'z' }];
  const plain = rrfFuse([a, b], r => r.id, 5);
  const ones = rrfFuse([a, b], r => r.id, 5, [1, 1]);
  assert.deepStrictEqual(
    plain.map(f => [f.record.id, f.score]),
    ones.map(f => [f.record.id, f.score]),
    'omitting weights must behave exactly as weight 1 for every list',
  );
  // A missing weight entry also defaults to 1.
  const partial = rrfFuse([a, b], r => r.id, 5, [1]);
  assert.deepStrictEqual(partial.map(f => f.record.id), plain.map(f => f.record.id));
});

test('rrfFuse weights scale a list contribution', () => {
  const main = [{ id: 'popular' }];
  const privileged = [{ id: 'curated' }];
  // Unweighted the two tie, and insertion order puts `popular` first.
  const tied = rrfFuse([main, privileged], r => r.id, 5);
  assert.strictEqual(tied[0].record.id, 'popular');
  // Weighted, the privileged list wins.
  const weighted = rrfFuse([main, privileged], r => r.id, 5, [1, 2.5]);
  assert.strictEqual(weighted[0].record.id, 'curated');
});

test('life-goals.md is retired from the curated set (agents own their goals, owner 2026-11-17)', () => {
  assert.ok(!CURATED_SOURCES.includes('life-goals.md'));
  assert.deepEqual(CURATED_SOURCES, ['core.md', 'SOUL.md', 'APP-MAP.md']);
});

test('CURATED_SOURCES stays small -- every entry costs every query', () => {
  assert.ok(CURATED_SOURCES.length > 0, 'the curated set must not be empty');
  assert.ok(
    CURATED_SOURCES.length <= 6,
    `curated set has grown to ${CURATED_SOURCES.length}; each entry is injected `
    + 'into the candidate set of EVERY search, so growth here degrades topical recall',
  );
});

/**
 * A chunk-schema bump must re-chunk without paying for a graph rebuild.
 *
 * Re-chunking invalidates chunks, not entities. On the real corpus the graph
 * rebuild is ~23k extra embeddings and was still running after 45 minutes, so
 * forcing it on every chunker change would make migrations unshippable.
 */
test('a stale chunk schema re-chunks but keeps an existing knowledge graph', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-schema-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  fs.writeFileSync(path.join(memDir, 'team.md'),
    '## Team Roster\n\nAlice Johnson reports to Bob Smith on the platform team.\n');

  const first = new MemoryIndex(memDir);
  await first.sync();
  const entitiesBefore = (await first.getAllEntities()).length;
  assert.ok(entitiesBefore > 0, 'the first sync must build a graph to preserve');
  first.close();

  // Simulate an older store: rewrite the persisted schema marker.
  const cachePath = path.join(memoryIndexDbPath(memDir), 'hash-cache.json');
  const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  cache.__chunkSchema = 0;
  fs.writeFileSync(cachePath, JSON.stringify(cache), 'utf8');

  const second = new MemoryIndex(memDir);
  assert.strictEqual(second._chunkSchemaStale, true, 'the stale marker must be detected');
  await second.sync();

  assert.strictEqual(second._chunkSchemaStale, false, 'the flag must clear after migrating');
  assert.strictEqual(
    JSON.parse(fs.readFileSync(cachePath, 'utf8')).__chunkSchema,
    2,
    'the new schema version must be persisted',
  );
  assert.strictEqual(
    (await second.getAllEntities()).length,
    entitiesBefore,
    'the existing knowledge graph must survive a chunk-schema migration',
  );
  assert.ok((await second.search('platform team', 3)).length > 0, 'chunks must be searchable again');

  second.close();
});

test('search() surfaces the profile file that the ordinary arms bury', async () => {
  // A corpus shaped like the real one: many long documents on one theme, plus
  // a short profile. Without the curated arm the profile loses every general
  // query to the bulk of the transcripts.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-curated-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });

  const topics = [
    'kettle descaling', 'bicycle chain maintenance', 'sourdough starter feeding',
    'gutter cleaning', 'replacing a light switch', 'pruning tomato plants',
    'sharpening kitchen knives', 'storing winter tyres', 'wiring a doorbell',
    'grouting bathroom tiles', 'bleeding a radiator', 'repotting a monstera',
  ];
  topics.forEach((t, i) => {
    const body = Array.from({ length: 14 }, (_, j) =>
      `paragraph ${j} on ${t}: the work rewards patience, and the role of the person `
      + 'doing it matters less than the preparation they put in beforehand.').join('\n');
    fs.writeFileSync(path.join(memDir, `note-${i}.md`), `notes on ${t}\n\n${body}\n`);
  });
  fs.writeFileSync(
    path.join(memDir, 'core.md'),
    '# User Profile: Owner Example\n\n'
    + '## User Identity\n\n'
    + '- Role: Senior Professor, Riverside Community Church\n'
    + '- Location: America/New_York\n',
  );

  const idx = new MemoryIndex(memDir);
  await idx.sync();

  const sources = (await idx.search('what is my role and where do I work', 6))
    .map(r => r.source);
  assert.ok(
    sources.includes('core.md'),
    `the profile must be reachable; got ${JSON.stringify(sources)}`,
  );

  idx.close();
});
