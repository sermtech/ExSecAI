// @vitest-environment jsdom
/**
 * GOAL mode had no detail UI: a goal loop's page showed the PRD tab set and the
 * goal history the loop record carries was read by nothing. The Goal tab shows
 * what the record already holds -- nothing is fetched or invented.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { GoalTab } from './GoalTab';
import type { RalphLoop } from '../../lib/types';

afterEach(cleanup);

const goalLoop = (over: Partial<RalphLoop> = {}): RalphLoop => ({
  id: 'g1', name: 'Goal loop', directory: 'E:/x', agent: 'pi', maxIterations: 8, timeout: 0, delay: 0,
  status: 'idle', createdAt: '2026-10-01T00:00:00.000Z', lastRunAt: null, pid: null, prdFile: '',
  progressFile: 'progress.md', mode: 'goal', goalFile: 'goal.md', judge: true, stuckThreshold: 3,
  goalHistory: [
    { iteration: 1, claimed: false, score: 40, done: false, reason: 'tests fail' },
    { iteration: 2, claimed: true, score: 90, done: true, reason: 'all criteria met' },
  ],
  goalDone: true, goalStuck: false, bestScore: 90, iterationsCompleted: 2,
  ...over,
} as RalphLoop);

describe('GoalTab', () => {
  it('shows the goal file, the judge setting and the outcome', () => {
    render(<GoalTab loop={goalLoop()} />);
    expect(screen.getByText('goal.md')).toBeTruthy();
    expect(screen.getByText(/LLM judge/)).toBeTruthy();
    // One status vocabulary (BUILD-07): a met goal reads Complete, like every success.
    expect(screen.getByText('Complete')).toBeTruthy();
    expect(screen.queryByText('Goal met')).toBeNull();
  });

  it('lists every iteration of the goal history with its reason', () => {
    render(<GoalTab loop={goalLoop()} />);
    expect(screen.getByText('tests fail')).toBeTruthy();
    expect(screen.getByText('all criteria met')).toBeTruthy();
    expect(screen.getAllByRole('row').length).toBe(3); // header + 2 iterations
  });

  it('says plainly when the loop is stuck', () => {
    render(<GoalTab loop={goalLoop({ goalDone: false, goalStuck: true })} />);
    expect(screen.getByText('Stuck')).toBeTruthy();
  });

  it('says when the loop has not run yet instead of showing an empty table', () => {
    render(<GoalTab loop={goalLoop({ goalHistory: undefined, goalDone: undefined, bestScore: undefined })} />);
    expect(screen.getByText(/No iterations yet/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
