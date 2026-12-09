import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeEntities,
  mergeRelationships,
  normalizeEdgeKey,
} from '../scripts/core/entity-resolver.js';

describe('entity-resolver', () => {
  describe('normalizeEdgeKey', () => {
    it('sorts entity pair alphabetically', () => {
      assert.equal(normalizeEdgeKey('Zebra', 'Alpha'), 'alpha||zebra');
    });

    it('lowercases both sides', () => {
      assert.equal(normalizeEdgeKey('John Smith', 'Acme Corp'), 'acme corp||john smith');
    });

    it('is consistent regardless of input order', () => {
      assert.equal(
        normalizeEdgeKey('A', 'B'),
        normalizeEdgeKey('B', 'A')
      );
    });
  });

  describe('mergeEntities', () => {
    it('merges entities with the same entity_id', () => {
      const entities = [
        { entity_id: 'john_smith', entity_name: 'John Smith', entity_type: 'person', description: 'An engineer', sources: ['a.md'], mention_count: 1, extraction_method: 'rule' },
        { entity_id: 'john_smith', entity_name: 'John Smith', entity_type: 'person', description: 'A great engineer', sources: ['b.md'], mention_count: 2, extraction_method: 'rule' },
      ];
      const merged = mergeEntities(entities);
      assert.equal(merged.length, 1);
      assert.equal(merged[0].entity_id, 'john_smith');
      assert.equal(merged[0].mention_count, 3);
      assert.ok(merged[0].sources.includes('a.md'));
      assert.ok(merged[0].sources.includes('b.md'));
    });

    it('uses Counter-vote for entity_type (most common wins)', () => {
      const entities = [
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'person', description: 'd1', sources: ['a.md'], mention_count: 1, extraction_method: 'rule' },
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'concept', description: 'd2', sources: ['b.md'], mention_count: 1, extraction_method: 'rule' },
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'concept', description: 'd3', sources: ['c.md'], mention_count: 1, extraction_method: 'rule' },
      ];
      const merged = mergeEntities(entities);
      assert.equal(merged[0].entity_type, 'concept');
    });

    it('accumulates descriptions with <SEP> delimiter', () => {
      const entities = [
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'person', description: 'desc1', sources: ['a.md'], mention_count: 1, extraction_method: 'rule' },
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'person', description: 'desc2', sources: ['b.md'], mention_count: 1, extraction_method: 'rule' },
      ];
      const merged = mergeEntities(entities);
      assert.ok(merged[0].description.includes('desc1'));
      assert.ok(merged[0].description.includes('desc2'));
      assert.ok(merged[0].description.includes('<SEP>'));
    });

    it('deduplicates identical descriptions', () => {
      const entities = [
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'person', description: 'same desc', sources: ['a.md'], mention_count: 1, extraction_method: 'rule' },
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'person', description: 'same desc', sources: ['b.md'], mention_count: 1, extraction_method: 'rule' },
      ];
      const merged = mergeEntities(entities);
      assert.equal(merged[0].description, 'same desc');
    });

    it('skips empty descriptions', () => {
      const entities = [
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'person', description: 'real desc', sources: ['a.md'], mention_count: 1, extraction_method: 'rule' },
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'person', description: '', sources: ['b.md'], mention_count: 1, extraction_method: 'rule' },
      ];
      const merged = mergeEntities(entities);
      assert.equal(merged[0].description, 'real desc');
    });

    it('promotes extraction_method to llm if any extraction is llm', () => {
      const entities = [
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'person', description: 'd1', sources: ['a.md'], mention_count: 1, extraction_method: 'rule' },
        { entity_id: 'foo', entity_name: 'Foo', entity_type: 'person', description: 'd2', sources: ['b.md'], mention_count: 1, extraction_method: 'llm' },
      ];
      const merged = mergeEntities(entities);
      assert.equal(merged[0].extraction_method, 'llm');
    });

    it('returns entities with distinct IDs unchanged', () => {
      const entities = [
        { entity_id: 'a', entity_name: 'A', entity_type: 'person', description: 'd', sources: ['x.md'], mention_count: 1, extraction_method: 'rule' },
        { entity_id: 'b', entity_name: 'B', entity_type: 'concept', description: 'd', sources: ['y.md'], mention_count: 1, extraction_method: 'rule' },
      ];
      const merged = mergeEntities(entities);
      assert.equal(merged.length, 2);
    });

    it('handles empty input', () => {
      assert.deepEqual(mergeEntities([]), []);
    });

    it('flags needsSummarization when descriptions >= 8', () => {
      const entities = [];
      for (let i = 0; i < 10; i++) {
        entities.push({
          entity_id: 'foo', entity_name: 'Foo', entity_type: 'person',
          description: `unique desc ${i}`, sources: [`${i}.md`], mention_count: 1, extraction_method: 'rule',
        });
      }
      const merged = mergeEntities(entities);
      assert.equal(merged[0]._needsSummarization, true);
    });
  });

  describe('mergeRelationships', () => {
    it('merges relationships with the same normalized edge key', () => {
      const rels = [
        { source_entity: 'A', target_entity: 'B', keywords: 'works_at', description: 'd1', weight: 1.0, source_file: 'x.md', extraction_method: 'rule' },
        { source_entity: 'B', target_entity: 'A', keywords: 'employed_by', description: 'd2', weight: 2.0, source_file: 'y.md', extraction_method: 'rule' },
      ];
      const merged = mergeRelationships(rels);
      assert.equal(merged.length, 1);
      assert.equal(merged[0].weight, 3.0);
    });

    it('unions keywords alphabetically', () => {
      const rels = [
        { source_entity: 'A', target_entity: 'B', keywords: 'zebra, alpha', description: 'd1', weight: 1, source_file: 'x.md', extraction_method: 'rule' },
        { source_entity: 'A', target_entity: 'B', keywords: 'middle, alpha', description: 'd2', weight: 1, source_file: 'y.md', extraction_method: 'rule' },
      ];
      const merged = mergeRelationships(rels);
      assert.equal(merged[0].keywords, 'alpha, middle, zebra');
    });

    it('unions source files', () => {
      const rels = [
        { source_entity: 'A', target_entity: 'B', keywords: 'k', description: 'd1', weight: 1, source_file: 'x.md', extraction_method: 'rule' },
        { source_entity: 'A', target_entity: 'B', keywords: 'k', description: 'd2', weight: 1, source_file: 'y.md', extraction_method: 'rule' },
      ];
      const merged = mergeRelationships(rels);
      const sources = JSON.parse(merged[0].source_file);
      assert.ok(sources.includes('x.md'));
      assert.ok(sources.includes('y.md'));
    });

    it('accumulates descriptions with <SEP>', () => {
      const rels = [
        { source_entity: 'A', target_entity: 'B', keywords: 'k', description: 'first', weight: 1, source_file: 'x.md', extraction_method: 'rule' },
        { source_entity: 'A', target_entity: 'B', keywords: 'k', description: 'second', weight: 1, source_file: 'y.md', extraction_method: 'rule' },
      ];
      const merged = mergeRelationships(rels);
      assert.ok(merged[0].description.includes('first'));
      assert.ok(merged[0].description.includes('second'));
    });

    it('handles empty input', () => {
      assert.deepEqual(mergeRelationships([]), []);
    });
  });
});
