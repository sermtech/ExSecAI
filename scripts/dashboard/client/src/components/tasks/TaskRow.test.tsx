// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { TaskRow, TaskActionsMenu, TaskPrimaryAction } from './TaskRow';
import { taskActions, type TaskRowHandlers } from './task-actions';
import type { TaskSummary } from '../../lib/types';

afterEach(cleanup);

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

const task = (over: Partial<TaskSummary> = {}): TaskSummary => ({
  name: 'Work/daily-brief.md', title: 'Daily brief', project: 'Work',
  status: 'Pending', priority: 'High', ...over,
});

const handlers = (): TaskRowHandlers => ({
  onOpen: vi.fn(), onRun: vi.fn(), onAbort: vi.fn(), onReset: vi.fn(),
  onArchive: vi.fn(), onDeletePermanently: vi.fn(), onMove: vi.fn(), onToggleFavorite: vi.fn(),
});

const menuLabels = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map(el => el.textContent?.trim());

describe('taskActions', () => {
  it('lists every secondary action and leaves Run out of the menu', () => {
    const labels = taskActions(task(), handlers(), { favorited: false, moveTargets: ['Personal'] }).map(a => a.label);
    expect(labels).toEqual([
      'View outputs', 'Add to favorites', 'Reset to Pending', 'Move to Personal', 'Archive', 'Delete permanently',
    ]);
    expect(labels).not.toContain('Run');
  });

  it('offers no move while a task is running, and names the favourite state', () => {
    const labels = taskActions(task({ status: 'In Progress' }), handlers(), { favorited: true, moveTargets: ['Personal'] }).map(a => a.label);
    expect(labels).toContain('Remove from favorites');
    expect(labels.some(l => l?.startsWith('Move to'))).toBe(false);
  });

  it('marks permanent delete as danger', () => {
    const del = taskActions(task(), handlers(), { favorited: false, moveTargets: [] }).find(a => a.label === 'Delete permanently');
    expect(del?.danger).toBe(true);
  });
});

describe('TaskPrimaryAction', () => {
  it('is Run, named after the task, for a task that is not running', () => {
    const h = handlers();
    render(<TaskPrimaryAction task={task()} name="Daily brief" handlers={h} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run Daily brief' }));
    expect(h.onRun).toHaveBeenCalledOnce();
  });

  it('is Stop for a running task', () => {
    const h = handlers();
    render(<TaskPrimaryAction task={task({ status: 'In Progress' })} name="Daily brief" handlers={h} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Daily brief' }));
    expect(h.onAbort).toHaveBeenCalledOnce();
  });
});

describe('TaskRow (phone)', () => {
  it('keeps Run visible outside the overflow menu and names the menu after the task', () => {
    render(<TaskRow task={task()} favorited={false} moveTargets={['Personal']} handlers={handlers()} />);
    expect(screen.getByRole('button', { name: 'Run Daily brief' })).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'More actions for Daily brief' })).toBeTruthy();
  });

  it('opens the detail from the row body and keeps the full name on a title', () => {
    const h = handlers();
    render(<TaskRow task={task()} favorited={false} moveTargets={[]} handlers={h} />);
    const name = screen.getByText('Daily brief');
    expect(name.getAttribute('title')).toBe('Daily brief');
    fireEvent.click(name);
    expect(h.onOpen).toHaveBeenCalledOnce();
  });

  it('runs every secondary action from the menu', () => {
    const h = handlers();
    render(<TaskRow task={task()} favorited={false} moveTargets={['Personal']} handlers={h} />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Daily brief' }));
    expect(menuLabels()).toEqual([
      'View outputs', 'Add to favorites', 'Reset to Pending', 'Move to Personal', 'Archive', 'Delete permanently',
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Personal' }));
    expect(h.onMove).toHaveBeenCalledWith('Personal');
  });

  it('falls back to the file name when there is no title', () => {
    render(<TaskRow task={task({ title: undefined })} favorited={false} moveTargets={[]} handlers={handlers()} />);
    expect(screen.getByRole('button', { name: /^More actions for / })).toBeTruthy();
  });
});

describe('TaskActionsMenu (table)', () => {
  it('is a named icon button whose menu carries the same actions', () => {
    const h = handlers();
    render(<TaskActionsMenu task={task()} name="Daily brief" favorited={false} moveTargets={[]} handlers={h} />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Daily brief' }));
    expect(menuLabels()).toEqual(['View outputs', 'Add to favorites', 'Reset to Pending', 'Archive', 'Delete permanently']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(h.onArchive).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
