// LIBA-03: every stats row statsLog writes carries `completed` and no `ts`
// (cost-tracking.js#statsLog), but aggregateDailyCosts read `evt.ts` alone, so
// it dropped them all. One event-time rule now serves every reader.
// LIBA-05: chat turns (`task: 'chat:<ws>/<chat>'`, no status) were counted as
// Completed runs -- "Runs 7,249, 100% success".
import { test } from 'node:test';
import assert from 'node:assert';
import { aggregateDailyCosts, computeAnalytics, eventTime, filterEvents } from '../scripts/core/parse-events.js';

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

test('eventTime reads `ts`, else `completed`, else an invalid date', () => {
  assert.equal(eventTime({ ts: '2026-10-01T00:00:00.000Z' }).toISOString(), '2026-10-01T00:00:00.000Z');
  assert.equal(eventTime({ completed: '2026-10-02T00:00:00.000Z' }).toISOString(), '2026-10-02T00:00:00.000Z');
  assert.ok(Number.isNaN(eventTime({}).getTime()));
});

test('aggregateDailyCosts counts stats rows of BOTH shapes (ts and completed)', () => {
  const tsDay = daysAgo(2);
  const completedDay = daysAgo(1);
  const rows = aggregateDailyCosts([
    { type: 'stats', ts: tsDay, cost: 1 },
    { type: 'stats', completed: completedDay, cost: 2 },          // what statsLog writes
    { type: 'stats', completed: completedDay, cost: 0.5, task: 'chat:general/chat-1-abcd' },
  ], 30);
  assert.deepEqual(rows, [
    { date: tsDay.slice(0, 10), total_usd: 1, session_count: 1 },
    { date: completedDay.slice(0, 10), total_usd: 2.5, session_count: 2 },
  ]);
});

test('aggregateDailyCosts and computeAnalytics agree on which rows are inside the window', () => {
  const events = [
    { type: 'stats', completed: daysAgo(40), cost: 9 },
    { type: 'stats', completed: daysAgo(3), cost: 1, task: 'a.md', status: 'Completed' },
  ];
  const daily = aggregateDailyCosts(events, 30);
  const a = computeAnalytics(events, 30);
  assert.equal(daily.reduce((s, d) => s + d.total_usd, 0), a.summaryStats.totalCost);
});

test('filterEvents still orders and windows by the same rule', () => {
  const out = filterEvents([
    { type: 'stats', completed: '2026-10-01T00:00:00.000Z', task: 'x' },
    { type: 'audit', ts: '2026-10-03T00:00:00.000Z' },
    { type: 'stats', completed: '2026-10-02T00:00:00.000Z', task: 'y' },
  ], { from: '2026-10-02T00:00:00.000Z' });
  assert.deepEqual(out.map(e => e.ts || e.completed), ['2026-10-03T00:00:00.000Z', '2026-10-02T00:00:00.000Z']);
});

test('computeAnalytics separates chat turns from runs', () => {
  const events = [
    { type: 'stats', completed: daysAgo(1), task: 'daily-brief.md', status: 'Completed', cost: 1, tokens: { input: 10, output: 5 } },
    { type: 'stats', completed: daysAgo(1), task: 'inbox.md', status: 'Failed', cost: 3, tokens: { input: 20, output: 5 } },
    { type: 'stats', completed: daysAgo(1), task: 'thread:th-1', status: 'needs_review', cost: 2 },
    { type: 'stats', completed: daysAgo(1), task: 'chat:general/chat-1-abcd', cost: 0.25, tokens: { input: 100, output: 50 } },
    { type: 'stats', completed: daysAgo(1), task: 'chat:fw-1/chat-2-efgh', cost: 0.75 },
    { type: 'stats', completed: daysAgo(1), task: 'daily-brief.md (subagent)', cost: 4 },
  ];
  const a = computeAnalytics(events, 30);
  // Runs: the three non-chat, non-subagent rows.
  assert.deepEqual(a.successRate, { completed: 2, failed: 1, total: 3 });
  assert.equal(a.summaryStats.totalRuns, 3);
  assert.equal(a.summaryStats.runCost, 6);
  assert.equal(a.summaryStats.avgCostPerRun, 2);
  // Spend keeps its meaning: everything but subagent rows (as before).
  assert.equal(a.summaryStats.totalCost, 7);
  assert.deepEqual(a.chatTurns, { count: 2, cost: 1, inputTokens: 100, outputTokens: 50 });
  assert.ok(a.recentRuns.every(r => !r.task.startsWith('chat:')), 'recent runs list no chat turns');
  assert.ok(a.costPerTask.every(r => !r.name.startsWith('chat:')), 'cost per task lists no chat turns');
  assert.equal(a.recentRuns.length, 3);
});
