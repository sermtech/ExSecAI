// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { projectTaskActions, projectActions, type ProjectTaskHandlers, type ProjectHandlers } from './project-actions';
import { ProjectTaskRow, ProjectTaskControls } from './ProjectTaskRow';
import type { TaskSummary, Project } from '../../lib/types';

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

const th = (): ProjectTaskHandlers => ({
  onOpen: vi.fn(), onRun: vi.fn(), onAbort: vi.fn(), onPause: vi.fn(), onArchive: vi.fn(),
  onDeletePermanently: vi.fn(), onDuplicate: vi.fn(), onMove: vi.fn(),
});

const project = (over: Partial<Project> = {}): Project =>
  ({ name: 'Work', enabled: true, order: 1, taskCount: 3, isDefault: false, ...over }) as Project;

const ph = (): ProjectHandlers => ({
  onRunAll: vi.fn(), onPauseAll: vi.fn(), onResumeAll: vi.fn(), onToggle: vi.fn(), onDelete: vi.fn(),
});

const menuLabels = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map(el => el.textContent?.trim());

describe('projectTaskActions', () => {
  it('lists every secondary action of a pending task, Run left out', () => {
    const labels = projectTaskActions(task(), th(), ['Personal']).map(a => a.label);
    expect(labels).toEqual(['Open task', 'Pause', 'Duplicate', 'Move to Personal', 'Archive', 'Delete permanently']);
  });

  it('offers no Pause and no Move while running, and no Pause when already paused', () => {
    expect(projectTaskActions(task({ status: 'In Progress' }), th(), ['Personal']).map(a => a.label))
      .toEqual(['Open task', 'Duplicate', 'Archive', 'Delete permanently']);
    expect(projectTaskActions(task({ status: 'Paused' }), th(), []).map(a => a.label)).not.toContain('Pause');
  });

  it('marks permanent delete as danger', () => {
    expect(projectTaskActions(task(), th(), []).find(a => a.label === 'Delete permanently')?.danger).toBe(true);
  });
});

describe('projectActions', () => {
  it('lists the bulk actions, the enable toggle and delete', () => {
    expect(projectActions(project(), ph()).map(a => a.label))
      .toEqual(['Run all tasks', 'Pause all tasks', 'Resume paused', 'Disable project', 'Delete project']);
  });

  it('names the toggle by what it will do and never offers deleting the default project', () => {
    const labels = projectActions(project({ enabled: false, isDefault: true }), ph()).map(a => a.label);
    expect(labels).toContain('Enable project');
    expect(labels).not.toContain('Delete project');
  });
});

describe('ProjectTaskRow (phone)', () => {
  it('keeps Run visible, names the overflow after the task, and opens the task from the body', () => {
    const h = th();
    render(<ProjectTaskRow task={task()} moveTargets={['Personal']} handlers={h} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run Daily brief' }));
    expect(h.onRun).toHaveBeenCalledOnce();
    const name = screen.getByText('Daily brief');
    expect(name.getAttribute('title')).toBe('Daily brief');
    fireEvent.click(name);
    expect(h.onOpen).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Daily brief' }));
    expect(menuLabels()).toEqual(['Open task', 'Pause', 'Duplicate', 'Move to Personal', 'Archive', 'Delete permanently']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Personal' }));
    expect(h.onMove).toHaveBeenCalledWith('Personal');
  });
});

describe('ProjectTaskControls (desktop board)', () => {
  it('is Stop plus a named overflow for a running task -- no hover-only cluster', () => {
    const h = th();
    render(<ProjectTaskControls task={task({ status: 'In Progress' })} name="Daily brief" moveTargets={['Personal']} handlers={h} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Daily brief' }));
    expect(h.onAbort).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Daily brief' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(h.onArchive).toHaveBeenCalledOnce();
  });
});
