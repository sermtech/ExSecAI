/**
 * BUILD-07 (calm redesign UI test, 2026-10-27): the build area said one state
 * five ways -- "Complete", "Completed", "Done", "ok", "Goal met" -- and "Idle" /
 * "Pending" / "Not run yet" for not started. `status-word.ts` is the ONE table
 * from an engine state to an icon, a tone and a word; these pin the words.
 */
import { describe, it, expect } from 'vitest';
import { statusMeta, statusWord } from './status-word';

describe('one status vocabulary', () => {
  it('says every success state as "Complete" with the same icon', () => {
    const complete = statusMeta('complete');
    for (const s of ['complete', 'completed', 'ok', 'done', 'success']) {
      expect(statusWord(s)).toBe('Complete');
      expect(statusMeta(s).icon).toBe(complete.icon);
      expect(statusMeta(s).tone).toBe('ok');
    }
  });

  it('says a step that has not begun as "Not started"', () => {
    expect(statusWord('pending')).toBe('Not started');
  });

  it('keeps idle (a loop or workflow at rest, possibly after a run) as "Idle"', () => {
    expect(statusWord('idle')).toBe('Idle');
  });

  it('names the workflow engine states it used to sentence-case blindly', () => {
    expect(statusWord('gate_evaluating')).toBe('Checking gate');
    expect(statusWord('error')).toBe('Error');
  });

  it('sentence-cases an unknown state instead of inventing one', () => {
    expect(statusWord('needs_review')).toBe('Needs review');
  });
});
