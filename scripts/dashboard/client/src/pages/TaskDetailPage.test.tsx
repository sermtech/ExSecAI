// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskDetailPage from './TaskDetailPage';
import type { Task } from '../lib/types';

// TASKS-01 (P0): the editor loaded the file once and never again, and its Save
// (and Ctrl+S) wrote that stale text back over what a run had written since.

const mutateAsync = vi.fn((arg: { name: string; data: { content?: string } }) => Promise.resolve(arg));
let task: Task;

vi.mock('../hooks/useTasks', () => ({
  useTask: () => ({ data: task, isLoading: false }),
  useOutputFiles: () => ({ data: [] }),
  useRunTask: () => ({ mutate: vi.fn(), isPending: false }),
  useAbortTask: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateTask: () => ({ mutateAsync, isPending: false }),
  useDeleteTask: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteTaskPermanently: () => ({ mutate: vi.fn(), isPending: false }),
  useBrokenSchedules: () => new Map(),
}));
vi.mock('../hooks/useEvents', () => ({ useEvents: () => ({ data: [] }) }));
vi.mock('../hooks/useLogStream', () => ({ useLogStream: () => ({ lines: [] }) }));
vi.mock('../hooks/useTaskStream', () => ({ useTaskStream: () => ({ events: [] }) }));
vi.mock('../hooks/useTaskNavigation', () => ({ useTaskNavigation: () => ({ prevLink: null, nextLink: null, position: 0, total: 0 }) }));
vi.mock('../hooks/useFavorites', () => ({ useFavorites: () => ({ data: [] }), useToggleFavorite: () => vi.fn() }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => () => Promise.resolve(true) }));
vi.mock('../lib/api', () => ({
  fetchTaskLog: vi.fn(() => Promise.resolve({ lines: [] })),
  fetchAgents: vi.fn(() => Promise.resolve([])),
  fetchSkills: vi.fn(() => Promise.resolve([])),
  fetchTemplates: vi.fn(() => Promise.resolve([])),
  fetchTaskTrace: vi.fn(() => Promise.resolve({ events: [] })),
  steerTask: vi.fn(),
}));
vi.mock('../components/task-detail/TaskOutputViewer', () => ({ default: () => null }));
vi.mock('../components/task-detail/FactoryPipelineIndicator', () => ({ default: () => null }));
vi.mock('../components/task-detail/TaskDetailsPanel', () => ({ default: () => null }));
vi.mock('../components/ChatWithThis', () => ({ ChatWithThis: () => null }));
vi.mock('../components/RevealButton', () => ({ default: () => null }));
vi.mock('../components/QuickInsertPalette', () => ({ default: () => null }));
// The editor as a textarea. If the page hands it `onSave`, the real editor draws
// a SECOND Save in its toolbar -- the mock draws it too, so the one-Save test
// below would see it.
vi.mock('../components/markdown/MarkdownEditor', () => ({
  default: ({ content, onChange, onSave }: { content: string; onChange: (v: string) => void; onSave?: () => void }) => (
    <div>
      <textarea aria-label="Task file" value={content} onChange={e => onChange(e.target.value)} />
      {onSave && <button type="button" onClick={onSave}>Editor save (Ctrl+S)</button>}
    </div>
  ),
}));

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  globalThis.fetch = vi.fn(() => Promise.resolve({ json: () => Promise.resolve(null) })) as unknown as typeof fetch;
});
beforeEach(() => {
  mutateAsync.mockClear();
  task = { name: 'a.md', title: 'Alpha', status: 'Paused', content: '# Task: Alpha\nStatus: Paused\n' } as Task;
});
afterEach(cleanup);

const client = new QueryClient();
function ui() {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/tasks/a.md']}>
        <Routes><Route path="/tasks/:name" element={<TaskDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const editor = () => screen.getByLabelText('Task file') as HTMLTextAreaElement;
const ctrlS = () => fireEvent.keyDown(editor(), { key: 's', ctrlKey: true });
const sectionSave = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

describe('TaskDetailPage editor: the server copy and the draft (TASKS-01)', () => {
  it('adopts the server copy when the editor is clean', () => {
    const { rerender } = render(ui());
    expect(editor().value).toBe('# Task: Alpha\nStatus: Paused\n');
    task = { ...task, status: 'Completed', content: '# Task: Alpha\nStatus: Completed\nLast Run: now\n' };
    rerender(ui());
    expect(editor().value).toBe('# Task: Alpha\nStatus: Completed\nLast Run: now\n');
  });

  it('a clean editor saves nothing, from any save path', () => {
    render(ui());
    expect(sectionSave().disabled).toBe(true);
    ctrlS();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('has one Save for its one editor (TASKS-15), and Ctrl+S reaches it', () => {
    render(ui());
    expect(screen.getAllByRole('button', { name: /save/i }).length).toBe(1);
    fireEvent.change(editor(), { target: { value: 'edited' } });
    ctrlS();
    expect(mutateAsync).toHaveBeenCalledWith({ name: 'a.md', data: { content: 'edited' } });
  });

  it('a dirty editor saves its text', () => {
    render(ui());
    fireEvent.change(editor(), { target: { value: '# Task: Alpha\nStatus: Pending\n' } });
    expect(sectionSave().disabled).toBe(false);
    fireEvent.click(sectionSave());
    expect(mutateAsync).toHaveBeenCalledWith({ name: 'a.md', data: { content: '# Task: Alpha\nStatus: Pending\n' } });
  });

  // Ported from master's TaskDetailPage test at the calm merge (2026-10-27): the one
  // behaviour master pinned that this file did not -- a saved edit reads clean again.
  it('an edit saves and then reads clean', async () => {
    render(ui());
    fireEvent.change(editor(), { target: { value: 'edited text' } });
    fireEvent.click(sectionSave());
    expect(mutateAsync).toHaveBeenCalledWith({ name: 'a.md', data: { content: 'edited text' } });
    await waitFor(() => expect(sectionSave().disabled).toBe(true));
  });

  it('dirty + a server change keeps the draft, says so, and refuses a silent overwrite', () => {
    const { rerender } = render(ui());
    fireEvent.change(editor(), { target: { value: 'my edit' } });
    task = { ...task, status: 'Completed', content: '# Task: Alpha\nStatus: Completed\n' };
    rerender(ui());
    expect(editor().value).toBe('my edit');
    expect(screen.getByText(/changed on disk while you were editing/)).toBeTruthy();
    expect(sectionSave().disabled).toBe(true);
    ctrlS();
    expect(mutateAsync).not.toHaveBeenCalled();

    // "Keep mine" is the explicit choice to overwrite; only then can it save.
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    fireEvent.click(sectionSave());
    expect(mutateAsync).toHaveBeenCalledWith({ name: 'a.md', data: { content: 'my edit' } });
  });

  it('"load theirs" drops the draft for the server copy', () => {
    const { rerender } = render(ui());
    fireEvent.change(editor(), { target: { value: 'my edit' } });
    task = { ...task, content: 'server text' };
    rerender(ui());
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine, load theirs' }));
    expect(editor().value).toBe('server text');
    expect(sectionSave().disabled).toBe(true);
  });
});
