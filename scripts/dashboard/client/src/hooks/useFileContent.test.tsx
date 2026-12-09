// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useFileContent, useSaveFile } from './useFileContent';
import {
  fetchFileContent,
  saveFileContent,
  fetchWorkspaceFileContent,
  saveWorkspaceFileContent,
} from '../lib/api';

vi.mock('../lib/api', () => ({
  fetchFileContent: vi.fn(),
  saveFileContent: vi.fn(),
  fetchWorkspaceFileContent: vi.fn(),
  saveWorkspaceFileContent: vi.fn(),
}));

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

beforeEach(() => {
  vi.mocked(fetchFileContent).mockReset();
  vi.mocked(saveFileContent).mockReset();
  vi.mocked(fetchWorkspaceFileContent).mockReset();
  vi.mocked(saveWorkspaceFileContent).mockReset();
});

describe('useFileContent', () => {
  it('without a workspaceId calls the project API (unchanged behavior)', async () => {
    vi.mocked(fetchFileContent).mockResolvedValue({ path: 'notes.md', content: 'project' } as never);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useFileContent('notes.md'), { wrapper });
    await waitFor(() => expect(result.current.data).toBeTruthy());
    expect(fetchFileContent).toHaveBeenCalledWith('notes.md');
    expect(fetchWorkspaceFileContent).not.toHaveBeenCalled();
  });

  it('with a workspaceId calls the workspace API with that id', async () => {
    vi.mocked(fetchWorkspaceFileContent).mockResolvedValue({ path: 'notes.md', content: 'ws' } as never);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useFileContent('notes.md', 'ws-1'), { wrapper });
    await waitFor(() => expect(result.current.data).toBeTruthy());
    expect(fetchWorkspaceFileContent).toHaveBeenCalledWith('ws-1', 'notes.md');
    expect(fetchFileContent).not.toHaveBeenCalled();
  });

  it('scopes the query cache: global and workspace keys differ for the same path', async () => {
    vi.mocked(fetchFileContent).mockResolvedValue({ path: 'notes.md', content: 'project' } as never);
    vi.mocked(fetchWorkspaceFileContent).mockResolvedValue({ path: 'notes.md', content: 'ws' } as never);
    const { qc, wrapper } = makeWrapper();
    const { result } = renderHook(
      () => ({
        global: useFileContent('notes.md'),
        scoped: useFileContent('notes.md', 'ws-1'),
      }),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.global.data).toBeTruthy();
      expect(result.current.scoped.data).toBeTruthy();
    });
    const keys = qc.getQueryCache().getAll().map(q => JSON.stringify(q.queryKey));
    expect(keys).toContain(JSON.stringify(['fileContent', 'global', 'notes.md']));
    expect(keys).toContain(JSON.stringify(['fileContent', 'ws-1', 'notes.md']));
    // Two distinct cache entries, not one shared one.
    expect(result.current.global.data).not.toEqual(result.current.scoped.data);
  });
});

describe('useSaveFile', () => {
  it('without a workspaceId saves through the project API', async () => {
    vi.mocked(saveFileContent).mockResolvedValue({ ok: true } as never);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useSaveFile(), { wrapper });
    act(() => { result.current.mutate({ path: 'notes.md', content: 'hello' }); });
    await waitFor(() => expect(saveFileContent).toHaveBeenCalledWith('notes.md', 'hello', undefined));
    expect(saveWorkspaceFileContent).not.toHaveBeenCalled();
  });

  // The condition is what stops a two-second auto-save from silently
  // overwriting a file an agent wrote to while the editor was open, so it has
  // to actually reach the request.
  it('forwards the expected mtime, making the write conditional', async () => {
    vi.mocked(saveFileContent).mockResolvedValue({ ok: true } as never);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useSaveFile(), { wrapper });
    act(() => {
      result.current.mutate({ path: 'notes.md', content: 'hello', expectedModified: 't1' });
    });
    await waitFor(() => expect(saveFileContent).toHaveBeenCalledWith('notes.md', 'hello', 't1'));
  });

  it('with a workspaceId saves through the workspace API with that id', async () => {
    vi.mocked(saveWorkspaceFileContent).mockResolvedValue({ ok: true, path: 'notes.md' } as never);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(() => useSaveFile('ws-1'), { wrapper });
    act(() => { result.current.mutate({ path: 'notes.md', content: 'hello' }); });
    await waitFor(() => expect(saveWorkspaceFileContent).toHaveBeenCalledWith('ws-1', 'notes.md', 'hello', undefined));
    expect(saveFileContent).not.toHaveBeenCalled();
  });
});
