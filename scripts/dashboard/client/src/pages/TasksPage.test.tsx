// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import TasksPage from './TasksPage';
import type { TaskSummary } from '../lib/types';

const run = vi.fn();
const update = vi.fn();
let mobile = false;

const BASE: TaskSummary[] = [
  { name: 'GENERAL/a.md', title: 'Alpha', project: 'GENERAL', status: 'Pending', priority: 'High' },
  { name: 'GENERAL/b.md', title: 'Bravo', project: 'GENERAL', status: 'Completed', priority: 'Low' },
] as TaskSummary[];
let TASKS: TaskSummary[] = BASE;
let BROKEN = new Map<string, string>();

vi.mock('../hooks/useTasks', () => ({
  useTasks: () => ({ data: TASKS, isLoading: false, sseConnected: true, sseLastUpdate: 0 }),
  useRunTask: () => ({ mutate: run }),
  useAbortTask: () => ({ mutate: vi.fn() }),
  useUpdateTask: () => ({ mutate: update }),
  useDeleteTask: () => ({ mutate: vi.fn() }),
  useDeleteTaskPermanently: () => ({ mutate: vi.fn() }),
  useMoveTask: () => ({ mutate: vi.fn() }),
  useBrokenSchedules: () => BROKEN,
}));
vi.mock('../hooks/useProjects', () => ({
  useProjects: () => ({ data: [{ name: 'PROMPTS' }, { name: 'General', isDefault: true }, { name: 'GENERAL' }, { name: 'WORK' }] }),
}));
vi.mock('../hooks/useFavorites', () => ({ useFavorites: () => ({ data: [] }), useToggleFavorite: () => vi.fn() }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => mobile }));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => () => Promise.resolve(true) }));

beforeAll(() => {
  // jsdom has no layout; useKeyboardNav scrolls the highlighted row into view.
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
beforeEach(() => { run.mockClear(); update.mockClear(); localStorage.clear(); TASKS = BASE; BROKEN = new Map(); });
afterEach(cleanup);

function renderPage() {
  render(
    <MemoryRouter initialEntries={['/tasks']}>
      <Routes>
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/projects" element={<div>PROJECTS BOARD</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('TasksPage: List | Board', () => {
  it('List is the current view and Board opens /projects', () => {
    mobile = false;
    renderPage();
    const views = screen.getByRole('group', { name: 'Tasks view' });
    expect(within(views).getByText('List').closest('[aria-current]')?.getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(views).getByRole('link', { name: 'Board' }));
    expect(screen.getByText('PROJECTS BOARD')).toBeTruthy();
  });
});

describe('TasksPage: status is an icon and a word, priority a word', () => {
  it('desktop rows spell the status and the priority', () => {
    mobile = false;
    renderPage();
    const row = screen.getByRole('link', { name: 'Alpha' }).closest('tr')!;
    expect(within(row).getByText('Pending')).toBeTruthy();
    expect(within(row).getByText('High')).toBeTruthy();
    expect(row.className).not.toMatch(/border-l-|bg-\[var\(--status/);
  });
});

describe('TasksPage on a phone: the Select chip (B-010 gap)', () => {
  it('enters selection mode, selects rows by tap and shows the bulk bar', () => {
    mobile = true;
    renderPage();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.length).toBe(2);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
    const bar = screen.getByRole('toolbar', { name: 'Bulk actions' });
    expect(within(bar).getByText('1 selected')).toBeTruthy();
    fireEvent.click(within(bar).getByRole('button', { name: 'Run' }));
    expect(run).toHaveBeenCalledWith('GENERAL/a.md');
  });

  it('Done leaves selection mode and clears it', () => {
    mobile = true;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Bravo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).toBeNull();
  });

  it('filters, project and sort live in one sheet', () => {
    mobile = true;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^Filter and sort/ }));
    const sheet = screen.getByRole('dialog', { name: 'Filter and sort tasks' });
    fireEvent.click(within(sheet).getByRole('radio', { name: /Completed/ }));
    expect(screen.queryByText('Alpha')).toBeNull();
    expect(screen.getByText('Bravo')).toBeTruthy();
  });

  it('picking a status applies it AND closes the sheet: one tap, not three (TASKS-11)', () => {
    mobile = true;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^Filter and sort/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Filter and sort tasks' })).getByRole('radio', { name: /Completed/ }));
    expect(screen.queryByRole('dialog', { name: 'Filter and sort tasks' })).toBeNull();
  });

  it('Select all selects every listed row (TASKS-09)', () => {
    mobile = true;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(within(screen.getByRole('toolbar', { name: 'Bulk actions' })).getByText('2 selected')).toBeTruthy();
  });
});

