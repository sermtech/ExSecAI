import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  generateReflectionPrompt,
  generateChatReflectionPrompt,
  generateLiveAssistReflectionPrompt,
  parseSelfScore,
  updateInsightScore,
  parseInsights,
  pruneInsights,
} from '../scripts/supervisor/self-evolution.js';

// -- Helpers --

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'se-test-'));
}

function writeInsightsFile(memoryDir, content) {
  const dir = path.join(memoryDir, 'evolution');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'insights.md'), content);
}

function readInsightsFile(memoryDir) {
  return fs.readFileSync(path.join(memoryDir, 'evolution', 'insights.md'), 'utf8');
}

// Fixed reference clock for age-based pruning so the SAMPLE_INSIGHTS dates
// (2026-01-15 / 2026-03-01 / 2026-04-01) always fall on the intended side of
// the maxAgeDays cutoff regardless of the real wall clock. With maxAgeDays=60
// the cutoff is 2026-03-02: only the 2026-01-15 insight is expired.
const PRUNE_NOW = new Date('2026-05-01T00:00:00Z');

const SAMPLE_INSIGHTS = `## Pattern: Always verify file exists before reading
- ID: ins_1712000001
- Date: 2026-03-01
- Context: file-processing-task
- Score: 3
- Uses: 5

Check file existence with fs.existsSync before attempting reads to avoid ENOENT crashes.

## Failure: Timeout on large PDF extraction
- ID: ins_1712000002
- Date: 2026-01-15
- Context: pdf-extraction-task
- Score: -1
- Uses: 1

PDF files over 50MB consistently timeout with the default 30s limit. Need to increase timeout or chunk.

## Skill: Three-step email workflow
- ID: ins_1712000003
- Date: 2026-04-01
- Context: email-automation-task
- Score: 0
- Uses: 0

1. Fetch unread emails 2. Classify by urgency 3. Draft response templates.
`;

// -- Tests --

describe('generateReflectionPrompt', () => {
  it('returns a string containing the task name', () => {
    const prompt = generateReflectionPrompt('my-task', 'Completed', '42.5', '$0.03');
    assert.ok(prompt.includes('my-task'));
    assert.ok(prompt.includes('Completed'));
    assert.ok(prompt.includes('42.5'));
    assert.ok(prompt.includes('$0.03'));
  });

  it('includes an insight ID with ins_ prefix', () => {
    const prompt = generateReflectionPrompt('task', 'Completed', '10', 'N/A');
    assert.match(prompt, /ins_\d+/);
  });

  it('includes the current date', () => {
    const today = new Date().toISOString().slice(0, 10);
    const prompt = generateReflectionPrompt('task', 'Completed', '10', 'N/A');
    assert.ok(prompt.includes(today));
  });

  it('mentions Self-Score instruction', () => {
    const prompt = generateReflectionPrompt('task', 'Completed', '10', 'N/A');
    assert.ok(prompt.includes('Self-Score'));
  });

  it('targets evolution/insights.md', () => {
    const prompt = generateReflectionPrompt('task', 'Completed', '10', 'N/A');
    assert.ok(prompt.includes('evolution/insights.md'));
  });

  it('omits User Learning step by default', () => {
    const prompt = generateReflectionPrompt('task', 'Completed', '10', 'N/A');
    assert.ok(!prompt.includes('User Learning'));
  });

  it('includes User Learning step when flag is true', () => {
    const prompt = generateReflectionPrompt('task', 'Completed', '10', 'N/A', { includeUserLearning: true });
    assert.ok(prompt.includes('User Learning'));
    assert.ok(prompt.includes('knowledge/personal/learnings.md'));
    const today = new Date().toISOString().slice(0, 10);
    assert.ok(prompt.includes(today));
  });
});

describe('generateChatReflectionPrompt', () => {
  it('returns a string with message count and duration', () => {
    const prompt = generateChatReflectionPrompt(5, '120.0');
    assert.ok(prompt.includes('5'));
    assert.ok(prompt.includes('120.0'));
  });

  it('omits User Learning step by default', () => {
    const prompt = generateChatReflectionPrompt(5, '120.0');
    assert.ok(!prompt.includes('User Learning'));
  });

  it('includes User Learning step when flag is true', () => {
    const prompt = generateChatReflectionPrompt(5, '120.0', { includeUserLearning: true });
    assert.ok(prompt.includes('User Learning'));
    assert.ok(prompt.includes('knowledge/personal/learnings.md'));
  });
});

