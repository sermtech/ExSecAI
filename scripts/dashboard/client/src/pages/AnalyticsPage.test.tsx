// @vitest-environment jsdom
/**
 * /analytics date range on a finger (design Rule H2): four 28px buttons became a
 * named segmented group whose segments are 44px tall on touch and say which
 * range is on; the choice still drives the queries.
 *
 * Today's budget (calm redesign): where spend sits against the budget is a WORD
 * and a colour, never the colour alone, and a disabled budget says so instead of
 * printing a budget nothing enforces.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import type { ReactElement } from 'react';

type Summary = { today: number; budget: number; budgetEnabled: boolean; remaining: number; sessionCount: number };

const hooks = vi.hoisted(() => ({
  useDailyCosts: vi.fn(() => ({ data: [] })),
  useCostSummary: vi.fn((): { data: Summary | undefined } => ({ data: undefined })),
  useAnalytics: vi.fn((_days: number): { data: unknown } => ({ data: undefined })),
}));
vi.mock('../hooks/useEvents', () => hooks);
// The category axis of Cost per task, as the page configured it.
const axis = vi.hoisted(() => ({ width: undefined as number | undefined, format: undefined as ((l: string) => string) | undefined }));
vi.mock('recharts', () => {
  const Stub = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  const YAxis = (p: { type?: string; width?: number; tickFormatter?: (l: string) => string }) => {
    if (p.type === 'category') { axis.width = p.width; axis.format = p.tickFormatter; }
    return null;
  };
  return { BarChart: Stub, Bar: Stub, XAxis: Stub, YAxis, CartesianGrid: Stub, Tooltip: Stub, ResponsiveContainer: Stub, LineChart: Stub, Line: Stub, PieChart: Stub, Pie: Stub, Cell: Stub };
});

import AnalyticsPage from './AnalyticsPage';

const render = (ui: ReactElement) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>);

installMatchMedia(false);
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('AnalyticsPage date range', () => {
  it('is a named group whose segments say which range is on', () => {
    render(<AnalyticsPage />);
    expect(screen.getByRole('group', { name: 'Date range' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '30d' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '7d' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('segments are 28px for a mouse and 44px on touch', () => {
    render(<AnalyticsPage />);
    for (const name of ['7d', '30d', '90d', 'All']) {
      expect(cls(screen.getByRole('button', { name }))).toEqual(expect.arrayContaining(['h-7', 'coarse:min-h-11', 'coarse:min-w-12']));
    }
  });

  it('choosing a range re-queries with it', () => {
    render(<AnalyticsPage />);
    fireEvent.click(screen.getByRole('button', { name: '7d' }));
    expect(hooks.useAnalytics).toHaveBeenLastCalledWith(7);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(hooks.useAnalytics).toHaveBeenLastCalledWith(0);
    expect(hooks.useDailyCosts).toHaveBeenLastCalledWith(9999);
  });
});

describe("AnalyticsPage today's budget", () => {
  const summary = (over: Partial<Summary>) => hooks.useCostSummary.mockReturnValue({
    data: { today: 2, budget: 10, budgetEnabled: true, remaining: 8, sessionCount: 3, ...over },
  });

  it('a budget that is set but switched off says so, names the amount, and links to its settings', () => {
    // CROSS-12 / LIBA-16: "no budget set" was false -- $5 was set, only off.
    summary({ today: 2.96, budget: 5, budgetEnabled: false, remaining: -1, sessionCount: 55 });
    const { container } = render(<AnalyticsPage />);
    expect(screen.queryByText(/no budget set/)).toBeNull();
    expect(container.textContent).toMatch(/Budget off \(\$5\.00 set\)/);
    expect(screen.getByRole('link', { name: 'Budget settings' }).getAttribute('href')).toBe('/settings?section=budget');
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByText('$2.96')).toBeTruthy();
  });

  it('no budget amount at all says no budget is set and links to the budget section', () => {
    summary({ today: 1, budget: 0, budgetEnabled: false, remaining: -1 });
    render(<AnalyticsPage />);
    expect(screen.getByText(/no budget set/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Set a budget' }).getAttribute('href')).toBe('/settings?section=budget');
  });

  it('an ordinary day shows spend against the budget with no warning word', () => {
    summary({ today: 2, budget: 10, remaining: 8 });
    render(<AnalyticsPage />);
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('20');
    expect(screen.queryByText('Near budget')).toBeNull();
    expect(screen.queryByText('Over budget')).toBeNull();
  });

  it('past 80% says Near budget in words, not only in colour', () => {
    summary({ today: 9, budget: 10, remaining: 1 });
    render(<AnalyticsPage />);
    expect(screen.getByText('Near budget').className).toMatch(/text-warn/);
    expect(cls(screen.getByRole('meter').firstElementChild!)).toContain('bg-warn');
  });

  it('past the budget says Over budget and caps the bar', () => {
    summary({ today: 12, budget: 10, remaining: -2 });
    render(<AnalyticsPage />);
    expect(screen.getByText('Over budget').className).toMatch(/text-err/);
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('100');
  });
});

describe('AnalyticsPage cost by day', () => {
  it('says so when no daily cost is recorded, instead of drawing an empty grid', () => {
    render(<AnalyticsPage />);
    expect(screen.getByText('No daily cost recorded in this range')).toBeTruthy();
  });
});

const ANALYTICS = (over: Record<string, unknown> = {}) => ({
  successRate: { completed: 0, failed: 0, total: 0 },
  tokensByDate: [],
  costPerTask: [],
  recentRuns: [],
  summaryStats: { totalCost: 7845.74, totalRuns: 10, runCost: 10, avgCostPerRun: 1, avgTokensPerRun: 1, totalInputTokens: 0, totalOutputTokens: 0 },
  chatTurns: { count: 0, cost: 0, inputTokens: 0, outputTokens: 0 },
  ...over,
});

describe('AnalyticsPage honest empty states (LIBA-03)', () => {
  it('a total with no daily rows says the breakdown is unavailable, not that nothing was spent', () => {
    hooks.useAnalytics.mockReturnValue({ data: ANALYTICS() });
    render(<AnalyticsPage />);
    expect(screen.queryByText('No daily cost recorded in this range')).toBeNull();
    expect(screen.getByText(/Daily breakdown unavailable/)).toBeTruthy();
  });
});

describe('AnalyticsPage runs vs chat turns (LIBA-05)', () => {
  it('names the chat turns beside Runs when the server counts them apart', () => {
    hooks.useAnalytics.mockReturnValue({ data: ANALYTICS({ chatTurns: { count: 7249, cost: 7000.5, inputTokens: 0, outputTokens: 0 } }) });
    render(<AnalyticsPage />);
    expect(screen.getByText(`plus ${(7249).toLocaleString()} chat turns ($7000.50)`)).toBeTruthy();
  });

  it('says nothing about chat turns when there were none', () => {
    hooks.useAnalytics.mockReturnValue({ data: ANALYTICS() });
    render(<AnalyticsPage />);
    expect(screen.queryByText(/chat turns/)).toBeNull();
  });
});

describe('AnalyticsPage cost per task labels (LIBA-10)', () => {
  it('a long task name fits the label column, and the column is fluid', () => {
    hooks.useAnalytics.mockReturnValue({ data: ANALYTICS({
      costPerTask: [{ name: 'GENERAL/prompt-lakeshore-find-preacher-spreadsheet', totalCost: 1, runs: 1, avgCost: 1 }],
    }) });
    render(<AnalyticsPage />);
    expect(axis.width).toBe(200);
    expect(axis.format?.('GENERAL/prompt-lakeshore-find-preacher-spreadsheet')).toBe('GENERAL/prompt-lakeshore-fi...');
  });
});
