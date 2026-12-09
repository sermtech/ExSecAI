// @vitest-environment jsdom
/**
 * Home, "the bench" (calm redesign, 2026-10-27): the summary sentence and facts
 * line, "Needs you" from real data only, the empty state carrying the old Quick
 * actions, and `/bench?services=open` opening the Services list.
 *
 * Calm-test fixes (2026-10-27): with the server unreachable Home says so ONCE
 * and states no empty fact (HOME-01); while loading, sections draw skeletons
 * (HOME-02); a failing status poll over loaded data says how old it is
 * (HOME-03); the page reflows on its own width (HOME-07 / CHAT-07); and the
 * sentence does not wait for `/api/status` (CROSS-16).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SystemStatus, TaskSummary } from '../lib/types';

type Q = { data: unknown; isError?: boolean; dataUpdatedAt?: number };
const state = vi.hoisted(() => ({
  tasks: [] as unknown[],
  status: undefined as unknown,
  servicesProps: [] as unknown[],
  /** Per-hook overrides; absent = loaded with the defaults below. */
  q: {} as Record<string, unknown>,
}));
const pick = (name: string, fallback: unknown) => (name in state.q ? state.q[name] : fallback);
vi.mock('../hooks/useEvents', () => ({
  useStatus: () => pick('status', { data: state.status, isError: false, dataUpdatedAt: Date.now() }),
  useActivities: () => pick('activities', { data: [] }),
  useSchedule: () => pick('schedule', { data: [] }),
  useSchedulerStatus: () => pick('scheduler', { data: { enabled: true, jobs: [] } }),
}));
vi.mock('../hooks/useTasks', () => ({ useTasks: () => pick('tasks', { data: state.tasks, isLoading: false }) }));
vi.mock('../hooks/useRalphLoops', () => ({ useRalphLoops: () => pick('loops', { data: [] }) }));
vi.mock('../hooks/useAutomations', () => ({ useAutomations: () => pick('automations', { data: [], isLoading: false }) }));
vi.mock('../components/home/useAllWorkspaceThreads', () => ({
  useAllWorkspaceThreads: () => pick('threads', { threads: [], isLoading: false, isError: false }),
}));
vi.mock('../components/HeartbeatMonitor', () => ({ default: () => null }));
vi.mock('../components/ServicesPanel', () => ({
  default: (props: { openRequest: string | null }) => { state.servicesProps.push(props); return null; },
}));

import BenchPage from './BenchPage';

const STATUS: SystemStatus = {
  isRunning: false,
  taskCounts: { pending: 17, inProgress: 0, completed: 19, failed: 2 },
  dailyCost: { today: 2.91, budget: 0, budgetEnabled: false, remaining: 0, sessionCount: 1 } as SystemStatus['dailyCost'],
};
const task = (over: Partial<TaskSummary>): TaskSummary => ({ name: 'G/x.md', project: 'GENERAL', status: 'Pending', priority: 'Medium', ...over });

const renderAt = (url = '/bench') => render(<MemoryRouter initialEntries={[url]}><BenchPage /></MemoryRouter>);

const failed: Q = { data: undefined, isError: true };
const loading: Q = { data: undefined, isError: false };
/** Every empty-state sentence Home can say; none may appear when the data is not known. */
const EMPTY_FACTS = [
  'Nothing needs you.', 'Nothing needs you', 'Nothing is running right now.', 'No scheduled tasks', 'No recent activity',
];
const expectNoEmptyFacts = () => {
  for (const text of EMPTY_FACTS) expect(screen.queryByText(text), text).toBeNull();
};

beforeEach(() => { state.status = STATUS; state.tasks = []; state.servicesProps = []; state.q = {}; });
afterEach(cleanup);