describe('generateLiveAssistReflectionPrompt', () => {
  it('returns a string with chunk count and duration', () => {
    const prompt = generateLiveAssistReflectionPrompt(10, '300.0');
    assert.ok(prompt.includes('10'));
    assert.ok(prompt.includes('300.0'));
  });

  it('omits User Learning step by default', () => {
    const prompt = generateLiveAssistReflectionPrompt(10, '300.0');
    assert.ok(!prompt.includes('User Learning'));
  });

  it('includes User Learning step when flag is true', () => {
    const prompt = generateLiveAssistReflectionPrompt(10, '300.0', { includeUserLearning: true });
    assert.ok(prompt.includes('User Learning'));
    assert.ok(prompt.includes('knowledge/personal/learnings.md'));
  });
});

/**
 * The ralph reflection was REMOVED 2026-08-06. These tests replace the ones that
 * exercised `generateRalphReflectionPrompt` and guard the boundary it violated: a
 * coding loop must not be told to write into the USER's global memory. Its output
 * was discarded by the runner anyway, and 35 `ralph-iteration` entries had
 * accumulated in the live MEMORY/evolution/insights.md, every one Score 0/Uses 0,
 * where no loop can read them.
 *
 * This is a POSTURE, not a wall: an agent with bash can still write any path. The
 * guarantee is only that no ExSecAI code path invites it.
 */
describe('ralph does not reach into global user memory', () => {
  const ralphSrc = fs.readFileSync(
    path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'ralph.ts'), 'utf8');

  it('no longer imports or runs a self-evolution reflection', () => {
    assert.ok(!/generateRalphReflectionPrompt/.test(ralphSrc));
    assert.ok(!/reflect_contexts/.test(ralphSrc),
      'ralph still reads a reflection setting -- that key is gone from the defaults');
  });

  it('self-evolution no longer exports a ralph-specific prompt', async () => {
    const mod = await import('../scripts/supervisor/self-evolution.js');
    assert.equal(mod.generateRalphReflectionPrompt, undefined);
  });

  it('the loop prompt points the agent at its OWN directory for lessons', () => {
    // The replacement channel: a numbered step appending to the loop's own
    // guardrails.md, which is injected into every future prompt.
    const prompt = fs.readFileSync(
      path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'PROMPT.md'), 'utf8');
    assert.match(prompt, /guardrails\.md/);
    assert.match(prompt, /^8\. .*guardrails\.md/m,
      'the guardrail append must be a NUMBERED step -- the passive form measured zero appends');
    assert.doesNotMatch(prompt, /MEMORY\//,
      'the loop prompt must not mention the global memory tree');
  });

  it('the ralph reflect context is gone from the shipped defaults', async () => {
    const { DEFAULT_SETTINGS } = await import('../scripts/core/default-settings.js');
    const contexts = DEFAULT_SETTINGS.self_evolution?.reflect_contexts || {};
    assert.equal('ralph' in contexts, false,
      'a settings key nothing reads is dead config -- the most-repeated defect in this repo');
  });
});

describe('parseSelfScore', () => {
  it('extracts score from "Self-Score: 4"', () => {
    assert.equal(parseSelfScore('Some text\nSelf-Score: 4\nMore text'), 4);
  });

  it('extracts score from "Self-Score: 2/5"', () => {
    assert.equal(parseSelfScore('Self-Score: 2/5'), 2);
  });

  it('is case-insensitive', () => {
    assert.equal(parseSelfScore('self-score: 5'), 5);
  });

  it('returns null for missing score', () => {
    assert.equal(parseSelfScore('No score here'), null);
  });

  it('returns null for score out of range (0)', () => {
    assert.equal(parseSelfScore('Self-Score: 0'), null);
  });

  it('returns null for score out of range (6)', () => {
    assert.equal(parseSelfScore('Self-Score: 6'), null);
  });

  it('returns null for empty/null input', () => {
    assert.equal(parseSelfScore(''), null);
    assert.equal(parseSelfScore(null), null);
  });
});

