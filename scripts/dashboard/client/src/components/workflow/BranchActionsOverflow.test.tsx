// @vitest-environment jsdom
/**
 * The branch context menu opened ONLY on `contextmenu` (a right click), which iOS
 * never sends from a tap, so Start / Pause / Stop / Skip / Reset / Open Loop were
 * unreachable on a phone. BranchActionsOverflow is the touch path: the same action
 * list from `branchMenuActions`, behind a named "..." button in the node's panel.
 */
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const branchMutate = vi.fn();
const resetMutate = vi.fn();
vi.mock('../../hooks/useWorkflows', () => ({
  useBranchAction: () => ({ mutate: branchMutate }),
  useResetBranch: () => ({ mutate: resetMutate }),
}));

import { BranchActionsOverflow } from './BranchContextMenu';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
beforeEach(() => { branchMutate.mockReset(); resetMutate.mockReset(); });
afterEach(cleanup);

const renderOverflow = (status: string, ralphLoopId: string | null = null) =>
  render(
    <MemoryRouter>
      <BranchActionsOverflow branchId="b1" workflowId="wf1" status={status} ralphLoopId={ralphLoopId} />
    </MemoryRouter>,
  );
const open = () => fireEvent.click(screen.getByRole('button', { name: 'More actions for branch b1' }));
const items = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map(i => i.textContent?.trim());

describe('BranchActionsOverflow', () => {
  it('offers exactly the actions the right-click menu offers for a status', () => {
    renderOverflow('paused');
    open();
    expect(items()).toEqual(['Resume', 'Stop', 'Skip', 'Reset']);
  });

  it('appends Open Loop and Open Output when the branch has a loop', () => {
    renderOverflow('failed', 'loop-9');
    open();
    expect(items()).toEqual(['Retry', 'Skip', 'Reset', 'Open loop', 'Open output']);
  });

  it('runs the branch action with the workflow and branch ids', () => {
    renderOverflow('failed');
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Retry' }));
    expect(branchMutate).toHaveBeenCalledWith({ action: 'play', wfId: 'wf1', branchId: 'b1' });
  });

  it('Reset goes through the reset mutation', () => {
    renderOverflow('failed');
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reset' }));
    expect(resetMutate).toHaveBeenCalledWith({ wfId: 'wf1', branchId: 'b1' });
    expect(branchMutate).not.toHaveBeenCalled();
  });

  it('renders nothing when the branch has no actions and no loop', () => {
    const { container } = renderOverflow('no-such-status');
    expect(container.innerHTML).toBe('');
  });
});