describe('Home bench', () => {
  it('lists real needs-you items and says the count in the sentence', () => {
    state.tasks = [
      task({ name: 'GENERAL/oauth.md', priority: 'High', title: 'Re-authorize google-all OAuth' }),
      task({ name: 'GENERAL/routine.md', priority: 'Medium', title: 'Routine' }),
    ];
    renderAt();
    expect(screen.getByText('1 thing needs you.')).toBeTruthy();
    const section = screen.getByRole('region', { name: 'Needs you' });
    const link = within(section).getByRole('link', { name: /Re-authorize google-all OAuth/ });
    expect(link.getAttribute('href')).toBe('/tasks/by-name/GENERAL/oauth.md');
    expect(within(section).queryByText('Routine')).toBeNull();
    expect(within(section).getByRole('link', { name: /17\s+pending tasks/ }).getAttribute('href')).toBe('/tasks?status=Pending');
  });

  it('with items, the Needs-you header carries a quiet New task link (HOME-08)', () => {
    state.tasks = [task({ name: 'GENERAL/oauth.md', priority: 'High', title: 'Re-authorize' })];
    renderAt();
    const section = screen.getByRole('region', { name: 'Needs you' });
    const link = within(section).getByRole('link', { name: 'New task' });
    expect(link.getAttribute('href')).toBe('/tasks/new');
    expect(link.className).not.toMatch(/bg-accent/);
  });

  it('with nothing waiting, shows the empty state with New task and View schedule', () => {
    renderAt();
    expect(screen.getByText('Nothing needs you.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New task' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View schedule' })).toBeTruthy();
    // The empty state already has New task: the header link would be a second one.
    expect(within(screen.getByRole('region', { name: 'Needs you' })).queryByRole('link', { name: 'New task' })).toBeNull();
  });

  it('the facts line keeps spend, sessions and the all-time totals as links', () => {
    renderAt();
    expect(screen.getByText('$2.91')).toBeTruthy();
    expect(screen.getByRole('link', { name: /19\s*completed/ }).getAttribute('href')).toBe('/tasks?status=Completed');
    const failedLink = screen.getByRole('link', { name: /2\s*failed/ });
    expect(failedLink.getAttribute('href')).toBe('/tasks?status=Failed');
    expect(failedLink.className).toMatch(/text-err/);
    expect(screen.getByText(/all time/)).toBeTruthy();
  });

  it('the facts links grow their tap area with a pseudo-element, not min-height, and ", all time" hugs "failed" (HOME-06)', () => {
    renderAt();
    const links = [screen.getByRole('link', { name: /19\s*completed/ }), screen.getByRole('link', { name: /2\s*failed/ })];
    for (const link of links) {
      expect(link.className).not.toMatch(/min-h-11|inline-flex/);
      expect(link.className).toMatch(/coarse:before:absolute/);
    }
    expect(links[1].parentElement!.textContent).toMatch(/failed, all time$/);
  });

  it('a budget that is set but switched off says so and links to its setting (CROSS-12)', () => {
    state.status = { ...STATUS, dailyCost: { ...STATUS.dailyCost, budget: 5, budgetEnabled: false, remaining: -1 } };
    renderAt();
    const link = screen.getByRole('link', { name: 'Budget off ($5.00 set)' });
    expect(link.getAttribute('href')).toBe('/settings?section=budget');
    expect(screen.queryByText(/no budget set/)).toBeNull();
  });

  it('no budget at all still says "no budget set", linked to the same setting', () => {
    renderAt();
    expect(screen.getByRole('link', { name: 'no budget set' }).getAttribute('href')).toBe('/settings?section=budget');
  });

  it('/bench?services=open asks the Services panel to open; plain /bench does not', () => {
    renderAt('/bench?services=open');
    expect((state.servicesProps.at(-1) as { openRequest: string | null }).openRequest).toEqual(expect.any(String));
    cleanup(); state.servicesProps = [];
    renderAt('/bench');
    expect((state.servicesProps.at(-1) as { openRequest: string | null }).openRequest).toBeNull();
  });

  it('/bench?services=open waits for the sections above it to load before asking it to scroll (HOME-12)', () => {
    state.q = { tasks: loading };
    renderAt('/bench?services=open');
    expect((state.servicesProps.at(-1) as { openRequest: string | null }).openRequest).toBeNull();
  });
});

describe('Home when the data is not there', () => {
  it('server unreachable: ONE notice, no empty fact, no sections (HOME-01)', () => {
    state.q = {
      status: { data: undefined, isError: true, dataUpdatedAt: 0 },
      tasks: failed, automations: failed, activities: failed, schedule: failed, scheduler: failed, loops: failed,
      threads: { threads: [], isLoading: false, isError: true },
    };
    renderAt();
    expect(screen.getAllByText(/Can't reach the server/)).toHaveLength(1);
    expectNoEmptyFacts();
    expect(screen.queryByText(/Auto off/)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    expect(state.servicesProps).toHaveLength(0);
    expect(screen.getAllByRole('heading', { level: 1 }).length).toBeGreaterThan(0);
  });

  it('loading: Running, Next and Done recently draw skeletons, not empty facts (HOME-02)', () => {
    state.q = { tasks: loading, loops: loading, activities: loading, schedule: loading, threads: { threads: [], isLoading: true, isError: false } };
    renderAt();
    expectNoEmptyFacts();
    for (const name of ['Running', 'Next', 'Done recently']) {
      const region = screen.getByRole('region', { name });
      expect(region.querySelector('[aria-busy="true"]'), name).not.toBeNull();
    }
  });

  it('a failing status poll over loaded data says how old it is (HOME-03)', () => {
    state.q = { status: { data: STATUS, isError: true, dataUpdatedAt: Date.now() - 40_000 } };
    renderAt();
    expect(screen.getByText(/Updated 4\ds ago/)).toBeTruthy();
    expect(screen.getByText(/reconnecting/)).toBeTruthy();
    expect(screen.queryByText(/Can't reach the server/)).toBeNull();
  });

  it('one source failing: the notice names it and that section claims nothing', () => {
    state.q = { tasks: failed };
    renderAt();
    expect(screen.getByText(/Couldn't load tasks/)).toBeTruthy();
    // Needs you and Running read the task list; the schedule loaded, so Next may speak.
    for (const text of ['Nothing needs you.', 'Nothing needs you', 'Nothing is running right now.']) expect(screen.queryByText(text), text).toBeNull();
    expect(screen.getByText('No scheduled tasks')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Needs you' })).getByText('Not loaded')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Running' })).getByText('Not loaded')).toBeTruthy();
  });

  it('the sentence does not wait for /api/status (CROSS-16)', () => {
    state.q = { status: loading };
    state.tasks = [task({ name: 'GENERAL/oauth.md', priority: 'High', title: 'Re-authorize' })];
    renderAt();
    expect(screen.getByText('1 thing needs you.')).toBeTruthy();
  });
});

describe('Home layout', () => {
  it('reflows on its own width, not the viewport: @container on the page root, two columns only when they fit (HOME-07)', () => {
    const { container } = renderAt();
    const root = container.firstElementChild as HTMLElement;
    expect(root.className.split(/\s+/)).toContain('@container');
    const grid = root.querySelector('[data-home-grid]') as HTMLElement;
    expect(grid.className).toMatch(/@min-\[880px\]:grid/);
    expect(grid.className).not.toMatch(/(^|\s)lg:grid/);
  });
});
