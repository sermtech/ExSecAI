/**
 * Pure-helper tests for phoenixWakeTelemetry.ts (rolling max reducer + the
 * display formatters). No React, no fakes -- mirrors phoenixMachine.test.ts.
 */
import { describe, it, expect } from 'vitest';
import {
  updateRollingMax,
  wakeTelemetryEqual,
  formatWakeScore,
  formatTimeAgo,
  EMPTY_WAKE_TELEMETRY,
  WAKE_TELEMETRY_WINDOW_MS,
  type WakeTelemetry,
} from './phoenixWakeTelemetry';

describe('updateRollingMax', () => {
  it('starts a fresh window from a null state', () => {
    const state = updateRollingMax(null, 0.3, 1000);
    expect(state).toEqual({ max: 0.3, windowStart: 1000 });
  });

  it('raises the max within the same window without moving windowStart', () => {
    const first = updateRollingMax(null, 0.3, 1000);
    const second = updateRollingMax(first, 0.7, 1500);
    expect(second).toEqual({ max: 0.7, windowStart: 1000 });
  });

  it('ignores a lower score within the same window', () => {
    const first = updateRollingMax(null, 0.7, 1000);
    const second = updateRollingMax(first, 0.2, 1500);
    expect(second).toEqual({ max: 0.7, windowStart: 1000 });
  });

  it('resets the window once WAKE_TELEMETRY_WINDOW_MS has elapsed', () => {
    const first = updateRollingMax(null, 0.9, 1000);
    const now = 1000 + WAKE_TELEMETRY_WINDOW_MS + 1;
    const second = updateRollingMax(first, 0.1, now);
    expect(second).toEqual({ max: 0.1, windowStart: now });
  });

  it('does not reset exactly at the window boundary (strictly greater-than)', () => {
    const first = updateRollingMax(null, 0.9, 1000);
    const now = 1000 + WAKE_TELEMETRY_WINDOW_MS;
    const second = updateRollingMax(first, 0.1, now);
    expect(second).toEqual({ max: 0.9, windowStart: 1000 });
  });
});

describe('wakeTelemetryEqual', () => {
  it('is true for two separate but field-equal snapshots', () => {
    const a: WakeTelemetry = { lastScore: 0.4, recentMaxScore: 0.6, lastFireScore: null, lastFireAt: null };
    const b: WakeTelemetry = { lastScore: 0.4, recentMaxScore: 0.6, lastFireScore: null, lastFireAt: null };
    expect(wakeTelemetryEqual(a, b)).toBe(true);
  });

  it('is true for EMPTY_WAKE_TELEMETRY compared to itself', () => {
    expect(wakeTelemetryEqual(EMPTY_WAKE_TELEMETRY, { ...EMPTY_WAKE_TELEMETRY })).toBe(true);
  });

  it('is false when any single field differs', () => {
    const a: WakeTelemetry = { lastScore: 0.4, recentMaxScore: 0.6, lastFireScore: null, lastFireAt: null };
    expect(wakeTelemetryEqual(a, { ...a, lastScore: 0.5 })).toBe(false);
    expect(wakeTelemetryEqual(a, { ...a, recentMaxScore: 0.5 })).toBe(false);
    expect(wakeTelemetryEqual(a, { ...a, lastFireScore: 0.9 })).toBe(false);
    expect(wakeTelemetryEqual(a, { ...a, lastFireAt: 123 })).toBe(false);
  });
});

describe('formatWakeScore', () => {
  it('renders "--" for null', () => {
    expect(formatWakeScore(null)).toBe('--');
  });

  it('renders a fixed 2-decimal score', () => {
    expect(formatWakeScore(0.4)).toBe('0.40');
    expect(formatWakeScore(0.999)).toBe('1.00');
    expect(formatWakeScore(0)).toBe('0.00');
  });
});

describe('formatTimeAgo', () => {
  it('renders "--" for a null timestamp', () => {
    expect(formatTimeAgo(null, 5000)).toBe('--');
  });

  it('renders "just now" for sub-second deltas', () => {
    expect(formatTimeAgo(4800, 5000)).toBe('just now');
  });

  it('renders seconds for sub-minute deltas', () => {
    expect(formatTimeAgo(1000, 4500)).toBe('3s ago');
  });

  it('renders minutes for sub-hour deltas', () => {
    expect(formatTimeAgo(0, 125000)).toBe('2m ago');
  });

  it('renders hours beyond that', () => {
    expect(formatTimeAgo(0, 3 * 3600 * 1000 + 1000)).toBe('3h ago');
  });

  it('clamps a future timestamp (at > now) to zero delta instead of going negative', () => {
    expect(formatTimeAgo(6000, 5000)).toBe('just now');
  });
});
