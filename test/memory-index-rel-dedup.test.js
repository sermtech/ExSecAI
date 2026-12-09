import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dedupRelationshipRecords, dedupEntityRecords } from '../scripts/core/memory-index.js';

describe('dedupRelationshipRecords', () => {
  it('returns one row per (source_entity, target_entity) pair', () => {
    const records = [
      { source_entity: 'a', target_entity: 'b', description: 'first' },
      { source_entity: 'a', target_entity: 'b', description: 'second' },
    ];
    const out = dedupRelationshipRecords(records);
    assert.equal(out.length, 1);
  });

  it('keeps the last occurrence (last-wins upsert semantics)', () => {
    const records = [
      { source_entity: 'a', target_entity: 'b', description: 'stale', weight: 1 },
      { source_entity: 'a', target_entity: 'b', description: 'fresh', weight: 9 },
    ];
    const out = dedupRelationshipRecords(records);
    assert.equal(out.length, 1);
    assert.equal(out[0].description, 'fresh');
    assert.equal(out[0].weight, 9);
  });

  it('treats different pairs as distinct and preserves stable order', () => {
    const records = [
      { source_entity: 'a', target_entity: 'b', description: 'ab' },
      { source_entity: 'c', target_entity: 'd', description: 'cd' },
      { source_entity: 'a', target_entity: 'b', description: 'ab2' },
      { source_entity: 'e', target_entity: 'f', description: 'ef' },
    ];
    const out = dedupRelationshipRecords(records);
    assert.equal(out.length, 3);
    // Order follows the position of each key's FIRST appearance.
    assert.deepEqual(out.map(r => `${r.source_entity}|${r.target_entity}`), ['a|b', 'c|d', 'e|f']);
    // Last-wins payload for the duplicated key.
    assert.equal(out[0].description, 'ab2');
  });

  it('does not collapse directed pairs (a,b) and (b,a)', () => {
    const records = [
      { source_entity: 'a', target_entity: 'b', description: 'forward' },
      { source_entity: 'b', target_entity: 'a', description: 'reverse' },
    ];
    const out = dedupRelationshipRecords(records);
    assert.equal(out.length, 2);
  });

  it('matches the real-world key that triggered the bug', () => {
    const records = [
      { source_entity: 'revenue_escape_velocity', target_entity: 'year_master', description: 'one' },
      { source_entity: 'revenue_escape_velocity', target_entity: 'year_master', description: 'two' },
    ];
    const out = dedupRelationshipRecords(records);
    assert.equal(out.length, 1);
    assert.equal(out[0].description, 'two');
  });

  it('handles empty input', () => {
    assert.deepEqual(dedupRelationshipRecords([]), []);
  });
});

describe('dedupEntityRecords', () => {
  it('returns one row per entity_id, last-wins', () => {
    const records = [
      { entity_id: 'x', description: 'old', mention_count: 1 },
      { entity_id: 'y', description: 'y' },
      { entity_id: 'x', description: 'new', mention_count: 5 },
    ];
    const out = dedupEntityRecords(records);
    assert.equal(out.length, 2);
    assert.deepEqual(out.map(r => r.entity_id), ['x', 'y']);
    assert.equal(out[0].description, 'new');
    assert.equal(out[0].mention_count, 5);
  });
});
