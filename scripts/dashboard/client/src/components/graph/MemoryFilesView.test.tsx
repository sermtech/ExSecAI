// @vitest-environment jsdom
/**
 * LIBB-01 (P0, data loss): the Files editor restored its open file from
 * localStorage but never loaded that file's content, so it showed EMPTY and its
 * Save / Ctrl+S wrote "" over the real file. These pin: a restored tab shows its
 * file, nothing can be saved until the user edits, and a file that changes on
 * disk while the user has edits says so instead of being overwritten silently.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MemoryFile } from '../../lib/types';

const fetchMemoryFiles = vi.fn<() => Promise<MemoryFile[]>>();
const updateMemoryFile = vi.fn<(file: string, content: string) => Promise<unknown>>();
vi.mock('../../lib/api', () => ({
  fetchMemoryFiles: () => fetchMemoryFiles(),
  updateMemoryFile: (f: string, c: string) => updateMemoryFile(f, c),
}));
vi.mock('../../hooks/useSettings', () => ({
  useGlobalGuardrails: () => ({ data: { content: 'guard rules' } }),
  useUpdateGlobalGuardrails: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../contexts/confirm-context-value', () => ({ useConfirm: () => async () => true }));
// The real editor is CodeMirror; a textarea keeps the content contract visible.
vi.mock('../markdown/MarkdownEditor', () => ({
  default: ({ content, onChange, onSave, filePath }: { content: string; onChange: (v: string) => void; onSave?: () => void; filePath: string }) => (
    <div>
      <textarea aria-label={`editor ${filePath}`} value={content} onChange={e => onChange(e.target.value)} />
      {onSave && <button onClick={onSave}>editor save</button>}
    </div>
  ),
}));
vi.mock('../files/SimpleMonacoEditor', () => ({ default: () => null }));

import MemoryFilesView from './MemoryFilesView';
import { MEMORY_ACTIVE_TAB_KEY } from './memory-files';

const FILES: MemoryFile[] = [
  { name: 'core.md', content: 'core body' } as MemoryFile,
  { name: 'SOUL.md', content: 'soul body' } as MemoryFile,
];

function renderView() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(<QueryClientProvider client={qc}><MemoryFilesView /></QueryClientProvider>);
  return { qc, ...utils };
}

beforeEach(() => {
  fetchMemoryFiles.mockResolvedValue(FILES);
  updateMemoryFile.mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

const pageSave = () => screen.getByRole('button', { name: /^Save$/ });

describe('MemoryFilesView: a restored file is loaded before it can be saved', () => {
  it('shows the content of the file restored from localStorage (reload / Search open)', async () => {
    localStorage.setItem(MEMORY_ACTIVE_TAB_KEY, 'SOUL.md');
    renderView();
    const editor = await screen.findByLabelText('editor SOUL.md');
    expect((editor as HTMLTextAreaElement).value).toBe('soul body');
  });

  it('keeps Save disabled and the editor save absent until the user edits', async () => {
    localStorage.setItem(MEMORY_ACTIVE_TAB_KEY, 'SOUL.md');
    renderView();
    await screen.findByLabelText('editor SOUL.md');
    expect((pageSave() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'editor save' })).toBeNull();
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(updateMemoryFile).not.toHaveBeenCalled();
  });

  it('saves the edited content of the restored file, never an empty string', async () => {
    localStorage.setItem(MEMORY_ACTIVE_TAB_KEY, 'SOUL.md');
    renderView();
    const editor = await screen.findByLabelText('editor SOUL.md');
    fireEvent.change(editor, { target: { value: 'soul body edited' } });
    expect((pageSave() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(pageSave());
    await waitFor(() => expect(updateMemoryFile).toHaveBeenCalledWith('SOUL.md', 'soul body edited'));
  });

  it('opens the first file when nothing was restored', async () => {
    renderView();
    const editor = await screen.findByLabelText('editor core.md');
    expect((editor as HTMLTextAreaElement).value).toBe('core body');
  });

  it('warns instead of overwriting when the file changed on disk while edited', async () => {
    localStorage.setItem(MEMORY_ACTIVE_TAB_KEY, 'SOUL.md');
    const { qc } = renderView();
    const editor = await screen.findByLabelText('editor SOUL.md');
    fireEvent.change(editor, { target: { value: 'my edit' } });
    fetchMemoryFiles.mockResolvedValue([FILES[0], { name: 'SOUL.md', content: 'agent wrote this' } as MemoryFile]);
    await act(async () => { await qc.invalidateQueries({ queryKey: ['memory'] }); });
    expect(await screen.findByText(/changed on disk/i)).toBeTruthy();
    // The user's edit is still on screen; nothing was saved behind their back.
    expect((screen.getByLabelText('editor SOUL.md') as HTMLTextAreaElement).value).toBe('my edit');
    fireEvent.click(screen.getByRole('button', { name: /Load disk version/i }));
    expect((screen.getByLabelText('editor SOUL.md') as HTMLTextAreaElement).value).toBe('agent wrote this');
    expect(updateMemoryFile).not.toHaveBeenCalled();
  });

  it('follows a disk change silently when there are no local edits', async () => {
    localStorage.setItem(MEMORY_ACTIVE_TAB_KEY, 'SOUL.md');
    const { qc } = renderView();
    await screen.findByLabelText('editor SOUL.md');
    fetchMemoryFiles.mockResolvedValue([FILES[0], { name: 'SOUL.md', content: 'newer' } as MemoryFile]);
    await act(async () => { await qc.invalidateQueries({ queryKey: ['memory'] }); });
    await waitFor(() => expect((screen.getByLabelText('editor SOUL.md') as HTMLTextAreaElement).value).toBe('newer'));
  });
});
