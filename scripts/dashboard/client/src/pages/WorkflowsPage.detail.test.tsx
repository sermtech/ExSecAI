// @vitest-environment jsdom
/**
 * Calm redesign gap (2026-10-27, coverage C-045/C-046 "GAP FIXED"):
 * `components/ralph/WorkflowTimeline.tsx` and `DuplicateWorkflowModal.tsx` were
 * built and imported by nothing. The workflow detail now offers a Timeline view
 * (the workflow's phases and branches from GET /api/ralph-loops/grouped) and a
 * Duplicate item in its "..." menu (POST /api/workflows/:id/duplicate).
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { q, m, duplicate, start, wf } = vi.hoisted(() => {
  const q = (data: unknown) => () => ({ data, isLoading: false });
  const m = () => ({ mutate: () => {}, isPending: false });
  const duplicate = { mutate: vi.fn(), isPending: false };
  const start = { mutate: vi.fn(), isPending: false };
  const wf = {
    id: 'city', name: 'City game', directory: 'E:/data/WORKFLOWS/city', phases: [],
    state: { status: 'idle' }, brief: '', steering: '', guardrails: '',
  };
  return { q, m, duplicate, start, wf };
});

vi.mock('../hooks/useWorkflows', () => ({
  useWorkflows: q([]), useWorkflow: q(wf), useWorkflowAgents: q([]), useWorkflowTemplates: q([]),
  useCreateWorkflow: m, useStartWorkflow: m, useStopWorkflow: m, useResetWorkflow: m,
  useRebuildWorkflow: m, useUpdateWorkflow: m, useUpdateWorkflowAgent: m,
  useWorkflowLog: q({ lines: [] }), useWorkflowOutput: q([]), useUpdateWorkflowBrief: m,
  useUpdateWorkflowSteering: m, useUpdateWorkflowGuardrails: m, useGenerateWorkflow: m,
  useBranchPrd: q(null), useUpdateBranchPrd: m, useDeleteWorkflow: m,
  useDuplicateWorkflow: () => duplicate,
}));
vi.mock('../hooks/useWorkflowContext', () => ({
  useWorkflowContext: q([]), useDeleteWorkflowContext: m, formatContextSize: () => '1 KB',
}));
vi.mock('../hooks/useRalphLoops', () => ({
  useRalphLoopsGrouped: () => ({
    data: {
      standalone: [],
      workflows: [{
        folder: 'city', name: 'City game', status: 'idle',
        phases: [{
          id: 'p1', name: 'Research', status: 'pending',
          branches: [{ id: 'loop-1', branchId: 'b1', branchName: 'Map research', name: '[WF] Map research', status: 'idle', agent: 'pi', storiesDone: 1, storiesTotal: 4 }],
        }],
      }],
    },
    isLoading: false,
  }),
  useStartRalphLoop: () => start,
  useStopRalphLoop: m,
}));
vi.mock('../hooks/useChatTrigger', () => ({ useChatTrigger: () => ({ triggerChat: vi.fn() }) }));
vi.mock('../components/workflow/WorkflowEditor', () => ({ default: () => <div data-testid="editor" /> }));
vi.mock('../components/markdown/MarkdownEditor', () => ({ default: () => <div /> }));

import WorkflowsPage from './WorkflowsPage';
import { ConfirmProvider } from '../contexts/ConfirmContext';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); duplicate.mutate.mockReset(); start.mutate.mockReset(); });

function renderDetail() {
  render(
    <ConfirmProvider>
    <MemoryRouter initialEntries={['/workflows/city']}>
      <Routes>
        <Route path="/workflows/:id" element={<WorkflowsPage />} />
        <Route path="/ralph-loops/:id" element={<div>loop page</div>} />
      </Routes>
    </MemoryRouter>
    </ConfirmProvider>,
  );
}

describe('WorkflowsPage detail: timeline and duplicate', () => {
  it('shows the workflow timeline from the grouped loops', () => {
    renderDetail();
    fireEvent.click(screen.getByRole('tab', { name: /Timeline/ }));
    expect(screen.getByText('Research')).toBeTruthy();
    expect(screen.getByText('Map research')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start Map research' }));
    expect(start.mutate).toHaveBeenCalledWith('loop-1');
  });

  it('opens a branch loop from the timeline', () => {
    renderDetail();
    fireEvent.click(screen.getByRole('tab', { name: /Timeline/ }));
    fireEvent.click(screen.getByRole('button', { name: /Open Map research/ }));
    expect(screen.getByText('loop page')).toBeTruthy();
  });

  it('duplicates the workflow from its overflow menu', () => {
    renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for City game' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /Duplicate/ }));
    const dialog = screen.getByRole('dialog', { name: /Duplicate workflow/i });
    const input = within(dialog).getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('City game (copy)');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Duplicate' }));
    expect(duplicate.mutate).toHaveBeenCalledWith({ id: 'city', name: 'City game (copy)' }, expect.anything());
  });
});
