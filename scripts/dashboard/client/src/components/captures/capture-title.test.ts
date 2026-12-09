import { describe, it, expect } from 'vitest';
import { captureTitle, shortWhen } from './capture-title';

const T = new Date(2026, 9, 25, 10, 2, 41).getTime(); // local Oct 25 2026, 10:02:41

describe('captureTitle (LIBB-10)', () => {
  it('names an untitled capture by when it started, short and ASCII', () => {
    expect(captureTitle({ title: null, startedAtMs: T })).toBe('Capture - Oct 25, 10:02');
    expect(/^[\x20-\x7e]+$/.test(captureTitle({ title: '', startedAtMs: T }))).toBe(true);
  });
  it('keeps the title the user gave it', () => {
    expect(captureTitle({ title: '  Zoom review ', startedAtMs: T })).toBe('Zoom review');
  });
  it('pads hours and minutes', () => {
    expect(shortWhen(new Date(2026, 0, 3, 7, 5).getTime())).toBe('Jan 3, 07:05');
  });
});
