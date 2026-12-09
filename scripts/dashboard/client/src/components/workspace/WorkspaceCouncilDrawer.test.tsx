// @vitest-environment jsdom
/**
 * The workspace councils drawer. It is a LIST, not a stream: the council
 * summaries already ride the multiplexed snapshot topic, and this app has a
 * hard six-connection-per-origin budget, so the drawer opens no EventSource of
 * its own.
 *
 * Its whole job is the filter: a council belongs to this workspace when its
 * workspaceDir is the workspace directory or sits under it -- decided by the
 * SHARED loopInWorkspace helper, the same one the Ralph drawer uses.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import WorkspaceCouncilDrawer from './WorkspaceCouncilDrawer';
import type { CouncilSummary } from '../../lib/types';
import type { Workspace } from '../../lib/types/workspace';

const navigate = vi.fn();
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useNavigate: () => navigate,
}));

let councils: CouncilSummary[] = [];
vi.mock('../../hooks/useCouncils', () => ({ useCouncils: () => ({ data: councils }) }));

const summary = (over: Partial<CouncilSummary> = {}): CouncilSummary => ({
  id: 'c1', folder: 'c1', name: 'Council', question: 'Q?', status: 'idle',
  currentRound: 0, rounds: 3, workflow: 'full', defaultMode: 'transcript',
  panelCount: 3, messageCount: 0, createdAt: '2026-07-29T00:00:00.000Z',
  workspaceDir: null, ...over,
});

const workspace: Workspace = {
  id: 'ws1', name: 'App', directory: 'E:\\PROJECTS\\app', color: '#fff',
} as Workspace;

const renderDrawer = () =>
  render(<WorkspaceCouncilDrawer workspace={workspace} open onClose={vi.fn()} />);

beforeEach(() => { navigate.mockReset(); councils = []; });
afterEach(cleanup);

describe('WorkspaceCouncilDrawer', () => {
  it('lists only councils attached to THIS workspace', () => {
    councils = [
      summary({ id: 'c1', name: 'Here', workspaceDir: 'E:\\PROJECTS\\app' }),
      summary({ id: 'c2', name: 'Nested', workspaceDir: 'E:/Projects/App/packages/api' }),
      summary({ id: 'c3', name: 'Elsewhere', workspaceDir: 'E:\\PROJECTS\\other' }),
      summary({ id: 'c4', name: 'Career change', workspaceDir: null }),
    ];
    renderDrawer();
    expect(screen.getByText('Here')).toBeTruthy();
    expect(screen.getByText('Nested')).toBeTruthy();
    expect(screen.queryByText('Elsewhere')).toBeNull();
    expect(screen.queryByText('Career change')).toBeNull();
  });

  it('a sibling directory sharing a name PREFIX is not in the workspace', () => {
    councils = [summary({ id: 'c9', name: 'Neighbour', workspaceDir: 'E:\\PROJECTS\\app-legacy' })];
    renderDrawer();
    expect(screen.queryByText('Neighbour')).toBeNull();
  });

  it('opens the council it was asked for', () => {
    councils = [summary({ id: 'council_abc', name: 'Here', workspaceDir: 'E:\\PROJECTS\\app' })];
    renderDrawer();
    fireEvent.click(screen.getByText('Here'));
    expect(navigate).toHaveBeenCalledWith('/councils/council_abc');
  });

  it('says so when the workspace has no councils', () => {
    councils = [summary({ id: 'c3', name: 'Elsewhere', workspaceDir: 'E:\\PROJECTS\\other' })];
    renderDrawer();
    expect(screen.getByText(/No councils in this workspace/)).toBeTruthy();
  });

  it('"New council" prefills this workspace directory', () => {
    renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: /New council/ }));
    expect(navigate).toHaveBeenCalledWith(
      `/councils?new=1&dir=${encodeURIComponent('E:\\PROJECTS\\app')}`,
    );
  });
});
