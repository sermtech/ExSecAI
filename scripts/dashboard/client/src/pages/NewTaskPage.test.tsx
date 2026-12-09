// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import NewTaskPage from './NewTaskPage';
import type { Task } from '../lib/types';

const createTask = vi.fn((_arg: { name: string; content: string; project?: string }) => Promise.resolve({}));
let duplicateTask: Task | undefined;

vi.mock('../hooks/useTasks', () => ({
  useCreateTask: () => ({ mutateAsync: createTask, isPending: false }),
  useTask: (name: string) => ({ data: name ? duplicateTask : undefined }),
  useTasks: () => ({ data: [
    { name: 'Work/weekly-review.md', title: 'Weekly review', status: 'Pending' },
    { name: 'Work/inbox-sweep.md', title: 'Inbox sweep', status: 'Pending' },
  ] }),
}));
vi.mock('../hooks/useProjects', () => ({ useProjects: () => ({ data: [{ name: 'General', isDefault: true }, { name: 'GENERAL' }, { name: 'Work' }] }) }));
vi.mock('../hooks/useModels', () => ({ useModels: () => ({ models: [] }) }));
vi.mock('../hooks/useWorkspaces', () => ({ useWorkspaces: () => ({ data: [{ id: 'fw-a', name: 'Anita' }] }) }));
vi.mock('../lib/api', () => ({ fetchAgents: vi.fn(() => Promise.resolve([])), fetchSkills: vi.fn(() => Promise.resolve([])), fetchTemplates: vi.fn(() => Promise.resolve([])) }));
vi.mock('../components/markdown/MarkdownEditor', () => ({
  default: ({ content, onChange }: { content: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Instructions editor" value={content} onChange={e => onChange(e.target.value)} />
  ),
}));
vi.mock('../components/ModelPicker', () => ({ default: () => <div data-testid="model-picker" /> }));
vi.mock('../components/QuickInsertPalette', () => ({ default: () => null }));

afterEach(cleanup);
beforeEach(() => { createTask.mockClear(); duplicateTask = undefined; });

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

function renderPage(entry = '/tasks/new') {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/tasks/new" element={<><NewTaskPage /><Where /></>} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const editor = () => screen.getByLabelText('Instructions editor') as HTMLTextAreaElement;
const created = () => createTask.mock.calls[0][0];

describe('NewTaskPage', () => {
  // Calm redesign: "Start from" is Blank / Template menu / Duplicate menu and the
  // project is a select; the behaviour guarded is the same -- the chosen
  // template and project are marked.
  it('marks the chosen start and project', () => {
    renderPage();
    const blank = screen.getByRole('button', { name: 'Blank' });
    const tpl = screen.getByRole('button', { name: 'Template' });
    expect(blank.getAttribute('aria-pressed')).toBe('true');
    expect(tpl.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(tpl);
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'Email Triage' }));
    const chosen = screen.getByRole('button', { name: 'Template: Email Triage' });
    expect(chosen.getAttribute('aria-pressed')).toBe('true');
    expect(blank.getAttribute('aria-pressed')).toBe('false');
    expect((screen.getByLabelText('Project') as HTMLSelectElement).value).toBe('General');
  });

  it('labels the name and context fields and shows the derived filename', () => {
    renderPage();
    const name = screen.getByLabelText('Task name') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'My Daily Thing!' } });
    expect(screen.getByText('Saved as my-daily-thing.md')).toBeTruthy();
    expect((screen.getByLabelText('Context profile') as HTMLSelectElement).value).toBe('default');
  });

  it('Duplicate a task prefills through ?duplicate=', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate a task' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Weekly review' }));
    expect(screen.getByTestId('where').textContent).toBe('/tasks/new?duplicate=Work%2Fweekly-review.md');
  });
});

describe('NewTaskPage: Blank is blank and the name is the title (TASKS-07)', () => {
  it('Blank opens with empty instructions, not the reference scaffold', () => {
    renderPage();
    expect(editor().value).toBe('');
  });

  it('a Blank task is titled from the typed name, with the chosen priority', async () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Task name'), { target: { value: 'Tasks phone created' } });
    fireEvent.click(within(screen.getByRole('group', { name: 'Priority' })).getByRole('button', { name: 'High' }));
    fireEvent.change(editor(), { target: { value: 'Check the inbox.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
    expect(created().name).toBe('tasks-phone-created.md');
    expect(created().content).toBe('# Task: Tasks phone created\nStatus: Pending\nPriority: High\n\nCheck the inbox.\n');
  });

  it('Priority is a Low / Medium / High segmented control, Medium by default, pressed neutrally', () => {
    renderPage();
    const group = screen.getByRole('group', { name: 'Priority' });
    const pressed = within(group).getAllByRole('button').filter(b => b.getAttribute('aria-pressed') === 'true');
    expect(pressed.map(b => b.textContent)).toEqual(['Medium']);
    expect(pressed[0].className).not.toMatch(/bg-accent/);
  });

  it('a template takes the typed name as its title and its own priority until changed', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Template' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'News Monitor' }));
    const group = screen.getByRole('group', { name: 'Priority' });
    expect(within(group).getByRole('button', { name: 'Low' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByLabelText('Task name'), { target: { value: 'AI news' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
    expect(created().content.startsWith('# Task: AI news\nStatus: Pending\nPriority: Low\n')).toBe(true);
    expect(created().content).not.toContain('# Task: News Monitor');
  });

  it('the commented scaffold is still offered, as the Reference template', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Template' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: /^Reference/ }));
    expect(editor().value).toContain('# Schedule: daily 8:00 AM');
  });

  it('a duplicate takes the NEW name as its title, not the source title', async () => {
    duplicateTask = { name: 'Work/weekly-review.md', project: 'Work', content: '# Task: Weekly review\nStatus: Completed\nPriority: High\n\nReview the week.\n' } as Task;
    renderPage('/tasks/new?duplicate=Work%2Fweekly-review.md');
    expect((screen.getByLabelText('Task name') as HTMLInputElement).value).toBe('weekly-review-copy');
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
    expect(created().content).toContain('# Task: weekly-review-copy\n');
    expect(created().content).not.toContain('# Task: Weekly review');
  });
});

describe('NewTaskPage: one General (TASKS-18) and a searchable duplicate list (TASKS-28)', () => {
  it('names the TASKS root "No project" so it cannot be confused with a GENERAL folder', () => {
    renderPage();
    const options = [...(screen.getByLabelText('Project') as HTMLSelectElement).options].map(o => [o.value, o.textContent]);
    expect(options).toEqual([['General', 'No project'], ['GENERAL', 'GENERAL'], ['Work', 'Work']]);
  });

  it('the duplicate chooser filters by what you type', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate a task' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search tasks to duplicate' }), { target: { value: 'inbox' } });
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem').map(el => el.textContent);
    expect(items).toEqual(['Inbox sweep']);
  });
});