describe('parseInsights', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = makeTmpDir(); });
  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  it('parses structured insights from file', () => {
    writeInsightsFile(tmpDir, SAMPLE_INSIGHTS);
    const insights = parseInsights(tmpDir);
    assert.equal(insights.length, 3);
    assert.equal(insights[0].id, 'ins_1712000001');
    assert.equal(insights[0].type, 'Pattern');
    assert.equal(insights[0].score, 3);
    assert.equal(insights[0].uses, 5);
    assert.equal(insights[1].id, 'ins_1712000002');
    assert.equal(insights[1].score, -1);
    assert.equal(insights[2].id, 'ins_1712000003');
    assert.equal(insights[2].type, 'Skill');
  });

  it('returns empty array for missing file', () => {
    const insights = parseInsights(tmpDir);
    assert.equal(insights.length, 0);
  });

  it('returns empty array for file with no insights', () => {
    writeInsightsFile(tmpDir, '# Header\nSome text without insights.\n');
    const insights = parseInsights(tmpDir);
    assert.equal(insights.length, 0);
  });
});

describe('updateInsightScore', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = makeTmpDir(); });
  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  it('increments score on upvote', () => {
    writeInsightsFile(tmpDir, SAMPLE_INSIGHTS);
    const result = updateInsightScore(tmpDir, 'ins_1712000001', 1);
    assert.equal(result.found, true);
    assert.equal(result.newScore, 4);
    // Verify Uses also incremented
    const content = readInsightsFile(tmpDir);
    assert.ok(content.includes('- Uses: 6'));
  });

  it('decrements score on downvote', () => {
    writeInsightsFile(tmpDir, SAMPLE_INSIGHTS);
    const result = updateInsightScore(tmpDir, 'ins_1712000002', -1);
    assert.equal(result.found, true);
    assert.equal(result.newScore, -2);
  });

  it('does not increment Uses on downvote', () => {
    writeInsightsFile(tmpDir, SAMPLE_INSIGHTS);
    updateInsightScore(tmpDir, 'ins_1712000002', -1);
    const content = readInsightsFile(tmpDir);
    assert.ok(content.includes('- Uses: 1'));
  });

  it('returns found:false for missing ID', () => {
    writeInsightsFile(tmpDir, SAMPLE_INSIGHTS);
    const result = updateInsightScore(tmpDir, 'ins_9999999999', 1);
    assert.equal(result.found, false);
  });

  it('returns found:false for missing file', () => {
    const result = updateInsightScore(tmpDir, 'ins_1712000001', 1);
    assert.equal(result.found, false);
  });
});

describe('pruneInsights', () => {
  let tmpDir;
  beforeEach(() => { tmpDir = makeTmpDir(); });
  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  it('removes expired insights with score <= 0', () => {
    writeInsightsFile(tmpDir, SAMPLE_INSIGHTS);
    // ins_1712000002 is dated 2026-01-15 with score -1, should be removed with 60-day max age
    const result = pruneInsights(tmpDir, { maxInsights: 50, maxAgeDays: 60, now: PRUNE_NOW });
    assert.equal(result.removed, 1);
    assert.equal(result.remaining, 2);
    const content = readInsightsFile(tmpDir);
    assert.ok(!content.includes('ins_1712000002'));
    assert.ok(content.includes('ins_1712000001'));
    assert.ok(content.includes('ins_1712000003'));
  });

  it('enforces max insights cap', () => {
    writeInsightsFile(tmpDir, SAMPLE_INSIGHTS);
    const result = pruneInsights(tmpDir, { maxInsights: 1, maxAgeDays: 9999 });
    // Should keep only the highest-scored insight (ins_1712000001 with score 3)
    assert.equal(result.remaining, 1);
    const content = readInsightsFile(tmpDir);
    assert.ok(content.includes('ins_1712000001'));
    assert.ok(!content.includes('ins_1712000002'));
    assert.ok(!content.includes('ins_1712000003'));
  });

  it('returns zero removed when nothing to prune', () => {
    writeInsightsFile(tmpDir, SAMPLE_INSIGHTS);
    const result = pruneInsights(tmpDir, { maxInsights: 100, maxAgeDays: 9999 });
    assert.equal(result.removed, 0);
    assert.equal(result.remaining, 3);
  });

  it('handles missing file gracefully', () => {
    const result = pruneInsights(tmpDir);
    assert.equal(result.removed, 0);
    assert.equal(result.remaining, 0);
  });

  it('handles empty file gracefully', () => {
    writeInsightsFile(tmpDir, '');
    const result = pruneInsights(tmpDir);
    assert.equal(result.removed, 0);
    assert.equal(result.remaining, 0);
  });
});
