import { estimateCost } from './cost-tracking.js';
import { readJsonl } from './jsonl.js';

/**
 * THE event-time rule for every reader of the ledger: `ts`, else `completed`.
 * `statsLog` (cost-tracking.js) writes `completed` and no `ts`; audit and
 * older rows carry `ts`. Returns an invalid Date when neither is present.
 * aggregateDailyCosts read `ts` alone until 2026-10-27 (LIBA-03) and dropped
 * every stats row statsLog had written.
 * @param {{ts?: string, completed?: string}} evt
 * @returns {Date}
 */
export function eventTime(evt) {
  return new Date(evt.ts || evt.completed);
}

/** A chat turn banked by cost-tracking.js#bankChatTurnCost (`chat:<ws>/<chat>`). */
const isChatTurn = (evt) => typeof evt.task === 'string' && evt.task.startsWith('chat:');

export function readEvents(eventsPath) {
  const events = readJsonl(eventsPath);
  // Add line index for downstream consumers
  events.forEach((evt, i) => { evt._lineIndex = i; });
  return events;
}

export function filterEvents(events, { type, from, to, task, limit }) {
  let filtered = events;
  if (type) filtered = filtered.filter(e => e.type === type);
  if (task) {
    // Match both exact task name and base filename (for compatibility with old events)
    // e.g., task="GENERAL/calendar-audit.md" should match events with task="calendar-audit.md"
    const baseTask = task.includes('/') ? task.split('/').pop() : task;
    filtered = filtered.filter(e => e.task === task || e.task === baseTask);
  }
  if (from) {
    const fromDate = new Date(from);
    filtered = filtered.filter(e => eventTime(e) >= fromDate);
  }
  if (to) {
    const toDate = new Date(to);
    filtered = filtered.filter(e => eventTime(e) <= toDate);
  }
  // Sort newest first
  filtered.sort((a, b) => eventTime(b).getTime() - eventTime(a).getTime());
  if (limit) filtered = filtered.slice(0, parseInt(limit, 10));
  return filtered;
}

export function aggregateDailyCosts(events, days = 30) {
  const statsEvents = events.filter(e => e.type === 'stats' && (e.cost != null || e.tokens));
  const now = new Date();
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - days);

  const dailyMap = {};
  for (const evt of statsEvents) {
    const d = eventTime(evt);
    if (isNaN(d.getTime())) continue;
    if (d < cutoff) continue;
    const dateKey = d.toISOString().slice(0, 10);
    if (!dailyMap[dateKey]) dailyMap[dateKey] = { date: dateKey, total_usd: 0, session_count: 0 };
    let cost = evt.cost;
    if (!cost && evt.tokens) {
      cost = estimateCost(evt.tokens, evt.model);
    }
    dailyMap[dateKey].total_usd += cost || 0;
    dailyMap[dateKey].session_count++;
  }

  const result = Object.values(dailyMap);
  result.sort((a, b) => a.date.localeCompare(b.date));
  return result;
}

/**
 * Derive task status from a stats event.
 * New events have an explicit `status` field.
 * Legacy events: infer from task name (contains "failure" = Failed), otherwise Completed.
 * Subagent events (task name contains "(subagent)") are excluded from success rate.
 */
function deriveStatus(evt) {
  if (evt.status) return evt.status;
  if (evt.task && evt.task.includes('failure')) return 'Failed';
  return 'Completed';
}

/**
 * Compute comprehensive analytics from stats events.
 * @param {Array} events - all events from events.jsonl
 * @param {number} days - number of days to include (0 = all time)
 * @returns {object} analytics data
 */
