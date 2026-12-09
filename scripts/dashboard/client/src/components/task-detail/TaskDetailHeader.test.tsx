// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskDetailHeader from './TaskDetailHeader';
import TaskDetailsPanel from './TaskDetailsPanel';
import type { Task, AgentSummary } from '../../lib/types';

vi.mock('../../lib/api', () => ({ updateTask: vi.fn(() => Promise.resolve({})) }));
vi.mock('../../contexts/confirm-context-value', () => ({ useConfirm: () => () => Promise.resolve(true) }));

afterEach(cleanup);

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

const task = { name: 'GENERAL/find-boston-events.md', title: 'Find Boston Events', project: 'GENERAL',
  status: 'Completed', priority: 'Medium', agent: 'research-analyst', content: '' } as unknown as Task;
const agents = [{ name: 'research-analyst', role: 'Research' }, { name: 'writer', role: 'Writes' }] as unknown as AgentSummary[];

function renderHeader(over: Partial<Parameters<typeof TaskDetailHeader>[0]> = {}) {
  const props = {
    task, agents, onRun: vi.fn(), onAbort: vi.fn(), onArchive: vi.fn(), onDeletePermanently: vi.fn(),
    onAgentUpdate: vi.fn(), isRunPending: false, isAbortPending: false, isArchivePending: false,
    isDeletePermanentlyPending: false, prevLink: '/tasks/by-name/GENERAL/a.md', nextLink: null,
    navPosition: { current: 2, total: 12 }, ...over,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><TaskDetailHeader {...props} /></MemoryRouter>
    </QueryClientProvider>,
  );
  return props;
}

describe('TaskDetailHeader', () => {
  it('names the previous/next controls and disables the missing one', () => {
    renderHeader();
    expect(screen.getByRole('button', { name: 'Previous task (Alt+Left)' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next task (Alt+Right)' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps Archive and Delete permanently in the task overflow menu', () => {
    const p = renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Find Boston Events' }));
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem').map(el => el.textContent?.trim());
    expect(items).toEqual(['Archive', 'Delete permanently']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(p.onArchive).toHaveBeenCalledOnce();
    expect(p.onDeletePermanently).not.toHaveBeenCalled();
  });

  it('shows the reason a run failed under the status (TASKS-12)', () => {
    renderHeader({ task: { ...task, status: 'Failed' } as Task, failureReason: 'Model x is not in the model registry' });
    expect(screen.getByText('Model x is not in the model registry')).toBeTruthy();
  });

  it('flags a broken schedule beside the status (TASKS-24)', () => {
    renderHeader({ brokenSchedule: 'Unrecognized schedule format: "every banana"' });
    expect(screen.getByText('Broken schedule').getAttribute('title')).toBe('Unrecognized schedule format: "every banana"');
  });

  it('spells the status and the priority on the meta line', () => {
    renderHeader();
    expect(screen.getByText('Completed')).toBeTruthy();
    expect(screen.getByText('Medium')).toBeTruthy();
  });
});

// The agent picker moved from the header's badge row into the Details panel
// (calm redesign); the behaviour it guards is unchanged.
describe('TaskDetailsPanel', () => {
  it('opens the agent picker as a menu that Escape dismisses', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><TaskDetailsPanel task={task} agents={agents} onAgentUpdate={vi.fn()} /></MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Assign agent: research-analyst/ }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(el => el.querySelector('div')?.textContent)).toEqual(['research-analyst', 'writer']);
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('flags a broken schedule in the Schedule row (TASKS-24)', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TaskDetailsPanel task={{ ...task, schedule: 'every banana' } as Task} agents={agents} onAgentUpdate={vi.fn()} brokenSchedule="Unrecognized schedule format" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText('every banana')).toBeTruthy();
    expect(screen.getByText('Broken schedule')).toBeTruthy();
  });
});
