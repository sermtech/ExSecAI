// @vitest-environment jsdom
/**
 * The finish notice (spec "Done when" 7): a command of 30 s or more that
 * finishes while its terminal is NOT on screen toasts, chimes, and marks the
 * terminal unread until it is shown. Activity and the row list are faked at
 * their hooks; the store and the notice logic are real.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import type { TerminalActivity, TerminalRow } from '../../lib/api/terminal';

const live = vi.hoisted(() => ({
  activity: {} as Record<string, TerminalActivity>,
  rows: null as TerminalRow[] | null,
}));
vi.mock('./useTerminalActivity', () => ({ useTerminalActivity: () => live.activity }));
vi.mock('./terminal-feed', () => ({ useTerminalFeed: () => live.rows }));
const showToast = vi.fn();
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
const playChime = vi.fn();
vi.mock('../../lib/chime', () => ({ playChime: () => playChime() }));

import {
  useTerminalFinishNotices, useTerminalUnread, setOnScreen, clearOnScreen, resetTerminalAttention,
} from './terminal-attention';

const idle: TerminalActivity = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null };
const done = (at: number, durationMs: number, exitCode: number): TerminalActivity =>
  ({ status: exitCode === 0 ? 'idle' : 'failed', exitCode, commandStartedAt: null, lastFinish: { at, durationMs, exitCode } });
const row = (id: string, name: string): TerminalRow =>
  ({ id, name, color: null, workspaceId: null, cwd: 'E:/x', createdAt: 0, alive: true, activity: idle });

beforeEach(() => {
  resetTerminalAttention();
  live.activity = { build: idle, server: idle };
  live.rows = [row('build', 'build'), row('server', 'server')];
  showToast.mockClear();
  playChime.mockClear();
});
afterEach(cleanup);

function mount() {
  const notices = renderHook(() => useTerminalFinishNotices());
  const unread = renderHook(() => useTerminalUnread());
  return { notices, unread };
}

describe('a long command finished elsewhere', () => {
  it('toasts naming the terminal and its duration, chimes, and marks it unread', () => {
    const { notices, unread } = mount();
    const surface = {};
    act(() => setOnScreen(surface, ['server']));
    live.activity = { build: done(100, 45_000, 0), server: idle };
    notices.rerender();
    expect(showToast).toHaveBeenCalledWith('success', 'build: finished after 45s');
    expect(playChime).toHaveBeenCalledTimes(1);
    unread.rerender();
    expect(unread.result.current.has('build')).toBe(true);
  });

  it('a failure toasts as an error with its exit code', () => {
    const { notices } = mount();
    live.activity = { build: done(100, 134_000, 1), server: idle };
    notices.rerender();
    expect(showToast).toHaveBeenCalledWith('error', 'build: exited 1 after 2m 14s');
  });

  it('stays unread until it is shown', () => {
    const { notices, unread } = mount();
    live.activity = { build: done(100, 45_000, 0), server: idle };
    notices.rerender();
    const surface = {};
    act(() => setOnScreen(surface, ['build']));
    unread.rerender();
    expect(unread.result.current.has('build')).toBe(false);
    act(() => clearOnScreen(surface));
  });
});

describe('quiet cases', () => {
  it('a short command is quiet', () => {
    const { notices } = mount();
    live.activity = { build: done(100, 5_000, 0), server: idle };
    notices.rerender();
    expect(showToast).not.toHaveBeenCalled();
    expect(playChime).not.toHaveBeenCalled();
  });

  it('a finish on a terminal ON SCREEN is quiet and not unread', () => {
    const { notices, unread } = mount();
    act(() => setOnScreen({}, ['build']));
    live.activity = { build: done(100, 60_000, 0), server: idle };
    notices.rerender();
    expect(showToast).not.toHaveBeenCalled();
    unread.rerender();
    expect(unread.result.current.has('build')).toBe(false);
  });

  it('the first snapshot is history, not news', () => {
    live.activity = { build: done(100, 60_000, 0), server: idle };
    mount();
    expect(showToast).not.toHaveBeenCalled();
  });
});
