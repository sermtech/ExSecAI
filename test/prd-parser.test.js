import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrd, parseMarkdownSections, countStories } from '../scripts/dashboard/server/lib/prd-parser.js';

// ---------------------------------------------------------------------------
// parsePrd
// ---------------------------------------------------------------------------

describe('parsePrd', () => {
  it('extracts stories from PRD markdown', () => {
    const content = [
      '# PRD: My Project',
      '',
      '### US-001: Setup project [Priority: 1]',
      '- [x] Init repo',
      '- [x] Add dependencies',
      '',
      '### US-002: Build feature [Priority: 2]',
      '- [ ] Design UI',
      '- [x] Implement logic',
    ].join('\n');

    const stories = parsePrd(content);
    assert.equal(stories.length, 2);
    assert.equal(stories[0].id, 'US-001');
    assert.equal(stories[0].title, 'Setup project');
    assert.equal(stories[0].priority, 1);
    assert.equal(stories[0].complete, true);
    assert.equal(stories[0].checkboxes.length, 2);

    assert.equal(stories[1].id, 'US-002');
    assert.equal(stories[1].complete, false);
  });

  it('returns empty array for content without stories', () => {
    const stories = parsePrd('# Just a heading\nSome text.');
    assert.deepEqual(stories, []);
  });

  it('defaults priority to 99 when not specified', () => {
    const content = '### US-010: No priority story\n- [ ] Something\n';
    const stories = parsePrd(content);
    assert.equal(stories.length, 1);
    assert.equal(stories[0].priority, 99);
  });

  it('handles CRLF line endings (Windows files)', () => {
    // CRLF ending: indexOf("\n### ") still finds "\r\n### " correctly because
    // "\r\n### " contains "\n### " as a substring -- no data loss.
    const content = '## User Stories\r\n### US-1: Foo\r\n- [ ] do thing\r\n';
    const stories = parsePrd(content);
    assert.equal(stories.length, 1, 'should parse 1 story with CRLF');
    assert.equal(stories[0].id, 'US-1');
    assert.equal(stories[0].checkboxes.length, 1);
    assert.equal(stories[0].checkboxes[0].text, 'do thing');
  });

  it('scopes checkboxes correctly with CRLF multi-story PRD', () => {
    const content = '### US-1: First\r\n- [ ] task 1a\r\n- [x] task 1b\r\n### US-2: Second\r\n- [x] task 2\r\n';
    const stories = parsePrd(content);
    assert.equal(stories.length, 2);
    assert.equal(stories[0].checkboxes.length, 2, 'story 1 should have 2 checkboxes');
    assert.equal(stories[1].checkboxes.length, 1, 'story 2 should have 1 checkbox');
    assert.equal(stories[0].complete, false);
    assert.equal(stories[1].complete, true);
  });

  it('marks story complete only when all checkboxes are checked', () => {
    const done = '### US-100: Done\n- [x] A\n- [x] B\n';
    const partial = '### US-101: Partial\n- [x] A\n- [ ] B\n';
    assert.equal(parsePrd(done)[0].complete, true);
    assert.equal(parsePrd(partial)[0].complete, false);
  });

  it('story with no checkboxes is not complete', () => {
    const content = '### US-200: Empty\nSome description only.\n';
    const stories = parsePrd(content);
    assert.equal(stories.length, 1);
    assert.equal(stories[0].complete, false);
    assert.equal(stories[0].checkboxes.length, 0);
  });
});

// ---------------------------------------------------------------------------
// parseMarkdownSections
// ---------------------------------------------------------------------------

describe('parseMarkdownSections', () => {
  it('splits content into named sections', () => {
    const content = '## Overview\nSome overview text.\n\n## Goals\nGoal content here.\n';
    const sections = parseMarkdownSections(content);
    assert.ok(sections['Overview'], 'Overview section should exist');
    assert.ok(sections['Goals'], 'Goals section should exist');
    assert.ok(sections['Overview'].includes('Some overview text.'));
    assert.ok(sections['Goals'].includes('Goal content here.'));
  });

  it('returns empty object for content with no ## sections', () => {
    const sections = parseMarkdownSections('# Title\nJust text.\n');
    assert.deepEqual(sections, {});
  });

  it('does not split on ## inside code blocks', () => {
    const content = '## Real Section\nSome text.\n\n```\n## fake section\ncode here\n```\n\n## Another Real\nMore.\n';
    const sections = parseMarkdownSections(content);
    assert.ok(sections['Real Section'], 'Real Section should exist');
    assert.ok(sections['Another Real'], 'Another Real should exist');
    assert.ok(!sections['fake section'], 'fake section inside code block should not appear');
    // The code block content should be preserved inside the section that contains it
    assert.ok(sections['Real Section'].includes('## fake section'), 'code block ## should be restored in output');
  });
});

// ---------------------------------------------------------------------------
// countStories
// ---------------------------------------------------------------------------

describe('countStories', () => {
  it('counts total and done stories', () => {
    const content = [
      '### US-001: Done story',
      '- [x] All done',
      '',
      '### US-002: Not done',
      '- [ ] Pending',
      '',
      '### US-003: Also done',
      '- [x] Complete',
    ].join('\n');

    const result = countStories(content);
    assert.equal(result.storiesTotal, 3);
    assert.equal(result.storiesDone, 2);
  });

  it('returns zeros for empty content', () => {
    const result = countStories('No stories here.');
    assert.equal(result.storiesTotal, 0);
    assert.equal(result.storiesDone, 0);
  });
});
