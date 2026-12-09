import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readDate, timeAgo, timeUntil } from './format';

/*
 * AN UNREADABLE DATE IS AN ABSENT DATE (TASKS-29, 2026-10-27).
 *
 * The example tasks ship `Last Run: null`, which reaches the client as the
 * STRING "null"; `new Date('null')` is Invalid Date, and the arithmetic printed
 * "NaNd ago" on the task list. One guard in this file covers every caller.
 */
const NOW = new Date('2026-10-27T12:00:00Z');

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe('readDate', () => {
  it('parses an ISO string', () => {
    expect(readDate('2026-10-27T11:00:00Z')?.getTime()).toBe(Date.parse('2026-10-27T11:00:00Z'));
  });
  it.each([undefined, null, '', 'null', 'undefined', 'banana', 'NaN'])('treats %j as absent', (v) => {
    expect(readDate(v)).toBeUndefined();
  });
});

describe('timeAgo', () => {
  it('formats a readable date', () => {
    expect(timeAgo('2026-10-27T10:00:00Z')).toBe('2h ago');
    expect(timeAgo('2026-10-24T12:00:00Z')).toBe('3d ago');
  });
  it.each([undefined, null, '', 'null', 'banana'])('prints Never, not NaN, for %j', (v) => {
    expect(timeAgo(v)).toBe('Never');
  });
});

describe('timeUntil', () => {
  it('formats a readable date', () => {
    expect(timeUntil('2026-10-27T12:30:00Z')).toBe('In 30m');
    expect(timeUntil('2026-10-27T11:00:00Z')).toBe('Overdue');
  });
  it.each([undefined, null, '', 'null', 'banana'])('prints --, not NaN, for %j', (v) => {
    expect(timeUntil(v)).toBe('--');
  });
});
