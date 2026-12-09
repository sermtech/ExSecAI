import { describe, it, expect } from 'vitest';

import { planSummary } from './plan-summary';

const PLAN = [
  'PLAN priority-inbox',
  '',
  'WILL DO OUTSIDE THIS APP',
  '    read   google-all gmail-read',
  '    read   google-all gmail-search',
  '    WRITE  google-all calendar-create',
  '    WRITE  google-all gmail-draft',
  '    read   ANY FILE under your data root (it chooses the path at run time)',
  '    SEND   a Telegram message to you, at most once per Ctx.key(...)',
  '    state  remembers across runs in the automation\'s state/<slot>/automation-state.json',
  '           (so its SECOND run does not behave like its first)',
  '    ASK    pi  a language model, one turn per call',
  '',
  'WILL NOT',
  '    perform any action not listed above',
].join('\n');

describe('planSummary (BUILD-21)', () => {
  it('counts each verb of the WILL DO block, changes first, and ignores continuation lines', () => {
    const s = planSummary(PLAN)!;
    expect(s.nothing).toBe(false);
    expect(s.counts.map((c) => [c.label, c.count])).toEqual([
      ['writes', 2], ['send', 1], ['ask', 1], ['reads', 3], ['state file', 1],
    ]);
    expect(s.counts.find((c) => c.verb === 'write')!.loud).toBe(true);
    expect(s.counts.find((c) => c.verb === 'read')!.loud).toBe(false);
  });

  it('stops at the end of the block: WILL NOT lines are not counted', () => {
    expect(planSummary(PLAN)!.counts.some((c) => c.verb === 'perform')).toBe(false);
  });

  it('says so when the plan declares nothing outward', () => {
    expect(planSummary('WILL DO OUTSIDE THIS APP\n    nothing -- it declares no outward action at all\n')).toEqual({ nothing: true, counts: [] });
  });

  it('gives no summary for a plan without the block, rather than a guess', () => {
    expect(planSummary('PLAN inbox\nReads: x')).toBeNull();
  });
});
