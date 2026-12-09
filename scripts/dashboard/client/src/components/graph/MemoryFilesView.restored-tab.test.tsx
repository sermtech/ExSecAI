// @vitest-environment jsdom
/**
 * LIBB-01: the Files editor must never show a restored file as empty, and no
 * save path may write while the editor is clean. Before the fix a tab restored
 * from localStorage opened with content '' and the editor's Save / Ctrl+S
 * wrote "" over the real file (43 -> 0 bytes in the sandbox).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MemoryFile } from '../../lib/types';

const api = vi.hoisted(() => ({
  fetchMemoryFiles: vi.fn(),
  updateMemoryFile: vi.fn(),
}));
vi.mock('../../lib/api', () => api);
vi.mock('../../hooks/useSettings', () => ({
  useGlobalGuardrails: () => ({ data: { content: 'rails' } }),
  useUpdateGlobalGuardrails: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../contexts/confirm-context-value', () => ({ useConfirm: () => async () => true }));
vi.mock('../markdown/MarkdownEditor', () => ({
  default: (p: { content: string; onChange: (c: string) => void; onSave?: () => void }) => (
    <div>
      <textarea data-testid="editor" value={p.content} onChange={(e) => p.onChange(e.target.value)} />
      <button onClick={p.onSave}>editor-save</button>
    </div>
  ),
}));
vi.mock('../files/SimpleMonacoEditor', () => ({ default: () => null }));

import MemoryFilesView from './MemoryFilesView';

let files: MemoryFile[];

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { qc, ...render(<QueryClientProvider client={qc}><MemoryFilesView /></QueryClientProvider>) };
}

const editor = () => screen.getByTestId('editor') as HTMLTextAreaElement;

beforeEach(() => {
  files = [
    { name: 'core.md', type: 'markdown', content: 'CORE BODY' },
    { name: 'SOUL.md', type: 'markdown', content: 'SOUL BODY' },
  ];
  api.fetchMemoryFiles.mockReset().mockImplementation(async () => files);
  api.updateMemoryFile.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe('MemoryFilesView editor content (LIBB-01)', () => {
  it('a tab restored from localStorage opens with that file content, not empty', async () => {
    localStorage.setItem('memory.activeTab', 'SOUL.md');
    mount();
    await waitFor(() => expect(editor().value).toBe('SOUL BODY'));
  });

  it('the editor Save and Ctrl+S write nothing while the editor is clean', async () => {
    localStorage.setItem('memory.activeTab', 'SOUL.md');
    mount();
    await waitFor(() => expect(editor().value).toBe('SOUL BODY'));
    fireEvent.click(screen.getByText('editor-save'));
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await new Promise(r => setTimeout(r, 20));
    expect(api.updateMemoryFile).not.toHaveBeenCalled();
  });

  it('an edit saves the edited text to the restored file', async () => {
    localStorage.setItem('memory.activeTab', 'SOUL.md');
    mount();
    await waitFor(() => expect(editor().value).toBe('SOUL BODY'));
    fireEvent.change(editor(), { target: { value: 'SOUL BODY plus' } });
    fireEvent.click(screen.getByText('editor-save'));
    await waitFor(() => expect(api.updateMemoryFile).toHaveBeenCalledWith('SOUL.md', 'SOUL BODY plus'));
  });

  it('a server change is adopted while clean and reported, not overwritten, while dirty', async () => {
    localStorage.setItem('memory.activeTab', 'core.md');
    const { qc } = mount();
    await waitFor(() => expect(editor().value).toBe('CORE BODY'));

    files = [{ ...files[0], content: 'CORE v2' }, files[1]];
    await qc.invalidateQueries({ queryKey: ['memory'] });
    await waitFor(() => expect(editor().value).toBe('CORE v2'));

    fireEvent.change(editor(), { target: { value: 'mine' } });
    files = [{ ...files[0], content: 'CORE v3' }, files[1]];
    await qc.invalidateQueries({ queryKey: ['memory'] });
    expect(await screen.findByText(/changed on disk while you were editing/)).toBeTruthy();
    expect(editor().value).toBe('mine');
  });
});