describe('TasksPage: statuses the pills do not name (TASKS-32)', () => {
  it('an Other pill counts and filters them, so the pills add up to All', () => {
    mobile = false;
    TASKS = [...BASE, { name: 'x.md', title: 'Xray', project: 'General', status: 'Unknown' }, { name: 'y.md', title: 'Yank', project: 'General', status: 'Done' }] as TaskSummary[];
    renderPage();
    const pills = screen.getByRole('group', { name: 'Filter by status' });
    const other = within(pills).getByRole('button', { name: /^Other/ });
    expect(other.textContent).toContain('2');
    fireEvent.click(other);
    expect(screen.getByText('Xray')).toBeTruthy();
    expect(screen.getByText('Yank')).toBeTruthy();
    expect(screen.queryByText('Alpha')).toBeNull();
  });
});

describe('TasksPage: projects as move targets and filters (TASKS-17, TASKS-18)', () => {
  it('never offers PROMPTS, and names the TASKS root "No project" once', () => {
    mobile = false;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Alpha' }));
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem').map(el => el.textContent?.trim());
    expect(items).not.toContain('Move to PROMPTS');
    expect(items).toContain('Move to No project');
    expect(items).toContain('Move to WORK');
    const options = [...(screen.getByLabelText('Filter by project') as HTMLSelectElement).options].map(o => o.textContent);
    expect(options).toEqual(['All projects', 'No project', 'GENERAL', 'WORK']);
  });
});

describe('TasksPage: a "null" Last Run (TASKS-29)', () => {
  it('shows no last run instead of "NaNd ago"', () => {
    mobile = true;
    TASKS = [{ ...BASE[0], lastRun: 'null' }] as TaskSummary[];
    renderPage();
    expect(document.body.textContent).not.toMatch(/NaN/);
    cleanup();
    mobile = false;
    renderPage();
    expect(document.body.textContent).not.toMatch(/NaN/);
  });
});

describe('TasksPage: broken schedules are flagged on the row (TASKS-24)', () => {
  it('desktop and phone', () => {
    BROKEN = new Map([['GENERAL/a.md', 'Unrecognized schedule format: "every banana"']]);
    TASKS = [{ ...BASE[0], schedule: 'every banana' }, BASE[1]] as TaskSummary[];
    mobile = false;
    renderPage();
    const row = screen.getByRole('link', { name: 'Alpha' }).closest('tr')!;
    expect(within(row).getByText('Broken schedule')).toBeTruthy();
    cleanup();
    mobile = true;
    renderPage();
    expect(screen.getByText('Broken schedule')).toBeTruthy();
  });
});

describe('TasksPage: keyboard (TASKS-33, CROSS-09)', () => {
  it('sorts from a real button in each column header', () => {
    mobile = false;
    renderPage();
    const sortName = within(screen.getAllByRole('row')[0]).getByRole('button', { name: 'Name' });
    expect(sortName.closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    fireEvent.click(sortName);
    expect(sortName.closest('th')?.getAttribute('aria-sort')).toBe('descending');
  });

  it('the table is ONE tab stop: one row is tabbable, its controls are not', () => {
    mobile = false;
    renderPage();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.filter(r => r.tabIndex === 0)).toHaveLength(1);
    const inner = rows.flatMap(r => [...r.querySelectorAll<HTMLElement>('a, button, [role="checkbox"]')]);
    expect(inner.length).toBeGreaterThan(0);
    expect(inner.filter(el => el.tabIndex !== -1)).toHaveLength(0);
  });

  it('arrow keys move between rows; right and left move through the controls of a row', () => {
    mobile = false;
    renderPage();
    const [first, second] = screen.getAllByRole('row').slice(1);
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    expect(second.tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);
    fireEvent.keyDown(second, { key: 'ArrowRight' });
    const firstControl = document.activeElement as HTMLElement;
    expect(second.contains(firstControl)).toBe(true);
    fireEvent.keyDown(firstControl, { key: 'ArrowRight' });
    expect(document.activeElement).not.toBe(firstControl);
    expect(second.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(document.activeElement).toBe(second);
  });
});
