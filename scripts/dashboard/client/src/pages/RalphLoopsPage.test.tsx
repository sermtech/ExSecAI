// @vitest-environment jsdom
/**
 * Calm redesign UI test fixes for /ralph-loops (2026-10-27):
 *   BUILD-26  the header said "0 total" while the list was still loading.
 *   BUILD-11  on a phone sort / group / density / view filled the first screen,
 *             and the search showed the desktop "(/)" hint.
 *   BUILD-18  the config edit fields had no accessible names.
 *   BUILD-16  loop detail drew Start AND the config Save as accent fills.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { state, LOOP } = vi.hoisted(() => {
  const LOOP = {
    id: 'l1', name: 'Alpha loop', directory: 'E:/x', agent: 'pi', model: null, maxIterations: 7,
    stuckThreshold: 4, status: 'idle', mode: 'evolve', createdAt: '2026-10-01T00:00:00.000Z',
    prdFile: 'prd.md', lastRunAt: null,
  };
  return { state: { loading: false, phone: false }, LOOP };
});

vi.mock('../hooks/useRalphLoops', () => {
  const m = () => ({ mutate: vi.fn(), isPending: false });
  return {
    useRalphLoopsGrouped: () => state.loading
      ? { data: undefined, isLoading: true, sseConnected: false, sseLastUpdate: 0 }
      : { data: { standalone: [LOOP], workflows: [] }, isLoading: false, sseConnected: true, sseLastUpdate: 0 },
    useRalphLoop: () => ({ data: LOOP }),
    useRalphLoopOutput: () => ({ data: { lines: [] } }),
    useRalphLoopProgress: () => ({ data: { content: '' } }),
    useRalphLoopLiveState: () => ({ connected: true }),
    useUpdateRalphLoop: m, useDeleteRalphLoop: m, useStartRalphLoop: m, useStopRalphLoop: m, useResetRalphLoop: m,
  };
});
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => state.phone, useIsCompact: () => state.phone }));
vi.mock('../hooks/useModels', () => ({ useModels: () => ({ models: [] }) }));
vi.mock('../hooks/useChatTrigger', () => ({ useChatTrigger: () => ({ triggerChat: vi.fn() }) }));
vi.mock('../hooks/useLogStream', () => ({ useLogStream: () => ({ lines: [], connected: false }) }));
vi.mock('../components/ralph/EvolveTab', () => ({ EvolveTab: () => <div /> }));

import RalphLoopsPage from './RalphLoopsPage';
import { ConfirmProvider } from '../contexts/ConfirmContext';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('reduced-motion'), media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); state.loading = false; state.phone = false; localStorage.clear(); });

function renderAt(path: string) {
  render(
    <ConfirmProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/ralph-loops" element={<RalphLoopsPage />} />
          <Route path="/ralph-loops/:id" element={<RalphLoopsPage />} />
        </Routes>
      </MemoryRouter>
    </ConfirmProvider>,
  );
}

describe('/ralph-loops list', () => {
  it('does not claim "0 total" while the list is loading', () => {
    state.loading = true;
    renderAt('/ralph-loops');
    expect(screen.queryByText(/total/)).toBeNull();
  });

  it('shows the total once loaded', () => {
    renderAt('/ralph-loops');
    expect(screen.getByText('1 total')).toBeTruthy();
  });

  it('keeps the keyboard hint out of the search placeholder', () => {
    renderAt('/ralph-loops');
    const search = screen.getByRole('textbox', { name: 'Search loops' }) as HTMLInputElement;
    expect(search.placeholder).not.toMatch(/\(\/\)/);
  });

  it('on a phone folds sort, group, density and view into one View sheet', () => {
    state.phone = true;
    renderAt('/ralph-loops');
    expect(screen.queryByRole('combobox', { name: 'Sort' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^View/ }));
    const sheet = screen.getByRole('dialog', { name: /View options/ });
    expect(within(sheet).getByRole('combobox', { name: 'Sort' })).toBeTruthy();
    expect(within(sheet).getByRole('combobox', { name: 'Group' })).toBeTruthy();
    expect(within(sheet).getByRole('group', { name: 'Mode' })).toBeTruthy();
    expect(within(sheet).getByRole('group', { name: 'View' })).toBeTruthy();
  });

  it('on a desktop keeps sort and group inline', () => {
    renderAt('/ralph-loops');
    expect(screen.getByRole('combobox', { name: 'Sort' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^View options/ })).toBeNull();
  });
});

describe('/ralph-loops/:id configuration', () => {
  it('names every edit field by its label', () => {
    renderAt('/ralph-loops/l1');
    fireEvent.click(screen.getByRole('button', { name: 'Edit configuration' }));
    expect(screen.getByRole('combobox', { name: 'Agent' })).toBeTruthy();
    expect((screen.getByRole('spinbutton', { name: 'Max iterations' }) as HTMLInputElement).value).toBe('7');
    expect((screen.getByRole('spinbutton', { name: 'Stuck threshold' }) as HTMLInputElement).value).toBe('4');
    expect(screen.getByRole('textbox', { name: 'Directory' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Category' })).toBeTruthy();
  });

  it('draws one accent fill while editing: Start keeps it, Save does not take a second', () => {
    renderAt('/ralph-loops/l1');
    fireEvent.click(screen.getByRole('button', { name: 'Edit configuration' }));
    const filled = Array.from(document.querySelectorAll('button')).filter(b => b.className.split(/\s+/).includes('bg-accent'));
    expect(filled.map(b => b.textContent)).toEqual(['Start']);
  });
});
