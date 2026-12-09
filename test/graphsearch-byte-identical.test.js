/**
 * BYTE-IDENTICAL GATE (Temporal KG Phase 1, Increment 1).
 *
 * The whole temporal-edge design rests on one invariant: when `asOf` is omitted,
 * `graphSearch` behaves exactly as it did before temporal edges existed. This
 * test captures graphSearch's BEHAVIOR (which entities/edges are selected and in
 * what order) on a fixed corpus with NO superseded edges and NO asOf, and asserts
 * it stays stable. It must be GREEN today (pre-feature) and after EVERY later
 * increment.
 *
 * Why a behavioral fingerprint, not deep-equal: later increments legitimately add
 * '' temporal fields (valid_from/valid_to/superseded_by) to the relationship
 * output shape, so a strict full-object deep-equal would fail on purely additive
 * fields. The fingerprint projects to entity_ids (ordered) + relationship keys
 * (ordered) -- the selection + ordering that must NOT drift.
 *
 * Uses the real LanceDB-backed MemoryIndex + real embed worker (minutes).
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { MemoryIndex } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

function makeMemoryDir(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-byteid-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(memDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return memDir;
}

// A small fixed corpus that reliably yields both entities and co-occurrence
// edges (a topic heading + capitalized person names -> topic<->person and
// person<->person edges; topic<->topic co-occurrence is intentionally skipped
// by the extractor). No supersession anywhere.
const CORPUS = {
  'team.md':
    '## Team Roster\n\n' +
    'Alice Johnson reports to Bob Smith on the platform team.\n' +
    'Carol White also works with Alice Johnson on the platform team.\n',
  'project.md':
    '## Platform Project\n\n' +
    'Bob Smith leads the platform project with Carol White.\n',
};

const QUERY = 'platform team roster';

// Project graphSearch output down to selection + ordering (drops additive
// temporal fields, weights, descriptions -- anything a later increment may add).
function fingerprint(res) {
  return {
    entities: res.entities.map(e => e.entity_id),
    relationships: res.relationships.map(
      r => `${r.source || r.source_entity}||${r.target || r.target_entity}`
    ),
  };
}

test('graphSearch is deterministic and byte-stable when asOf is omitted', async () => {
  const memDir = makeMemoryDir(CORPUS);
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  const modes = ['local', 'global', 'hybrid'];
  const observed = {};
  for (const mode of modes) {
    // Determinism: three calls in one process must produce identical output.
    const f1 = fingerprint(await idx.graphSearch(QUERY, { mode }));
    const f2 = fingerprint(await idx.graphSearch(QUERY, { mode }));
    const f3 = fingerprint(await idx.graphSearch(QUERY, { mode }));
    assert.deepStrictEqual(f1, f2, `${mode}: call 1 vs 2 must match (determinism)`);
    assert.deepStrictEqual(f2, f3, `${mode}: call 2 vs 3 must match (determinism)`);
    observed[mode] = f1;
  }

  // Baseline lock -- confirmed stable across fresh process runs. Every later
  // increment must keep these fingerprints unchanged (that is the whole
  // "additive when asOf omitted" invariant). If the embed model, the chunker
  // or the corpus changes, re-capture deliberately.
  //
  // RE-CAPTURED 2026-09-03. The previous baseline was recorded while all three
  // FTS arms of MemoryIndex were silently dead (they passed the column as
  // Table.search's second argument, which is the query type), so graphSearch
  // was vector-only. This gate therefore LOCKED IN the bug: it stayed green
  // across every change precisely because the broken arm contributed nothing.
  // The current values come from a working vector + BM25 fusion, over the
  // heading-aware chunker landed the same day. A gate is only as good as the
  // machine that produced its expected values -- re-derive, do not trust.
  const BASELINE = {
    local: {
      entities: ['team_roster', 'team_roster_alice_johnson', 'bob_smith', 'carol_white', 'team_md', 'alice_johnson', 'platform_project', 'platform_project_bob_smith', 'project_md'],
      relationships: ['carol_white||team_roster', 'team_roster||team_roster_alice_johnson', 'bob_smith||team_roster', 'alice_johnson||team_roster', 'carol_white||team_roster_alice_johnson', 'bob_smith||team_roster_alice_johnson', 'alice_johnson||team_roster_alice_johnson', 'bob_smith||carol_white', 'alice_johnson||bob_smith', 'alice_johnson||carol_white', 'carol_white||platform_project', 'platform_project||platform_project_bob_smith', 'carol_white||platform_project_bob_smith'],
    },
    global: {
      entities: ['bob_smith', 'team_roster', 'team_roster_alice_johnson', 'platform_project', 'platform_project_bob_smith', 'carol_white', 'alice_johnson'],
      relationships: ['bob_smith||team_roster', 'team_roster||team_roster_alice_johnson', 'platform_project||platform_project_bob_smith', 'carol_white||team_roster', 'alice_johnson||team_roster', 'carol_white||platform_project', 'carol_white||platform_project_bob_smith', 'bob_smith||team_roster_alice_johnson', 'carol_white||team_roster_alice_johnson', 'alice_johnson||team_roster_alice_johnson', 'bob_smith||carol_white', 'alice_johnson||carol_white', 'alice_johnson||bob_smith'],
    },
    hybrid: {
      entities: ['team_roster', 'bob_smith', 'team_roster_alice_johnson', 'carol_white', 'team_md', 'platform_project', 'platform_project_bob_smith', 'alice_johnson', 'project_md'],
      relationships: ['carol_white||team_roster', 'bob_smith||team_roster', 'team_roster||team_roster_alice_johnson', 'platform_project||platform_project_bob_smith', 'alice_johnson||team_roster', 'carol_white||team_roster_alice_johnson', 'carol_white||platform_project', 'bob_smith||team_roster_alice_johnson', 'carol_white||platform_project_bob_smith', 'alice_johnson||team_roster_alice_johnson', 'bob_smith||carol_white', 'alice_johnson||bob_smith', 'alice_johnson||carol_white'],
    },
  };
  assert.deepStrictEqual(observed, BASELINE, 'graphSearch output drifted from the pre-feature baseline');

  idx.close();
});
