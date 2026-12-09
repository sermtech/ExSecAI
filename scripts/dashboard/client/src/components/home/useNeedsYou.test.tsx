// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { collectNeedsYou } from './home-model';
import type { TaskSummary } from '../../lib/types';

const src = vi.hoisted(() => ({
  tasks: { data: undefined as unknown, isError: false },
  autos: { data: [] as unknown[], isError: false },
  threads: { threads: [] as unknown[], isLoading: false, isError: false },
}));
vi.mock('../../hooks/useTasks', () => ({ useTasks: () => src.tasks }));
vi.mock('../../hooks/useAutomations', () => ({ useAutomations: () => src.autos }));
vi.mock('./useAllWorkspaceThreads', () => ({ useAllWorkspaceThreads: () => src.threads }));

import { useNeedsYou } from './useNeedsYou';

const failedTask = { name: 't1', status: 'Failed', project: 'p', type: 'task' } as unknown as TaskSummary;

describe('useNeedsYou', () => {
  it('counts exactly what collectNeedsYou lists for the same sources (one definition)', () => {
    src.tasks = { data: [failedTask], isError: false };
    const { result } = renderHook(() => useNeedsYou());
    expect(result.current.state).toBe('ready');
    expect(result.current.count).toBe(collectNeedsYou({ tasks: [failedTask], threads: [], automations: [] }).length);
    expect(result.current.count).toBeGreaterThan(0);
  });

  it('is loading until tasks arrive and failed when a source failed', () => {
    src.tasks = { data: undefined, isError: false };
    expect(renderHook(() => useNeedsYou()).result.current.state).toBe('loading');
    src.tasks = { data: undefined, isError: true };
    expect(renderHook(() => useNeedsYou()).result.current.state).toBe('failed');
  });
});
