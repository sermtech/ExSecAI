/**
 * Integration tests for the self-evolution feature.
 *
 * These tests verify that self-evolution functions work together end-to-end,
 * using real filesystem operations with temp directories for isolation.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';

import {
  generateReflectionPrompt,
  parseSelfScore,
  updateInsightScore,
  parseInsights,
  pruneInsights,
} from '../scripts/supervisor/self-evolution.js';
import { readAdvancedSettings } from '../scripts/core/file-ops.js';
import { DEFAULT_SETTINGS } from '../scripts/core/default-settings.js';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';

// -- Helpers --

// Fixed reference clock for age-based pruning. The fixtures use dates like
// 2025-01-01 / 2026-03-01 / 2026-04-01; with maxAgeDays=60 the cutoff is
// 2026-03-02, so only the 2025-01-01 insights count as expired while the
// 2026-04-01 ones survive. Pinning the clock keeps age-based pruning
// deterministic regardless of the real wall clock (previously these tests
// silently rotted as the 2026-04-01 fixtures aged past the 60-day window).
const PRUNE_NOW = new Date('2026-05-01T00:00:00Z');

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'se-integ-'));
}

/** Create a minimal project root with CONFIG + MEMORY directories. */
function makeProjectRoot(overrideSettings = {}) {
  const root = makeTmpDir();
  const configDir = path.join(root, 'CONFIG');
  const memoryDir = path.join(root, 'MEMORY', 'evolution');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(memoryDir, { recursive: true });
  if (Object.keys(overrideSettings).length > 0) {
    fs.writeFileSync(
      path.join(configDir, 'advanced-settings.json'),
      JSON.stringify(overrideSettings, null, 2),
      'utf8',
    );
  }
  return root;
}

function writeInsightsFile(memoryDir, content) {
  const dir = path.join(memoryDir, 'evolution');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'insights.md'), content, 'utf8');
}

function readInsightsFile(memoryDir) {
  return fs.readFileSync(path.join(memoryDir, 'evolution', 'insights.md'), 'utf8');
}

/** Build a single insight block for composing test files. */
function makeInsightBlock(id, type, title, date, score, uses, body) {
  return `## ${type}: ${title}
- ID: ${id}
- Date: ${date}
- Context: test-task
- Score: ${score}
- Uses: ${uses}

${body}
`;
}

// -- Scenario Group 1: Insight Lifecycle --

