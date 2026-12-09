// @vitest-environment jsdom
/**
 * /projects after the calm-redesign test:
 *  - TASKS-20: prompt templates are not tasks. /tasks and the server's project
 *    counts already excluded them; the board counted them, so PROMPTS read 71
 *    on the desktop board and "6 tasks" on the phone card.
 *  - TASKS-39: a disabled project says "Off", not only by dimming.
 *  - TASKS-08: on a phone the project chips are ONE scrolling row and the
 *    status filter lives in a sheet, so task rows are on the first screen.
 */
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Project, TaskSummary } from '../lib/types';

let mobile = false;
const mutation = vi.hoisted(() => () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }));

const tasks: Partial<TaskSummary>[] = vi.hoisted(() => [
  { name: 'PROMPTS/brief.md', title: 'Brief', project: 'PROMPTS', status: 'Pending' },
  { name: 'PROMPTS/prompt-a.md', title: 'Prompt A', project: 'PROMPTS', status: 'Pending', type: 'prompt' },
  { name: 'PROMPTS/prompt-b.md', title: 'Prompt B', project: 'PROMPTS', status: 'Completed', type: 'prompt' },
  { name: 'Work/report.md', title: 'Weekly report', project: 'Work', status: 'Paused' },
  { name: 'Work/mail.md', title: 'Mail sweep', project: 'Work', status: 'Pending' },
]);
const projects: Partial<Project>[] = vi.hoisted((): Partial<Project>[] => [
  { name: 'PROMPTS', enabled: true, order: 0, taskCount: 1, statusCounts: { Pending: 1 } },
  { name: 'Work', enabled: false, order: 1, taskCount: 2, statusCounts: { Paused: 1, Pending: 1 } },
]);

vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => mobile }));
vi.mock('../hooks/useTasks', () => ({
  useTasks: () => ({ data: tasks, isLoading: false }),
  useRunTask: mutation, useAbortTask: mutation, useUpdateTask: mutation, useDeleteTask: mutation,
  useDeleteTaskPermanently: mutation, useMoveTask: mutation,
}));
vi.mock('../hooks/useProjects', () => ({
  useProjects: () => ({ data: projects, isLoading: false }),
  useCreateProject: mutation, useUpdateProject: mutation, usePauseProject: mutation,
  useResumeProject: mutation, useRunProject: mutation, useDeleteProject: mutation,
}));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => () => Promise.resolve(false) }));

import ProjectsPage from './ProjectsPage';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => { cleanup(); localStorage.clear(); });

const renderPage = () => render(<MemoryRouter><ProjectsPage /></MemoryRouter>);

describe('desktop board', () => {
  it('counts tasks, not prompt templates (TASKS-20)', () => {
    mobile = false;
    renderPage();
    // The column's count sits right after its name.
    expect(screen.getByRole('heading', { name: 'PROMPTS' }).nextElementSibling?.textContent).toBe('1');
    expect(screen.queryByText('Prompt A')).toBeNull();
    expect(screen.getByText('Brief')).toBeTruthy();
  });

  it('says "Off" on a disabled project (TASKS-39)', () => {
    mobile = false;
    renderPage();
    const column = screen.getByRole('heading', { name: 'Work' }).parentElement!;
    expect(within(column).getByText('Off')).toBeTruthy();
  });
});

describe('phone', () => {
  it('keeps the project chips on one scrolling row (TASKS-08)', () => {
    mobile = true;
    renderPage();
    const nav = screen.getByRole('navigation', { name: 'Projects' });
    expect(nav.className).toContain('overflow-x-auto');
    expect(nav.className).not.toContain('flex-wrap');
  });

  it('opens a project with its rows first and the status filter in a sheet (TASKS-08)', () => {
    mobile = true;
    renderPage();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Projects' })).getByRole('button', { name: 'Work' }));
    // No strip of seven status pills above the rows.
    expect(screen.queryByRole('group', { name: 'Filter by status' })).toBeNull();
    expect(screen.getByText('Weekly report')).toBeTruthy();
    expect(screen.getByText('Mail sweep')).toBeTruthy();
    expect(screen.getByText('Off')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Filter and sort/ }));
    const sheet = screen.getByRole('dialog', { name: 'Filter and sort tasks' });
    fireEvent.click(within(sheet).getByRole('radio', { name: /Paused/ }));
    expect(screen.getByText('Weekly report')).toBeTruthy();
    expect(screen.queryByText('Mail sweep')).toBeNull();
  });
});
