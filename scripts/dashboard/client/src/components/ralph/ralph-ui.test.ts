/**
 * Calm redesign gaps (2026-10-27, coverage "GAP FIXED"): Goal mode gets a mode
 * filter and its own detail tab, and the 'category' sort key the sort code
 * already handled is finally offered.
 */
import { describe, it, expect } from 'vitest';
import { MODE_FILTERS, SORT_OPTIONS, detailTabsFor, getProgressPct, modeLabel } from './ralph-ui';
import type { RalphLoop } from '../../lib/types';

describe('ralph-ui', () => {
  it('offers Goal in the mode filter, beside All, PRD, Evolve and GAN', () => {
    expect(MODE_FILTERS.map(m => m.value)).toEqual(['all', 'prd', 'evolve', 'gan', 'goal']);
    expect(MODE_FILTERS.find(m => m.value === 'goal')?.label).toBe('Goal');
  });

  it('offers the category sort key', () => {
    expect(SORT_OPTIONS.map(o => o.value)).toContain('category');
  });

  it('names modes as words, not UPPERCASE identity badges', () => {
    expect(modeLabel('evolve')).toBe('Evolve');
    expect(modeLabel('goal')).toBe('Goal');
    expect(modeLabel(undefined)).toBe('PRD');
  });

  it('gives a goal loop a Goal tab instead of the PRD tab', () => {
    expect(detailTabsFor('goal')[0]).toBe('goal');
    expect(detailTabsFor('goal')).not.toContain('prd');
    expect(detailTabsFor('prd')[0]).toBe('prd');
    expect(detailTabsFor('evolve')[0]).toBe('evolve');
    expect(detailTabsFor('gan')[0]).toBe('gan');
    for (const m of ['prd', 'evolve', 'gan', 'goal']) {
      expect(detailTabsFor(m).slice(1)).toEqual(['steering', 'progress', 'output', 'files']);
    }
  });

  it('reads a goal loop as 100% when done, else its best score', () => {
    const base = { mode: 'goal', storiesTotal: 0 } as unknown as RalphLoop;
    expect(getProgressPct({ ...base, goalDone: true, bestScore: 40 })).toBe(100);
    expect(getProgressPct({ ...base, goalDone: false, bestScore: 40 })).toBe(40);
    expect(getProgressPct({ ...base, goalDone: false, bestScore: undefined })).toBe(0);
  });
});
