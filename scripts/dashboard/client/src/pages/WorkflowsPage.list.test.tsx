// @vitest-environment jsdom
/**
 * Calm redesign UI test fixes (2026-10-27) for the /workflows list and the
 * workflow detail on a phone:
 *   BUILD-10  Complete / Halted groups started collapsed (1 of 8 rows visible).
 *   BUILD-17  a row was div[role=button] holding the Start <button>.
 *   BUILD-29  "4ph / 4br" jargon; a Cost column with no values.
 *   BUILD-33  the "Sequential" card promised 4 phases; the server makes 3.
 *   BUILD-04  /workflows/:id on a phone showed the full desktop editor.
 *   BUILD-09  the Timeline said "No branch loops yet" for a run with phases.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { state, WORKFLOWS, DETAIL } = vi.hoisted(() => {
  const state = { phone: false, grouped: { standalone: [], workflows: [] } as unknown };
  const summary = (over: Record<string, unknown>) => ({
    id: 'x', name: 'X', folder: 'x', status: 'idle', currentPhase: null, phaseCount: 4, branchCount: 4,
    createdAt: '', updatedAt: '', cost: { total: 0 }, ...over,
  });
  const WORKFLOWS = [
    summary({ id: 'a', folder: 'a', name: 'Alpha', status: 'complete' }),
    summary({ id: 'b', folder: 'b', name: 'Beta', status: 'halted', phaseCount: 1, branchCount: 1 }),
    summary({ id: 'c', folder: 'c', name: 'Gamma', status: 'idle' }),
  ];
  const DETAIL = {
    id: 'lecture', name: 'Lecture', directory: 'E:/w/lecture', brief: '', steering: '', guardrails: '',
    phases: [
      { id: 'p1', name: 'Research', dependsOn: [], gate: null, branches: [
        { id: 'b1', name: 'Sources', agent: 'pi', agentPersona: null, prdFile: 'prd.md', contextDir: 'c', maxIterations: 5, timeout: 0, delay: 0 },
      ] },
    ],
    state: { status: 'complete', phases: { p1: { status: 'complete', branches: { b1: { status: 'complete', ralphLoopId: null } } } } },
  };
  return { state, WORKFLOWS, DETAIL };
});

vi.mock('../hooks/useWorkflows', () => {
  const q = (data: unknown) => () => ({ data, isLoading: false });
  const m = () => ({ mutate: () => {}, isPending: false });
  return {
    useWorkflows: q(WORKFLOWS), useWorkflow: q(DETAIL), useWorkflowAgents: q([]), useWorkflowTemplates: q([]),
    useCreateWorkflow: m, useStartWorkflow: m, useStopWorkflow: m, useResetWorkflow: m,
    useRebuildWorkflow: m, useUpdateWorkflow: m, useUpdateWorkflowAgent: m,
    useWorkflowLog: q({ lines: [] }), useWorkflowOutput: q([]), useUpdateWorkflowBrief: m,
    useUpdateWorkflowSteering: m, useUpdateWorkflowGuardrails: m, useGenerateWorkflow: m,
    useBranchPrd: q(null), useUpdateBranchPrd: m, useDeleteWorkflow: m, useDuplicateWorkflow: m,
  };
});
vi.mock('../hooks/useWorkflowContext', () => ({
  useWorkflowContext: () => ({ data: [], isLoading: false }), useDeleteWorkflowContext: () => ({ mutate: () => {} }), formatContextSize: () => '1 KB',
}));
vi.mock('../hooks/useRalphLoops', () => ({
  useRalphLoopsGrouped: () => ({ data: state.grouped, isLoading: false }),
  useStartRalphLoop: () => ({ mutate: () => {} }),
  useStopRalphLoop: () => ({ mutate: () => {} }),
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => state.phone, useIsCompact: () => state.phone }));
vi.mock('../hooks/useChatTrigger', () => ({ useChatTrigger: () => ({ triggerChat: vi.fn() }) }));
vi.mock('../components/workflow/WorkflowEditor', () => ({ default: () => <div data-testid="editor" /> }));
vi.mock('../components/markdown/MarkdownEditor', () => ({ default: () => <div /> }));

import WorkflowsPage from './WorkflowsPage';
import { ConfirmProvider } from '../contexts/ConfirmContext';

// jsdom has no matchMedia; the motion helpers ask for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('reduced-motion'), media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); state.phone = false; state.grouped = { standalone: [], workflows: [] }; });

function renderAt(path: string) {
  render(
    <ConfirmProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/workflows" element={<WorkflowsPage />} />
          <Route path="/workflows/:id" element={<WorkflowsPage />} />
        </Routes>
      </MemoryRouter>
    </ConfirmProvider>,
  );
}

describe('/workflows list', () => {
  it('shows every workflow on first visit: no group starts collapsed', () => {
    renderAt('/workflows');
    for (const name of ['Alpha', 'Beta', 'Gamma']) expect(screen.getByRole('link', { name: new RegExp(name) })).toBeTruthy();
  });

  it('a row is a link with its Start action beside it, never inside it', () => {
    renderAt('/workflows');
    const link = screen.getByRole('link', { name: /Gamma/ });
    expect(link.getAttribute('href')).toBe('/workflows/c');
    expect(within(link).queryByRole('button')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start Gamma' })).toBeTruthy();
    expect(document.querySelector('[role="button"][tabindex]')).toBeNull();
  });

  it('says phases and branches in words, singular where it is one', () => {
    renderAt('/workflows');
    expect(screen.getAllByText('4 phases - 4 branches').length).toBe(2);
    expect(screen.getByText('1 phase - 1 branch')).toBeTruthy();
  });

  it('drops the Cost column when no workflow has a cost', () => {
    renderAt('/workflows');
    expect(screen.queryByRole('button', { name: /Sort by cost/ })).toBeNull();
  });
});

describe('/workflows create flow', () => {
  it('labels each topology with the phases the server actually creates', () => {
    renderAt('/workflows');
    fireEvent.click(screen.getByRole('button', { name: /New workflow/ }));
    expect(screen.getByText('P1->P2->P3')).toBeTruthy();
    expect(screen.getByText('P1->[P2->P4|P3->P5]->P6')).toBeTruthy();
  });
});

describe('/workflows/:id on a phone', () => {
  it('shows a read-only phase list, not the editor, and says editing is better on a desktop', () => {
    state.phone = true;
    renderAt('/workflows/lecture');
    expect(screen.queryByTestId('editor')).toBeNull();
    expect(screen.getByText(/better on a desktop/)).toBeTruthy();
    expect(screen.getByText('Research')).toBeTruthy();
  });

  it('opens a branch in a sheet with its settings', () => {
    state.phone = true;
    renderAt('/workflows/lecture');
    fireEvent.click(screen.getByRole('button', { name: /Sources/ }));
    const sheet = screen.getByRole('dialog', { name: 'Branch Sources' });
    expect(within(sheet).getByText('Max iterations')).toBeTruthy();
    expect(within(sheet).getByText('5')).toBeTruthy();
  });

  it('keeps the desktop editor on a desktop', async () => {
    renderAt('/workflows/lecture');
    expect(await screen.findByTestId('editor')).toBeTruthy();
  });
});

describe('Timeline with no live branch loops', () => {
  it('draws the phases from workflow.json instead of claiming there are none', () => {
    renderAt('/workflows/lecture');
    fireEvent.click(screen.getByRole('tab', { name: /Timeline/ }));
    expect(screen.queryByText(/No branch loops yet/)).toBeNull();
    expect(screen.getByText('Research')).toBeTruthy();
    expect(screen.getByText('Sources')).toBeTruthy();
  });
});