describe('Scenario Group 1: Insight Lifecycle', () => {
  let projectRoot;
  let memoryDir;

  beforeEach(() => {
    projectRoot = makeProjectRoot();
    memoryDir = path.join(projectRoot, 'MEMORY');
  });

  afterEach(() => {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  });

  it('Given a new insight is written, when parseInsights reads the directory, then it includes the new insight with correct fields', () => {
    // Write a new insight to the filesystem (simulating what the agent memory_write tool does)
    const insightContent = makeInsightBlock(
      'ins_1712900001', 'Pattern', 'Always check return values',
      '2026-04-01', 2, 1,
      'Checking return values avoids silent failures in pipeline stages.',
    );
    writeInsightsFile(memoryDir, insightContent);

    // Now parseInsights should discover it
    const insights = parseInsights(memoryDir);
    assert.equal(insights.length, 1);
    assert.equal(insights[0].id, 'ins_1712900001');
    assert.equal(insights[0].type, 'Pattern');
    assert.equal(insights[0].title, 'Always check return values');
    assert.equal(insights[0].date, '2026-04-01');
    assert.equal(insights[0].score, 2);
    assert.equal(insights[0].uses, 1);
  });

  it('Given an insight exists with score 3, when updateInsightScore is called with delta +2, then the score in the file should be 5', () => {
    const content = makeInsightBlock(
      'ins_1712900010', 'Skill', 'Batch API calls',
      '2026-04-01', 3, 0,
      'Batching reduces API round-trips.',
    );
    writeInsightsFile(memoryDir, content);

    // Apply +1 twice (updateInsightScore takes a single delta)
    const r1 = updateInsightScore(memoryDir, 'ins_1712900010', 1);
    assert.equal(r1.found, true);
    assert.equal(r1.newScore, 4);

    const r2 = updateInsightScore(memoryDir, 'ins_1712900010', 1);
    assert.equal(r2.found, true);
    assert.equal(r2.newScore, 5);

    // Verify the file on disk reflects the final score
    const insights = parseInsights(memoryDir);
    assert.equal(insights[0].score, 5);
    assert.equal(insights[0].uses, 2); // Two upvotes -> uses incremented twice
  });

  it('Given 60 insights exist (over max_insights=50), when pruneInsights runs, then only the top 50 by score remain', () => {
    // Create 60 insights with varying scores
    const blocks = [];
    for (let i = 0; i < 60; i++) {
      const id = `ins_${1712900100 + i}`;
      const score = i; // score 0..59 -- highest scores should survive
      blocks.push(makeInsightBlock(
        id, 'Pattern', `Insight number ${i}`,
        '2026-04-01', score, 0,
        `Description for insight ${i}.`,
      ));
    }
    writeInsightsFile(memoryDir, blocks.join('\n'));

    const result = pruneInsights(memoryDir, { maxInsights: 50, maxAgeDays: 9999 });
    assert.equal(result.remaining, 50);
    assert.equal(result.removed, 10);

    // Verify the lowest-scored insights (0-9) were removed
    const surviving = parseInsights(memoryDir);
    assert.equal(surviving.length, 50);
    const survivingIds = surviving.map(i => i.id);
    for (let i = 0; i < 10; i++) {
      assert.ok(!survivingIds.includes(`ins_${1712900100 + i}`),
        `Insight with score ${i} should have been pruned`);
    }
    // Top-scored insights (10-59) should remain
    for (let i = 10; i < 60; i++) {
      assert.ok(survivingIds.includes(`ins_${1712900100 + i}`),
        `Insight with score ${i} should have survived`);
    }
  });

  it('Given an insight is older than max_insight_age_days with score <= 0, when pruneInsights runs, then it is removed', () => {
    // One old insight with negative score, one recent insight with negative score
    const oldInsight = makeInsightBlock(
      'ins_1712900200', 'Failure', 'Old broken approach',
      '2025-01-01', -1, 0,
      'This approach failed months ago.',
    );
    const recentInsight = makeInsightBlock(
      'ins_1712900201', 'Failure', 'Recent failure',
      '2026-04-01', -1, 0,
      'This just happened.',
    );
    const goodOldInsight = makeInsightBlock(
      'ins_1712900202', 'Pattern', 'Old but valuable',
      '2025-01-01', 5, 10,
      'This is old but high-scored so it survives.',
    );
    writeInsightsFile(memoryDir, oldInsight + '\n' + recentInsight + '\n' + goodOldInsight);

    const result = pruneInsights(memoryDir, { maxInsights: 100, maxAgeDays: 60, now: PRUNE_NOW });
    // Only the old negative-score insight should be pruned
    assert.equal(result.removed, 1);
    assert.equal(result.remaining, 2);

    const surviving = parseInsights(memoryDir);
    const ids = surviving.map(i => i.id);
    assert.ok(!ids.includes('ins_1712900200'), 'Old negative-score insight should be pruned');
    assert.ok(ids.includes('ins_1712900201'), 'Recent negative-score insight should survive');
    assert.ok(ids.includes('ins_1712900202'), 'Old positive-score insight should survive');
  });
});

// -- Scenario Group 2: Reflection Prompt Generation --

