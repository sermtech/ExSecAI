import { describe, it, expect } from 'vitest';

import { runLabel, runWhen } from './run-label';

// No zone suffix: parsed as LOCAL time, so the expectations hold in any test zone.
const AT = '2026-09-26T13:24:14';

describe('runLabel (BUILD-20)', () => {
  it('reads as a date, a duration and a status word -- never the raw ISO stamp', () => {
    const label = runLabel({ source: 'live', startedAt: AT, updatedAt: AT, endedAt: '2026-09-26T13:25:26', status: 'complete' });
    expect(label).toBe('Sep 26, 13:24 - 1m 12s - Complete');
    expect(label).not.toMatch(/T13|2026/);
  });

  it('says Preview first for a preview, and leaves out a duration it does not know', () => {
    expect(runLabel({ source: 'preview', startedAt: AT, updatedAt: AT, status: 'failed' })).toBe('Preview - Sep 26, 13:24 - Failed');
  });

  it('falls back to updatedAt when the start was not recorded', () => {
    expect(runLabel({ source: 'live', startedAt: null, updatedAt: AT, status: 'running' })).toBe('Sep 26, 13:24 - Running');
  });

  it('runWhen can keep the seconds, for the start and finish of a node', () => {
    expect(runWhen(AT, true)).toBe('Sep 26, 13:24:14');
  });

  it('runWhen is null for a missing or unreadable stamp', () => {
    expect(runWhen(null)).toBeNull();
    expect(runWhen('not a date')).toBeNull();
  });
});
