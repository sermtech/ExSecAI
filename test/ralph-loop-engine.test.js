import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';

// Import from the TS source via tsx loader
const mod = await import('../scripts/ralph/ralph.ts');
const { parsePrd, findNextStory, formatPrdSummary, isAllComplete, finalizeStory, initProgressFile } = mod;

const SAMPLE_PRD = [
  '# PRD: Test Feature',
  '',
  '## Stories',
  '',
  '### US-001: First Story [Priority: 1]',
  'Description of first story.',
  '',
  '**Acceptance Criteria:**',
  '- [ ] Criterion A',
  '- [ ] Criterion B',
  '- [x] Criterion C',
  '',
  '---',
  '',
  '### US-002: Second Story [Priority: 2]',
  'Description of second story.',
  '',
  '**Acceptance Criteria:**',
  '- [x] Criterion D',
  '- [x] Criterion E',
  '',
  '---',
  '',
  '### US-003: Third Story [Priority: 3]',
  'Description of third story.',
  '',
  '**Acceptance Criteria:**',
  '- [ ] Criterion F',
  '',
  '---',
].join('\n');

describe('ralph-loop-engine', () => {

  describe('parsePrd', () => {
    it('parses stories with checkboxes from markdown', () => {
      const stories = parsePrd(SAMPLE_PRD);
      assert.equal(stories.length, 3);
      assert.equal(stories[0].id, 'US-001');
      assert.equal(stories[0].title, 'First Story');
      assert.equal(stories[0].priority, 1);
      assert.equal(stories[0].checkboxes.length, 3);
      assert.equal(stories[0].complete, false); // not all checked
    });

    it('marks story as complete when all checkboxes checked', () => {
      const stories = parsePrd(SAMPLE_PRD);
      assert.equal(stories[1].id, 'US-002');
      assert.equal(stories[1].complete, true); // all checked
    });

    it('returns empty array for empty content', () => {
      const stories = parsePrd('# No stories here\nJust text.');
      assert.equal(stories.length, 0);
    });
  });

  describe('findNextStory', () => {
    it('returns lowest-priority incomplete story', () => {
      const stories = parsePrd(SAMPLE_PRD);
      const next = findNextStory(stories);
      assert.equal(next.id, 'US-001'); // Priority 1, incomplete
    });

    it('returns null when all stories are complete', () => {
      const allDone = '### US-001: Done [Priority: 1]\n- [x] Done\n';
      const stories = parsePrd(allDone);
      const next = findNextStory(stories);
      assert.equal(next, null);
    });
  });

  describe('isAllComplete', () => {
    it('returns false when incomplete stories exist', () => {
      const stories = parsePrd(SAMPLE_PRD);
      assert.equal(isAllComplete(stories), false);
    });

    it('returns true when all stories are complete', () => {
      const allDone = '### US-001: Done [Priority: 1]\n- [x] A\n- [x] B\n';
      const stories = parsePrd(allDone);
      assert.equal(isAllComplete(stories), true);
    });
  });

  describe('formatPrdSummary', () => {
    it('shows progress count and per-story status', () => {
      const stories = parsePrd(SAMPLE_PRD);
      const summary = formatPrdSummary(stories);
      assert.ok(summary.includes('1/3 stories complete'));
      assert.ok(summary.includes('[DONE] US-002'));
      assert.ok(summary.includes('[TODO] US-001'));
    });
  });

  describe('initProgressFile', () => {
    let tmpDir;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-test-'));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('creates progress file with codebase patterns section', () => {
      const filePath = path.join(tmpDir, 'progress.md');
      initProgressFile(filePath);
      const content = fs.readFileSync(filePath, 'utf-8');
      assert.ok(content.includes('# Ralph Progress Log'));
      assert.ok(content.includes('## Codebase Patterns'));
    });

    it('does not overwrite existing progress file', () => {
      const filePath = path.join(tmpDir, 'progress.md');
      fs.writeFileSync(filePath, 'existing content', 'utf-8');
      initProgressFile(filePath);
      const content = fs.readFileSync(filePath, 'utf-8');
      assert.equal(content, 'existing content');
    });
  });

  describe('buildPrompt with steering', () => {
    let tmpDir;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-steering-'));
      // Create minimal PRD
      fs.writeFileSync(path.join(tmpDir, 'prd.md'), [
        '### US-001: Test [Priority: 1]',
        '- [ ] Do thing',
      ].join('\n'), 'utf-8');
      // Create minimal prompt template
      fs.writeFileSync(path.join(tmpDir, 'PROMPT.md'), [
        'Iteration {{ITERATION}} of {{MAX_ITERATIONS}}',
        '{{STEERING}}',
        '{{SUMMARY}}',
        'Next: {{NEXT_STORY}}',
        '{{PRD}}',
        '{{PROGRESS}}',
      ].join('\n'), 'utf-8');
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('includes steering content when steering.md exists', () => {
      fs.writeFileSync(
        path.join(tmpDir, 'steering.md'),
        'CRITICAL: Fix the login bug before continuing with stories.',
        'utf-8'
      );
      const config = {
        prdPath: path.join(tmpDir, 'prd.md'),
        promptPath: path.join(tmpDir, 'PROMPT.md'),
        progressPath: path.join(tmpDir, 'progress.md'),
        maxIterations: 10,
        completionSignal: '<promise>COMPLETE</promise>',
      };
      const prompt = mod.buildPrompt(config, 1);
      assert.ok(prompt.includes('CRITICAL: Fix the login bug'));
    });

    it('replaces {{STEERING}} with empty section when no steering.md', () => {
      const config = {
        prdPath: path.join(tmpDir, 'prd.md'),
        promptPath: path.join(tmpDir, 'PROMPT.md'),
        progressPath: path.join(tmpDir, 'progress.md'),
        maxIterations: 10,
        completionSignal: '<promise>COMPLETE</promise>',
      };
      const prompt = mod.buildPrompt(config, 1);
      assert.ok(!prompt.includes('{{STEERING}}'));
    });
  });

  describe('buildPrompt with guardrails', () => {
    let tmpDir;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-guardrails-'));
      fs.writeFileSync(path.join(tmpDir, 'prd.md'), [
        '### US-001: Test [Priority: 1]',
        '- [ ] Do thing',
      ].join('\n'), 'utf-8');
      fs.writeFileSync(path.join(tmpDir, 'PROMPT.md'), [
        'Iteration {{ITERATION}}',
        '{{GUARDRAILS}}',
        '{{STEERING}}',
        '{{SUMMARY}}',
        'Next: {{NEXT_STORY}}',
        '{{PRD}}',
        '{{PROGRESS}}',
      ].join('\n'), 'utf-8');
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('includes guardrails content when guardrails.md exists', () => {
      fs.writeFileSync(
        path.join(tmpDir, 'guardrails.md'),
        '- Never import from src/legacy -- use src/v2 instead (iter 3)',
        'utf-8'
      );
      const config = {
        prdPath: path.join(tmpDir, 'prd.md'),
        promptPath: path.join(tmpDir, 'PROMPT.md'),
        progressPath: path.join(tmpDir, 'progress.md'),
        maxIterations: 10,
        completionSignal: '<promise>COMPLETE</promise>',
      };
      const prompt = mod.buildPrompt(config, 1);
      assert.ok(prompt.includes('Never import from src/legacy'));
    });

    it('replaces {{GUARDRAILS}} with empty when no guardrails.md', () => {
      const config = {
        prdPath: path.join(tmpDir, 'prd.md'),
        promptPath: path.join(tmpDir, 'PROMPT.md'),
        progressPath: path.join(tmpDir, 'progress.md'),
        maxIterations: 10,
        completionSignal: '<promise>COMPLETE</promise>',
      };
      const prompt = mod.buildPrompt(config, 1);
      assert.ok(!prompt.includes('{{GUARDRAILS}}'));
    });
  });

  describe('story failure tracking', () => {
    let tmpDir;
    let storyState;

    beforeEach(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-strikes-'));
      storyState = await import('../scripts/ralph/ralph-state.ts');
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('loads empty state when no state file exists', () => {
      const statePath = path.join(tmpDir, 'ralph-state.json');
      const state = storyState.loadStoryState(statePath);
      assert.deepEqual(state, {});
    });

    it('records a failure for a story', () => {
      const statePath = path.join(tmpDir, 'ralph-state.json');
      storyState.recordFailure(statePath, 'US-001', 5);
      const state = storyState.loadStoryState(statePath);
      assert.equal(state['US-001'].failures, 1);
      assert.deepEqual(state['US-001'].failedIterations, [5]);
    });

    it('increments failures on repeated calls', () => {
      const statePath = path.join(tmpDir, 'ralph-state.json');
      storyState.recordFailure(statePath, 'US-001', 1);
      storyState.recordFailure(statePath, 'US-001', 2);
      storyState.recordFailure(statePath, 'US-001', 3);
      const state = storyState.loadStoryState(statePath);
      assert.equal(state['US-001'].failures, 3);
    });

    it('marks story as blocked after 3 failures', () => {
      const statePath = path.join(tmpDir, 'ralph-state.json');
      storyState.recordFailure(statePath, 'US-001', 1);
      storyState.recordFailure(statePath, 'US-001', 2);
      storyState.recordFailure(statePath, 'US-001', 3);
      assert.equal(storyState.isBlocked(statePath, 'US-001'), true);
      assert.equal(storyState.isBlocked(statePath, 'US-002'), false);
    });

    it('resets failures when story succeeds', () => {
      const statePath = path.join(tmpDir, 'ralph-state.json');
      storyState.recordFailure(statePath, 'US-001', 1);
      storyState.recordFailure(statePath, 'US-001', 2);
      storyState.recordSuccess(statePath, 'US-001');
      const state = storyState.loadStoryState(statePath);
      assert.equal(state['US-001'].failures, 0);
    });

    it('getBlockedStories returns only blocked story IDs', () => {
      const statePath = path.join(tmpDir, 'ralph-state.json');
      for (let i = 1; i <= 3; i++) storyState.recordFailure(statePath, 'US-001', i);
      storyState.recordFailure(statePath, 'US-002', 4);
      const blocked = storyState.getBlockedStories(statePath);
      assert.deepEqual(blocked, ['US-001']);
    });
  });

  describe('findNextStory with blocked stories', () => {
    let tmpDir;
    let storyState;

    beforeEach(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-skip-'));
      storyState = await import('../scripts/ralph/ralph-state.ts');
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('skips blocked stories', () => {
      const statePath = path.join(tmpDir, 'ralph-state.json');
      for (let i = 1; i <= 3; i++) storyState.recordFailure(statePath, 'US-001', i);

      const stories = parsePrd([
        '### US-001: Blocked Story [Priority: 1]',
        '- [ ] Something',
        '### US-002: Available Story [Priority: 2]',
        '- [ ] Something else',
      ].join('\n'));

      const next = findNextStory(stories, statePath);
      assert.equal(next.id, 'US-002');
    });

    it('returns null when all incomplete stories are blocked', () => {
      const statePath = path.join(tmpDir, 'ralph-state.json');
      for (let i = 1; i <= 3; i++) storyState.recordFailure(statePath, 'US-001', i);

      const stories = parsePrd([
        '### US-001: Only Story [Priority: 1]',
        '- [ ] Something',
        '### US-002: Done Story [Priority: 2]',
        '- [x] Already done',
      ].join('\n'));

      const next = findNextStory(stories, statePath);
      assert.equal(next, null);
    });
  });

  describe('detectStaleStories', () => {
    it('detects story with mixed checkboxes as potentially stale', () => {
      const prd = [
        '### US-001: Partial Story [Priority: 1]',
        '- [x] First step done',
        '- [ ] Second step not done',
        '- [ ] Third step not done',
      ].join('\n');
      const stories = parsePrd(prd);
      const stale = mod.detectStaleStories(stories);
      assert.equal(stale.length, 1);
      assert.equal(stale[0].id, 'US-001');
    });

    it('does not flag fully complete stories', () => {
      const prd = [
        '### US-001: Done [Priority: 1]',
        '- [x] All done',
      ].join('\n');
      const stories = parsePrd(prd);
      const stale = mod.detectStaleStories(stories);
      assert.equal(stale.length, 0);
    });

    it('does not flag fully unchecked stories', () => {
      const prd = [
        '### US-001: Fresh [Priority: 1]',
        '- [ ] Not started A',
        '- [ ] Not started B',
      ].join('\n');
      const stories = parsePrd(prd);
      const stale = mod.detectStaleStories(stories);
      assert.equal(stale.length, 0);
    });
  });

  describe('initProgressFile enhanced', () => {
    let tmpDir;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-patterns-'));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('creates progress file with detailed codebase patterns instructions', () => {
      const filePath = path.join(tmpDir, 'progress.md');
      initProgressFile(filePath);
      const content = fs.readFileSync(filePath, 'utf-8');
      assert.ok(content.includes('## Codebase Patterns'));
      assert.ok(content.includes('reusable'));
    });
  });

  describe('parsePrd with review field', () => {
    it('parses Review: llm-judge from story section', () => {
      const prd = [
        '### US-001: Design Review [Priority: 1]',
        'Make the landing page visually appealing.',
        '',
        'Review: llm-judge',
        '',
        '**Acceptance Criteria:**',
        '- [ ] Page renders without errors',
        '- [ ] Visual design is cohesive',
      ].join('\n');
      const stories = parsePrd(prd);
      assert.equal(stories[0].review, 'llm-judge');
    });

    it('defaults to no review when field absent', () => {
      const prd = [
        '### US-001: Normal Story [Priority: 1]',
        '- [ ] Do thing',
      ].join('\n');
      const stories = parsePrd(prd);
      assert.equal(stories[0].review, undefined);
    });
  });

});