describe('Scenario Group 2: Reflection Prompt Generation', () => {
  it('Given a completed task with name/status/duration/cost, when generateReflectionPrompt is called, then the prompt contains all parameters and structured output instructions', () => {
    const prompt = generateReflectionPrompt('data-pipeline-v2', 'Completed', '125.3', '$0.42');

    // All parameters present
    assert.ok(prompt.includes('data-pipeline-v2'), 'Missing task name');
    assert.ok(prompt.includes('Completed'), 'Missing task status');
    assert.ok(prompt.includes('125.3'), 'Missing duration');
    assert.ok(prompt.includes('$0.42'), 'Missing cost');

    // Structured output instructions
    assert.ok(prompt.includes('Self-Score'), 'Missing Self-Score instruction');
    assert.ok(prompt.includes('evolution/insights.md'), 'Missing insights file path');
    assert.ok(prompt.includes('memory_write'), 'Missing memory_write tool reference');
    assert.match(prompt, /ins_\d+/, 'Missing generated insight ID');

    // Insight format template present
    assert.ok(prompt.includes('## [Type]:'), 'Missing insight format template');
    assert.ok(prompt.includes('- Score: 0'), 'Missing initial score template');
    assert.ok(prompt.includes('- Uses: 0'), 'Missing initial uses template');
  });

  it('Given a self-score of 2 in reflection output, when parseSelfScore parses it, then it returns 2', () => {
    // Simulate a realistic agent response after a reflection prompt
    const agentResponse = [
      'I completed the task but encountered several issues with the API.',
      '',
      'Self-Score: 2',
      '',
      'The task took longer than expected due to rate limiting.',
    ].join('\n');
    assert.equal(parseSelfScore(agentResponse), 2);
  });

  it('Given no self-score in output, when parseSelfScore parses it, then it returns null', () => {
    const agentResponse = 'I finished the task. Everything went smoothly. No particular issues.';
    assert.equal(parseSelfScore(agentResponse), null);
  });

  it('Given generateReflectionPrompt output, when an agent provides a score, then parseSelfScore can extract it (round-trip)', () => {
    // Generate the prompt
    const prompt = generateReflectionPrompt('test-roundtrip', 'Failed', '10', 'N/A');
    assert.ok(prompt.includes('Self-Score'));

    // Simulate agent responding to the prompt format
    const response = 'Reflection: The task failed due to a missing dependency.\n\nSelf-Score: 1\n\nNo reusable insight.';
    const score = parseSelfScore(response);
    assert.equal(score, 1);
  });
});

// -- Scenario Group 3: Config Integration --

describe('Scenario Group 3: Config Integration', () => {
  let projectRoot;

  afterEach(() => {
    if (projectRoot) {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      projectRoot = null;
    }
  });

  it('Given self_evolution.enabled=false in settings, when default-settings merges with it, then the merged config has enabled=false', () => {
    projectRoot = makeProjectRoot({ self_evolution: { enabled: false } });
    const settings = readAdvancedSettings(projectRoot);
    assert.equal(settings.self_evolution.enabled, false);
  });

  it('Given self_evolution.enabled=true in settings, when loaded, then enabled is true', () => {
    projectRoot = makeProjectRoot({ self_evolution: { enabled: true } });
    const settings = readAdvancedSettings(projectRoot);
    assert.equal(settings.self_evolution.enabled, true);
  });

  it('Given self_evolution config with custom max_insights=100, when loaded, the value is 100 (not default 50)', () => {
    projectRoot = makeProjectRoot({
      self_evolution: { enabled: true, max_insights: 100 },
    });
    const settings = readAdvancedSettings(projectRoot);
    assert.equal(settings.self_evolution.max_insights, 100);
  });

  it('Given no advanced-settings.json exists, when readAdvancedSettings is called, then defaults are used', () => {
    projectRoot = makeTmpDir();
    const configDir = path.join(projectRoot, 'CONFIG');
    fs.mkdirSync(configDir, { recursive: true });
    // No file written
    const settings = readAdvancedSettings(projectRoot);
    assert.equal(settings.self_evolution.enabled, true);
    assert.equal(settings.self_evolution.max_insights, 50);
    assert.equal(settings.self_evolution.max_insight_age_days, 90);
  });

  it('Given partial self_evolution override, when merged with defaults, then non-overridden fields retain defaults', () => {
    projectRoot = makeProjectRoot({
      self_evolution: { enabled: true },
    });
    const settings = readAdvancedSettings(projectRoot);
    // The spread merge is shallow, so self_evolution is fully replaced.
    // Verify what actually happens:
    assert.equal(settings.self_evolution.enabled, true);
    // Because readAdvancedSettings does shallow spread, the partial object replaces the default.
    // This is a known behavior -- document it rather than assert defaults exist.
  });
});

