import { describe, it, expect } from 'vitest';
import { summarizeStrip, runningContext } from './dashboard-strip';
import type { SystemStatus, TaskSummary } from './types';

function status(over: Partial<SystemStatus> = {}): SystemStatus {
  return {
    isRunning: true,
    taskCounts: { pending: 4, inProgress: 2, completed: 128, failed: 1 },
    dailyCost: { today: 3.18, budget: 10, budgetEnabled: true, remaining: 6.82, sessionCount: 6 },
    ...over,
  };
}

function task(name: string, taskStatus: string, over: Partial<TaskSummary> = {}): TaskSummary {
  return { name, project: 'GENERAL', status: taskStatus, priority: 'Medium', ...over };
}

describe('runningContext', () => {
  it('says nothing is running when the list is empty', () => {
    expect(runningContext([])).toBe('Nothing running right now');
  });

  it('names a single task', () => {
    expect(runningContext(['weekly-lesson-preparation'])).toBe('weekly-lesson-preparation');
  });

  it('joins two names with "and"', () => {
    expect(runningContext(['alpha', 'beta'])).toBe('alpha and beta');
  });

  it('counts the tail beyond two names', () => {
    expect(runningContext(['alpha', 'beta', 'gamma'])).toBe('alpha, beta and 1 more');
    expect(runningContext(['a', 'b', 'c', 'd'])).toBe('a, b and 2 more');
  });
});

describe('summarizeStrip counts', () => {
  it('takes the three counts from taskCounts, not from the task list', () => {
    const s = summarizeStrip(status(), []);
    expect(s.running).toBe(2);
    expect(s.completed).toBe(128);
    expect(s.failed).toBe(1);
  });

  it('flags a failure so the view can colour it, and stays neutral at zero', () => {
    expect(summarizeStrip(status(), []).hasFailures).toBe(true);
    const clean = status({ taskCounts: { pending: 0, inProgress: 0, completed: 5, failed: 0 } });
    expect(summarizeStrip(clean, []).hasFailures).toBe(false);
  });
});

describe('summarizeStrip running names', () => {
  const tasks = [
    task('zulu.md', 'In Progress'),
    task('alpha.md', 'In Progress'),
    task('done-one.md', 'Completed'),
    task('a-prompt.md', 'In Progress', { type: 'prompt' }),
  ];

  it('keeps only In Progress tasks, drops the .md suffix and sorts them', () => {
    expect(summarizeStrip(status(), tasks).runningNames).toEqual(['alpha', 'zulu']);
  });

  it('excludes prompt templates, because /api/status excludes them from the count', () => {
    expect(summarizeStrip(status(), tasks).runningNames).not.toContain('a-prompt');
  });

  it('builds the context line from those names', () => {
    expect(summarizeStrip(status(), tasks).runningLabel).toBe('alpha and zulu');
  });

  it('falls back to the empty-state line when the task list has not arrived', () => {
    expect(summarizeStrip(status(), []).runningLabel).toBe('Nothing running right now');
  });
});

describe('summarizeStrip spend', () => {
  it('reports the percentage of budget spent', () => {
    expect(summarizeStrip(status(), []).spentPct).toBeCloseTo(31.8, 5);
  });

  it('clamps the bar at 100 but still reports the overspend', () => {
    const over = status({ dailyCost: { today: 14, budget: 10, budgetEnabled: true, remaining: 0, sessionCount: 9 } });
    const s = summarizeStrip(over, []);
    expect(s.spentPct).toBe(100);
    expect(s.overBudget).toBe(true);
  });

  it('never divides by a zero budget', () => {
    const noBudget = status({ dailyCost: { today: 2, budget: 0, budgetEnabled: true, remaining: 0, sessionCount: 1 } });
    const s = summarizeStrip(noBudget, []);
    expect(Number.isFinite(s.spentPct)).toBe(true);
    expect(s.spentPct).toBe(0);
  });

  it('hides the meter and the balance when no budget is enforced', () => {
    const off = status({ dailyCost: { today: 3.18, budget: 10, budgetEnabled: false, remaining: -1, sessionCount: 6 } });
    const s = summarizeStrip(off, []);
    expect(s.budgetEnabled).toBe(false);
    expect(s.remainingLabel).toBeNull();
  });

  it('states the balance left when a budget is enforced', () => {
    expect(summarizeStrip(status(), []).remainingLabel).toBe('$6.82 left');
  });

  it('reports the session count for the day', () => {
    expect(summarizeStrip(status(), []).sessionCount).toBe(6);
  });
});
