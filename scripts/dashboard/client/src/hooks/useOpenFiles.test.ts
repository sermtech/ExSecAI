// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useOpenFiles } from './useOpenFiles';
import type { OpenFile } from '../lib/types';

const file = (over: Partial<OpenFile> = {}): OpenFile => ({
  path: 'notes.md',
  name: 'notes.md',
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('useOpenFiles per-scope storage', () => {
  it('two scopes do not read each other\'s tabs', () => {
    const a = renderHook(() => useOpenFiles('ws-a'));
    act(() => { a.result.current.openFile(file({ path: 'a.md', name: 'a.md' })); });
    expect(a.result.current.openFiles.map(f => f.path)).toEqual(['a.md']);
    a.unmount();

    const b = renderHook(() => useOpenFiles('ws-b'));
    expect(b.result.current.openFiles).toEqual([]);
    b.unmount();

    const a2 = renderHook(() => useOpenFiles('ws-a'));
    expect(a2.result.current.openFiles.map(f => f.path)).toEqual(['a.md']);
    a2.unmount();
  });

  it('scoped tabs persist under files.openTabs.<scopeKey>, leaving the legacy key alone', () => {
    const { result, unmount } = renderHook(() => useOpenFiles('ws-a'));
    act(() => { result.current.openFile(file({ path: 'a.md', name: 'a.md' })); });
    unmount();

    const scoped = JSON.parse(localStorage.getItem('files.openTabs.ws-a') ?? 'null');
    expect(scoped?.tabs?.map((t: { path: string }) => t.path)).toEqual(['a.md']);
    expect(localStorage.getItem('files.openTabs')).toBeNull();
  });

  it('the default (global) scope keeps reading the legacy bare key', () => {
    localStorage.setItem('files.openTabs', JSON.stringify({
      tabs: [{ path: 'legacy.md', name: 'legacy.md', viewType: 'markdown' }],
      activePath: 'legacy.md',
      version: 1,
    }));

    const { result, unmount } = renderHook(() => useOpenFiles());
    expect(result.current.openFiles.map(f => f.path)).toEqual(['legacy.md']);
    expect(result.current.activeFilePath).toBe('legacy.md');
    unmount();

    // And it writes back to the same legacy key, not a suffixed one.
    expect(localStorage.getItem('files.openTabs')).toBeTruthy();
    expect(localStorage.getItem('files.openTabs.global')).toBeNull();
  });

  it('dirty content is scoped per key in sessionStorage', () => {
    const { result, unmount } = renderHook(() => useOpenFiles('ws-a'));
    act(() => { result.current.openFile(file({ path: 'a.md', name: 'a.md' })); });
    act(() => { result.current.updateFile('a.md', { content: 'edited', isDirty: true }); });
    unmount();

    const scopedDirty = JSON.parse(sessionStorage.getItem('files.dirtyContent.ws-a') ?? 'null');
    expect(scopedDirty).toEqual({ 'a.md': 'edited' });
    expect(sessionStorage.getItem('files.dirtyContent')).toBeNull();

    // A different scope with the same tab path does not pick up the dirty content.
    localStorage.setItem('files.openTabs.ws-b', JSON.stringify({
      tabs: [{ path: 'a.md', name: 'a.md', viewType: 'markdown' }],
      activePath: 'a.md',
      version: 1,
    }));
    const b = renderHook(() => useOpenFiles('ws-b'));
    expect(b.result.current.openFiles[0].isDirty).toBeFalsy();
    b.unmount();
  });
});

/**
 * The session backup used to be re-serialised inside the state updater on
 * EVERY keystroke -- a JSON.stringify of every open draft, synchronously, in
 * the same commit that re-rendered the editor. On a 110 KB file that is part
 * of what made the render round trip lose the race with typing, which is what
 * let a stale value reach Monaco and move the caret. It is now debounced, and
 * flushed at every point where the data must be durable.
 */
describe('useOpenFiles session backup is debounced', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const openOne = (scope: string) => {
    const h = renderHook(() => useOpenFiles(scope));
    act(() => { h.result.current.openFile(file({ path: 'a.md', name: 'a.md' })); });
    return h;
  };

  it('does not touch sessionStorage on every keystroke', () => {
    const h = openOne('ws-d');
    act(() => {
      for (const c of ['a', 'ab', 'abc', 'abcd']) {
        h.result.current.updateFile('a.md', { content: c, isDirty: true });
      }
    });
    expect(sessionStorage.getItem('files.dirtyContent.ws-d')).toBeNull();
    h.unmount();
  });

  it('writes once the debounce elapses', () => {
    const h = openOne('ws-e');
    act(() => { h.result.current.updateFile('a.md', { content: 'typed', isDirty: true }); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(JSON.parse(sessionStorage.getItem('files.dirtyContent.ws-e') ?? 'null'))
      .toEqual({ 'a.md': 'typed' });
    h.unmount();
  });

  it('flushes on unmount, so a pending draft is never lost to a closed tab', () => {
    const h = openOne('ws-f');
    act(() => { h.result.current.updateFile('a.md', { content: 'pending', isDirty: true }); });
    h.unmount();
    expect(JSON.parse(sessionStorage.getItem('files.dirtyContent.ws-f') ?? 'null'))
      .toEqual({ 'a.md': 'pending' });
  });

  // Closing purges the draft. If a debounced write from before the close were
  // still queued it would resurrect it, so the close must flush first.
  it('closing a file purges its draft and no queued write brings it back', () => {
    const h = openOne('ws-g');
    act(() => { h.result.current.updateFile('a.md', { content: 'doomed', isDirty: true }); });
    act(() => { h.result.current.closeFile('a.md'); });
    act(() => { vi.advanceTimersByTime(5000); });
    const stored = JSON.parse(sessionStorage.getItem('files.dirtyContent.ws-g') ?? '{}');
    expect(stored['a.md']).toBeUndefined();
    h.unmount();
  });

  it('a file marked clean has its draft dropped', () => {
    const h = openOne('ws-h');
    act(() => { h.result.current.updateFile('a.md', { content: 'typed', isDirty: true }); });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { h.result.current.updateFile('a.md', { isDirty: false, savedContent: 'typed' }); });
    act(() => { vi.advanceTimersByTime(1000); });
    const stored = JSON.parse(sessionStorage.getItem('files.dirtyContent.ws-h') ?? '{}');
    expect(stored['a.md']).toBeUndefined();
    h.unmount();
  });
});