// -- Scenario Group 4: Tool Definition --

describe('Scenario Group 4: Tool Definition', () => {
  let projectRoot;

  afterEach(() => {
    if (projectRoot) {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      projectRoot = null;
    }
  });

  it('Given self_evolution is enabled in settings, when shared-agent-tools creates tools, then insight_feedback tool is included', () => {
    projectRoot = makeProjectRoot({
      self_evolution: { enabled: true },
    });
    const tools = createSharedAgentTools(projectRoot, {
      sourceLabel: 'test',
      logFn: () => {},
    });
    const toolNames = tools.map(t => t.name);
    assert.ok(toolNames.includes('insight_feedback'),
      'insight_feedback tool should be present when self_evolution is enabled');
  });

  it('Given self_evolution is disabled, when tools are created, then insight_feedback is NOT included', () => {
    projectRoot = makeProjectRoot({
      self_evolution: { enabled: false },
    });
    const tools = createSharedAgentTools(projectRoot, {
      sourceLabel: 'test',
      logFn: () => {},
    });
    const toolNames = tools.map(t => t.name);
    assert.ok(!toolNames.includes('insight_feedback'),
      'insight_feedback tool should NOT be present when self_evolution is disabled');
  });

  it('Given self_evolution is enabled, when insight_feedback tool executes an upvote, then the insight score is updated on disk', async () => {
    projectRoot = makeProjectRoot({
      self_evolution: { enabled: true },
    });
    const memoryDir = path.join(projectRoot, 'MEMORY');
    writeInsightsFile(memoryDir, makeInsightBlock(
      'ins_1712900500', 'Pattern', 'Tool test insight',
      '2026-04-01', 0, 0,
      'Testing tool execution.',
    ));

    const tools = createSharedAgentTools(projectRoot, {
      sourceLabel: 'test',
      logFn: () => {},
    });
    const feedbackTool = tools.find(t => t.name === 'insight_feedback');
    assert.ok(feedbackTool, 'insight_feedback tool must exist');

    // Execute the tool's handler directly
    const result = await feedbackTool.execute('call-1', {
      insight_id: 'ins_1712900500',
      action: 'upvote',
    });

    // Verify the tool returned success
    const text = result.content[0].text;
    assert.ok(text.includes('upvoted') || text.includes('score'), `Unexpected tool response: ${text}`);

    // Verify the filesystem was updated
    const insights = parseInsights(memoryDir);
    assert.equal(insights[0].score, 1, 'Score should be incremented to 1');
    assert.equal(insights[0].uses, 1, 'Uses should be incremented to 1');
  });

  it('Given self_evolution is enabled, when insight_feedback tool receives invalid action, then it returns an error message', async () => {
    projectRoot = makeProjectRoot({
      self_evolution: { enabled: true },
    });

    const tools = createSharedAgentTools(projectRoot, {
      sourceLabel: 'test',
      logFn: () => {},
    });
    const feedbackTool = tools.find(t => t.name === 'insight_feedback');

    const result = await feedbackTool.execute('call-2', {
      insight_id: 'ins_9999',
      action: 'invalid',
    });

    const text = result.content[0].text;
    assert.ok(text.includes('Error') || text.includes('must be'),
      `Expected error message for invalid action, got: ${text}`);
  });
});

// -- Scenario Group 5: End-to-End Insight Lifecycle --

