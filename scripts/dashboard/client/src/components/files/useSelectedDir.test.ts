// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSelectedDir } from './useSelectedDir';
import { saveSelectedDir } from './drop-target';

describe('useSelectedDir', () => {
  beforeEach(() => localStorage.clear());

  it('starts from the persisted selection for its scope', () => {
    saveSelectedDir('docs', 'A');
    const { result } = renderHook(() => useSelectedDir('A'));
    expect(result.current.selectedDir).toBe('docs');
  });

  it('starts empty when the scope has no persisted selection', () => {
    const { result } = renderHook(() => useSelectedDir('A'));
    expect(result.current.selectedDir).toBe('');
  });

  it('persists a selection under its own scope', () => {
    const { result } = renderHook(() => useSelectedDir('A'));
    act(() => result.current.selectDir('src'));
    expect(result.current.selectedDir).toBe('src');
    // A sibling scope must not see it.
    const other = renderHook(() => useSelectedDir('B'));
    expect(other.result.current.selectedDir).toBe('');
  });

  // The regression this hook exists for. React Router does not remount
  // /workspaces/:id when only the param changes (App.tsx has no key on that
  // route, and the sidebar links navigate straight from one id to another), so
  // a lazy useState initializer keeps the PREVIOUS workspace's folder. A drop
  // then lands in a folder the user never selected in this workspace -- and if
  // a folder of that name happens to exist there, it succeeds silently.
  it('re-derives when the scope changes without a remount', () => {
    saveSelectedDir('docs', 'A');
    saveSelectedDir('lib', 'B');

    const { result, rerender } = renderHook(({ id }) => useSelectedDir(id), {
      initialProps: { id: 'A' },
    });
    expect(result.current.selectedDir).toBe('docs');

    rerender({ id: 'B' });
    expect(result.current.selectedDir).toBe('lib');
  });

  it('falls back to the root when the new scope has no selection', () => {
    saveSelectedDir('docs', 'A');
    const { result, rerender } = renderHook(({ id }) => useSelectedDir(id), {
      initialProps: { id: 'A' },
    });
    expect(result.current.selectedDir).toBe('docs');

    rerender({ id: 'B' });
    expect(result.current.selectedDir).toBe('');
  });

  it('treats the project scope (no id) as its own scope', () => {
    saveSelectedDir('docs', 'A');
    saveSelectedDir('TASKS', undefined);

    const { result, rerender } = renderHook(({ id }) => useSelectedDir(id), {
      initialProps: { id: 'A' as string | undefined },
    });
    expect(result.current.selectedDir).toBe('docs');

    rerender({ id: undefined });
    expect(result.current.selectedDir).toBe('TASKS');
  });
});
