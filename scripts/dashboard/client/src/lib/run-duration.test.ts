import { describe, it, expect } from 'vitest';

import { runDuration } from './run-duration';

const at = (s: string) => `2026-09-29T07:${s}Z`;

describe('runDuration', () => {
  it.each([
    ['00:00', '00:00', '0 ms'],
    ['00:00', '00:42', '42s'],
    ['00:00', '01:04', '1m 04s'],
    ['00:00', '59:59', '59m 59s'],
  ])('%s to %s is %s', (a, b, out) => {
    expect(runDuration(at(a), at(b))).toBe(out);
  });

  it('spans hours', () => {
    expect(runDuration('2026-09-29T07:00:00Z', '2026-09-29T09:05:00Z')).toBe('2h 05m');
  });

  it.each([
    [null, at('00:10')],
    [at('00:00'), null],
    [at('00:00'), undefined],
    ['not a date', at('00:10')],
    [at('00:10'), at('00:00')],
  ])('is null, not a guess, for %s to %s', (a, b) => {
    expect(runDuration(a as string | null, b as string | null | undefined)).toBeNull();
  });
});