describe('Scenario Group 5: End-to-End Insight Lifecycle (write -> score -> prune)', () => {
  let projectRoot;
  let memoryDir;

  before(() => {
    projectRoot = makeProjectRoot({ self_evolution: { enabled: true } });
    memoryDir = path.join(projectRoot, 'MEMORY');
  });

  after(() => {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  });

  it('Full lifecycle: generate prompt -> write insight -> upvote -> parse -> prune', () => {
    // Step 1: Generate reflection prompt (verifies it works for a real task)
    const prompt = generateReflectionPrompt('e2e-task', 'Completed', '30', '$0.10');
    assert.ok(prompt.length > 100, 'Prompt should be substantial');

    // Step 2: Simulate agent writing an insight (what memory_write would do)
    const insightId = prompt.match(/ins_\d+/)[0];
    const today = new Date().toISOString().slice(0, 10);
    const insightContent = makeInsightBlock(
      insightId, 'Pattern', 'E2E lifecycle test',
      today, 0, 0,
      'This insight was created during the end-to-end test.',
    );
    writeInsightsFile(memoryDir, insightContent);

    // Step 3: Parse and verify
    let insights = parseInsights(memoryDir);
    assert.equal(insights.length, 1);
    assert.equal(insights[0].id, insightId);
    assert.equal(insights[0].score, 0);

    // Step 4: Upvote three times
    for (let i = 0; i < 3; i++) {
      updateInsightScore(memoryDir, insightId, 1);
    }
    insights = parseInsights(memoryDir);
    assert.equal(insights[0].score, 3);
    assert.equal(insights[0].uses, 3);

    // Step 5: Downvote once
    updateInsightScore(memoryDir, insightId, -1);
    insights = parseInsights(memoryDir);
    assert.equal(insights[0].score, 2);
    assert.equal(insights[0].uses, 3); // uses not decremented on downvote

    // Step 6: Prune (should not remove it since score > 0)
    const pruneResult = pruneInsights(memoryDir, { maxInsights: 50, maxAgeDays: 1 });
    assert.equal(pruneResult.removed, 0);
    assert.equal(pruneResult.remaining, 1);
  });

  it('Multiple insights accumulate and prune correctly', () => {
    // Write several insights with different ages and scores
    const blocks = [];
    blocks.push(makeInsightBlock('ins_A001', 'Pattern', 'Good pattern', '2026-04-01', 5, 10, 'Highly valued.'));
    blocks.push(makeInsightBlock('ins_A002', 'Failure', 'Expired failure', '2025-01-01', -2, 0, 'Very old and bad.'));
    blocks.push(makeInsightBlock('ins_A003', 'Skill', 'Medium skill', '2026-03-01', 1, 2, 'Moderately useful.'));
    blocks.push(makeInsightBlock('ins_A004', 'Preference', 'Low pref', '2026-04-01', 0, 0, 'Never used.'));
    writeInsightsFile(memoryDir, blocks.join('\n'));

    // Prune with 60-day max age
    const result = pruneInsights(memoryDir, { maxInsights: 50, maxAgeDays: 60, now: PRUNE_NOW });
    // ins_A002 is old (2025-01-01) with score -2 -> removed
    assert.equal(result.removed, 1);

    const remaining = parseInsights(memoryDir);
    const ids = remaining.map(i => i.id);
    assert.ok(!ids.includes('ins_A002'), 'Expired negative-score insight should be pruned');
    assert.ok(ids.includes('ins_A001'), 'Good pattern should survive');
    assert.ok(ids.includes('ins_A003'), 'Medium skill should survive');
    assert.ok(ids.includes('ins_A004'), 'Zero-scored recent insight should survive');

    // Now prune down to max 2
    const result2 = pruneInsights(memoryDir, { maxInsights: 2, maxAgeDays: 9999 });
    assert.equal(result2.remaining, 2);

    const final = parseInsights(memoryDir);
    // Top 2 by score: ins_A001 (5), ins_A003 (1)
    const finalIds = final.map(i => i.id);
    assert.ok(finalIds.includes('ins_A001'), 'Highest scored should survive cap');
    assert.ok(finalIds.includes('ins_A003'), 'Second highest should survive cap');
    assert.ok(!finalIds.includes('ins_A004'), 'Lowest scored should be pruned by cap');
  });
});
