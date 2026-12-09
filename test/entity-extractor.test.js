import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeEntityName,
  normalizeEntityId,
  extractRuleBased,
  parseDelimiterOutput,
  ENTITY_TYPES,
  EXTRACTION_PROMPT,
} from '../scripts/core/entity-extractor.js';

describe('entity-extractor', () => {
  // ---- Name Sanitization ----
  describe('sanitizeEntityName', () => {
    it('strips surrounding quotes', () => {
      assert.equal(sanitizeEntityName('"John Smith"'), 'John Smith');
      assert.equal(sanitizeEntityName("'John Smith'"), 'John Smith');
    });

    it('title-cases names', () => {
      assert.equal(sanitizeEntityName('john smith'), 'John Smith');
      assert.equal(sanitizeEntityName('JOHN SMITH'), 'John Smith');
    });

    it('collapses whitespace', () => {
      assert.equal(sanitizeEntityName('  John   Smith  '), 'John Smith');
    });

    it('truncates to 256 chars', () => {
      const long = 'A'.repeat(300);
      assert.equal(sanitizeEntityName(long).length, 256);
    });

    it('returns empty string for empty input', () => {
      assert.equal(sanitizeEntityName(''), '');
      assert.equal(sanitizeEntityName(null), '');
      assert.equal(sanitizeEntityName(undefined), '');
    });
  });

  describe('normalizeEntityId', () => {
    it('lowercases and replaces non-alphanumeric with underscore', () => {
      assert.equal(normalizeEntityId('Dr. Eli Example'), 'dr_eli_example');
    });

    it('strips leading/trailing underscores', () => {
      assert.equal(normalizeEntityId('  Hello World  '), 'hello_world');
    });

    it('collapses multiple underscores', () => {
      assert.equal(normalizeEntityId('foo---bar___baz'), 'foo_bar_baz');
    });
  });

  // ---- Rule-Based Extraction ----
  describe('extractRuleBased', () => {
    const contacts = [
      { Name: 'Steven J. Doe', Role: 'Board Member', Relationship: 'ORG' },
      { Name: 'George Roe', Role: 'Board Member', Relationship: 'ORG' },
    ];

    it('extracts document entity from source path', () => {
      const result = extractRuleBased('Some text', 'knowledge/health/brain-health.md', contacts);
      const docEntity = result.entities.find(e => e.entity_type === 'document');
      assert.ok(docEntity, 'should have a document entity');
      assert.equal(docEntity.entity_name, 'knowledge/health/brain-health.md');
    });

    it('extracts topic entities from directory path', () => {
      const result = extractRuleBased('Some text', 'knowledge/health/brain-health.md', contacts);
      const topics = result.entities.filter(e => e.entity_type === 'topic');
      const topicNames = topics.map(e => e.entity_name);
      assert.ok(topicNames.includes('Health'), 'should extract health topic from path');
    });

    it('extracts heading entities', () => {
      const text = '## Brain Health Protocol\nSome content here\n### Supplements\nMore content';
      const result = extractRuleBased(text, 'test.md', []);
      const topics = result.entities.filter(e => e.entity_type === 'topic');
      const names = topics.map(e => e.entity_name);
      assert.ok(names.includes('Brain Health Protocol'), 'should extract h2 heading');
      assert.ok(names.includes('Supplements'), 'should extract h3 heading');
    });

    it('extracts contact names as person entities', () => {
      const text = 'Meeting with Steven J. Doe about the budget.';
      const result = extractRuleBased(text, 'daily/2026-04-01.md', contacts);
      const people = result.entities.filter(e => e.entity_type === 'person');
      const names = people.map(e => e.entity_name);
      assert.ok(names.includes('Steven J. Doe'), 'should find contact name in text');
    });

    it('extracts capitalized multi-word names as person entities', () => {
      const text = 'I met with Alex Rodriguez at the conference.';
      const result = extractRuleBased(text, 'test.md', []);
      const people = result.entities.filter(e => e.entity_type === 'person');
      const names = people.map(e => e.entity_name);
      assert.ok(names.includes('Alex Rodriguez'), 'should extract capitalized name');
    });

    it('filters out common false-positive names', () => {
      const text = 'The United States has a New York office. In Summary, we need to act.';
      const result = extractRuleBased(text, 'test.md', []);
      const people = result.entities.filter(e => e.entity_type === 'person');
      const names = people.map(e => e.entity_name);
      assert.ok(!names.includes('United States'), 'should filter out common phrase');
      assert.ok(!names.includes('New York'), 'should filter out location');
      assert.ok(!names.includes('In Summary'), 'should filter out transition phrase');
    });

    it('extracts markdown link references as relationships', () => {
      const text = 'See [brain health](knowledge/health/brain-health.md) for details.';
      const result = extractRuleBased(text, 'core.md', []);
      const refs = result.relationships.filter(r => r.keywords.includes('references'));
      assert.ok(refs.length > 0, 'should create a references relationship');
      assert.equal(refs[0].source_entity, 'core.md');
    });

    it('creates co-occurrence relationships between entities in the same chunk', () => {
      const text = '## Health Protocol\nSteven J. Doe discussed the plan.';
      const result = extractRuleBased(text, 'test.md', contacts);
      const coOccur = result.relationships.filter(r => r.keywords.includes('co_occurs'));
      assert.ok(coOccur.length > 0, 'should create co-occurrence edges');
    });

    it('creates subtopic_of relationships from directory nesting', () => {
      const result = extractRuleBased('text', 'knowledge/health/brain-health.md', []);
      const subtopic = result.relationships.filter(r => r.keywords.includes('subtopic_of'));
      assert.ok(subtopic.length > 0, 'should create subtopic relationships');
    });

    it('returns empty arrays for empty text', () => {
      const result = extractRuleBased('', 'test.md', []);
      assert.ok(Array.isArray(result.entities));
      assert.ok(Array.isArray(result.relationships));
    });

    it('deduplicates entities by normalized id', () => {
      const text = 'Steven J. Doe said hello. Then Steven J. Doe said goodbye.';
      const result = extractRuleBased(text, 'test.md', contacts);
      const people = result.entities.filter(e => e.entity_name === 'Steven J. Doe');
      assert.equal(people.length, 1, 'should not duplicate same entity');
      assert.ok(people[0].mention_count >= 2, 'should count mentions');
    });
  });

  // ---- LLM Delimiter Output Parsing ----
  describe('parseDelimiterOutput', () => {
    it('parses entity lines', () => {
      const output = '("entity"<|#|>John Smith<|#|>Person<|#|>A software engineer)<|COMPLETE|>';
      const result = parseDelimiterOutput(output);
      assert.equal(result.entities.length, 1);
      assert.equal(result.entities[0].entity_name, 'John Smith');
      assert.equal(result.entities[0].entity_type, 'person');
      assert.equal(result.entities[0].description, 'A software engineer');
    });

    it('parses relationship lines', () => {
      const output = '("relationship"<|#|>John Smith<|#|>Acme Corp<|#|>works_at, employed_by<|#|>John works at Acme)<|COMPLETE|>';
      const result = parseDelimiterOutput(output);
      assert.equal(result.relationships.length, 1);
      assert.equal(result.relationships[0].source_entity, 'John Smith');
      assert.equal(result.relationships[0].target_entity, 'Acme Corp');
      assert.equal(result.relationships[0].keywords, 'employed_by, works_at');
      assert.equal(result.relationships[0].description, 'John works at Acme');
    });

    it('handles mixed entities and relationships', () => {
      const output = [
        '("entity"<|#|>John Smith<|#|>Person<|#|>An engineer)',
        '("entity"<|#|>Acme Corp<|#|>Organization<|#|>A tech company)',
        '("relationship"<|#|>John Smith<|#|>Acme Corp<|#|>works_at<|#|>John is employed at Acme)',
      ].join('<|COMPLETE|>');
      const result = parseDelimiterOutput(output);
      assert.equal(result.entities.length, 2);
      assert.equal(result.relationships.length, 1);
    });

    it('skips malformed lines gracefully', () => {
      const output = [
        '("entity"<|#|>John Smith<|#|>Person<|#|>An engineer)',
        'some garbage here',
        '("entity"<|#|>bad line with only two fields)',
        '("relationship"<|#|>A<|#|>B<|#|>related<|#|>They are related)',
      ].join('<|COMPLETE|>');
      const result = parseDelimiterOutput(output);
      assert.equal(result.entities.length, 1, 'should only parse valid entity');
      assert.equal(result.relationships.length, 1, 'should only parse valid relationship');
    });

    it('handles empty input', () => {
      const result = parseDelimiterOutput('');
      assert.deepEqual(result, { entities: [], relationships: [] });
    });

    it('handles input with only whitespace and delimiters', () => {
      const result = parseDelimiterOutput('<|COMPLETE|>  <|COMPLETE|>');
      assert.deepEqual(result, { entities: [], relationships: [] });
    });

    it('normalizes entity types to lowercase', () => {
      const output = '("entity"<|#|>Foo<|#|>PERSON<|#|>desc)<|COMPLETE|>';
      const result = parseDelimiterOutput(output);
      assert.equal(result.entities[0].entity_type, 'person');
    });

    it('sorts relationship keywords alphabetically', () => {
      const output = '("relationship"<|#|>A<|#|>B<|#|>zebra, alpha, middle<|#|>desc)<|COMPLETE|>';
      const result = parseDelimiterOutput(output);
      assert.equal(result.relationships[0].keywords, 'alpha, middle, zebra');
    });
  });

  // ---- Prompt Templates ----
  describe('prompt templates', () => {
    it('EXTRACTION_PROMPT contains entity type placeholder', () => {
      assert.ok(EXTRACTION_PROMPT.includes('{entity_types}'));
      assert.ok(EXTRACTION_PROMPT.includes('{input_text}'));
    });

    it('ENTITY_TYPES has expected defaults', () => {
      assert.ok(ENTITY_TYPES.includes('Person'));
      assert.ok(ENTITY_TYPES.includes('Concept'));
      assert.ok(ENTITY_TYPES.includes('Organization'));
    });
  });
});