export function computeAnalytics(events, days = 30) {
  let statsEvents = events.filter(e => e.type === 'stats');

  // Apply date filter
  if (days > 0) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    statsEvents = statsEvents.filter(e => {
      const d = eventTime(e);
      return !isNaN(d.getTime()) && d >= cutoff;
    });
  }

  // Exclude subagent events from top-level metrics
  const primaryEvents = statsEvents.filter(e => !e.task || !e.task.includes('(subagent)'));
  // RUNS are the primary rows that are not chat turns (tasks, threads, councils,
  // captures). A chat turn has no status and is not a run: counting each one as
  // a Completed run read "Runs 7,249, 100% success" (LIBA-05, 2026-10-27).
  const runEvents = primaryEvents.filter(e => !isChatTurn(e));
  const chatEvents = primaryEvents.filter(isChatTurn);

  // --- Success Rate (runs only) ---
  let completed = 0;
  let failed = 0;
  for (const evt of runEvents) {
    const status = deriveStatus(evt);
    if (status === 'Failed') failed++;
    else completed++;
  }

  // --- Tokens by Date (aggregated) ---
  const tokensByDateMap = {};
  for (const evt of statsEvents) {
    if (!evt.tokens) continue;
    const d = eventTime(evt);
    if (isNaN(d.getTime())) continue;
    const dateKey = d.toISOString().slice(0, 10);
    if (!tokensByDateMap[dateKey]) {
      tokensByDateMap[dateKey] = { date: dateKey, input: 0, output: 0 };
    }
    tokensByDateMap[dateKey].input += evt.tokens.input || 0;
    tokensByDateMap[dateKey].output += evt.tokens.output || 0;
  }
  const tokensByDate = Object.values(tokensByDateMap);
  tokensByDate.sort((a, b) => a.date.localeCompare(b.date));

  // --- Cost per Task (runs only: one row per chat would crowd out every task) ---
  const taskMap = {};
  for (const evt of runEvents) {
    if (!evt.task) continue;
    const name = evt.task.replace('.md', '');
    let cost = evt.cost;
    if (!cost && evt.tokens) {
      cost = estimateCost(evt.tokens, evt.model);
    }
    if (!taskMap[name]) taskMap[name] = { name, totalCost: 0, runs: 0 };
    taskMap[name].totalCost += cost || 0;
    taskMap[name].runs++;
  }
  const costPerTask = Object.values(taskMap)
    .map(t => ({
      name: t.name,
      totalCost: parseFloat(t.totalCost.toFixed(4)),
      runs: t.runs,
      avgCost: parseFloat((t.totalCost / t.runs).toFixed(4)),
    }))
    .sort((a, b) => b.totalCost - a.totalCost)
    .slice(0, 15);

  // --- Summary Stats ---
  // totalCost and the token totals are ALL spend (runs + chat turns), as before;
  // the per-run figures are over runs only.
  const costOf = (evt) => {
    let cost = evt.cost;
    if (!cost && evt.tokens) cost = estimateCost(evt.tokens, evt.model);
    return cost || 0;
  };
  const sumOf = (rows) => rows.reduce((acc, evt) => ({
    cost: acc.cost + costOf(evt),
    input: acc.input + (evt.tokens?.input || 0),
    output: acc.output + (evt.tokens?.output || 0),
  }), { cost: 0, input: 0, output: 0 });
  const runs = sumOf(runEvents);
  const chats = sumOf(chatEvents);
  const totalCost = runs.cost + chats.cost;
  const totalInputTokens = runs.input + chats.input;
  const totalOutputTokens = runs.output + chats.output;
  const totalRuns = runEvents.length;

  // --- Recent Runs (runs only) ---
  const recentRuns = runEvents
    .sort((a, b) => eventTime(b).getTime() - eventTime(a).getTime())
    .slice(0, 30)
    .map(evt => {
      let cost = evt.cost;
      if (!cost && evt.tokens) cost = estimateCost(evt.tokens, evt.model);
      return {
        task: evt.task?.replace('.md', '') || '--',
        date: evt.ts || evt.completed,
        cost: cost || 0,
        inputTokens: evt.tokens?.input || 0,
        outputTokens: evt.tokens?.output || 0,
        toolCalls: evt.toolCallCount || evt.toolCalls || 0,
        status: deriveStatus(evt),
        model: evt.model || null,
      };
    });

  return {
    successRate: { completed, failed, total: completed + failed },
    tokensByDate,
    costPerTask,
    summaryStats: {
      totalCost: parseFloat(totalCost.toFixed(4)),
      totalRuns,
      runCost: parseFloat(runs.cost.toFixed(4)),
      avgCostPerRun: totalRuns > 0 ? parseFloat((runs.cost / totalRuns).toFixed(4)) : 0,
      avgTokensPerRun: totalRuns > 0 ? Math.round((runs.input + runs.output) / totalRuns) : 0,
      totalInputTokens,
      totalOutputTokens,
    },
    chatTurns: {
      count: chatEvents.length,
      cost: parseFloat(chats.cost.toFixed(4)),
      inputTokens: chats.input,
      outputTokens: chats.output,
    },
    recentRuns,
  };
}
