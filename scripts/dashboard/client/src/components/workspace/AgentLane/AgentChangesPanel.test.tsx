// @vitest-environment jsdom
/**
 * AgentChangesPanel renders the server's Changes payload honestly:
 * an untracked file is "new" (never "+0"), a capped list says how many more,
 * a documents workspace shows the files its write/edit tools touched with no
 * git actions and says shell writes are not tracked, and the kind can be
 * switched from the panel.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { WorkspaceChanges } from '../../../lib/types/thread';

const fetchWorkspaceChanges = vi.fn();
const revertWorkspaceFile = vi.fn();
vi.mock('../../../lib/api', () => ({
  fetchWorkspaceChanges: (...a: unknown[]) => fetchWorkspaceChanges(...a),
  revertWorkspaceFile: (...a: unknown[]) => revertWorkspaceFile(...a),
}));
const mutateAsync = vi.fn();
vi.mock('../../../hooks/useWorkspaces', () => ({
  useUpdateWorkspace: () => ({ mutateAsync, isPending: false }),
}));
const showToast = vi.fn();
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('../../../contexts/confirm-context-value', () => ({ useConfirm: () => async () => true }));

import AgentChangesPanel from './AgentChangesPanel';

const codeDiff: WorkspaceChanges = {
  kind: 'code',
  base: 'HEAD',
  files: [
    { path: 'src/a.ts', added: 3, removed: 1, binary: false, patch: 'diff --git a/src/a.ts b/src/a.ts\n+x' },
    { path: 'media/clip.mov', added: null, removed: null, binary: false, patch: '', status: 'untracked', size: 2048 },
  ],
  truncated: true,
  untrackedTotal: 51,
};

const docsDiff: WorkspaceChanges = {
  kind: 'documents',
  base: null,
  files: [{ path: 'notes/plan.md', added: null, removed: null, binary: false, patch: '', status: 'touched' }],
};

beforeEach(() => {
  fetchWorkspaceChanges.mockReset();
  mutateAsync.mockReset();
});
afterEach(cleanup);

describe('AgentChangesPanel', () => {
  it('shows an untracked file as "new" (no +0) and how many untracked files were left out', async () => {
    fetchWorkspaceChanges.mockResolvedValue(codeDiff);
    render(<AgentChangesPanel workspaceId="ws1" liveChanges={null} onEditFile={() => {}} />);
    await screen.findByText('clip.mov');
    expect(screen.getByText('new')).toBeTruthy();
    expect(screen.queryByText('+0')).toBeNull();
    expect(screen.getByText('+3')).toBeTruthy();
    expect(screen.getByText(/and 50 more new files/)).toBeTruthy();
    expect(screen.getByText('Revert all')).toBeTruthy();
  });

  it('documents kind: lists the touched files, offers no git revert, and says shell writes are not tracked', async () => {
    fetchWorkspaceChanges.mockResolvedValue({ kind: 'documents', base: null, files: [] });
    render(<AgentChangesPanel workspaceId="ws1" liveChanges={docsDiff} onEditFile={() => {}} />);
    await waitFor(() => expect(fetchWorkspaceChanges).toHaveBeenCalled());
    expect(screen.getByText('plan.md')).toBeTruthy();
    expect(screen.getByText('written')).toBeTruthy();
    expect(screen.getByText(/shell commands are not tracked/i)).toBeTruthy();
    expect(screen.queryByText('Revert all')).toBeNull();
    expect(screen.queryByLabelText('Revert plan.md')).toBeNull();
  });

  it('documents kind: a later REST refresh (no touched list) does not wipe the live touched files', async () => {
    fetchWorkspaceChanges.mockResolvedValue({ kind: 'documents', base: null, files: [] });
    const { rerender } = render(<AgentChangesPanel workspaceId="ws1" liveChanges={docsDiff} onEditFile={() => {}} />);
    await waitFor(() => expect(fetchWorkspaceChanges).toHaveBeenCalledTimes(1));
    rerender(<AgentChangesPanel workspaceId="ws1" liveChanges={docsDiff} onEditFile={() => {}} refreshNonce={1} />);
    await waitFor(() => expect(fetchWorkspaceChanges).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByText('plan.md')).toBeTruthy();
  });

  it('documents kind with nothing touched yet still explains what is tracked', async () => {
    fetchWorkspaceChanges.mockResolvedValue({ kind: 'documents', base: null, files: [] });
    render(<AgentChangesPanel workspaceId="ws1" liveChanges={null} onEditFile={() => {}} />);
    expect(await screen.findByText(/shell commands are not tracked/i)).toBeTruthy();
  });

  it('switching the tracking mode updates the workspace kind and refetches', async () => {
    fetchWorkspaceChanges.mockResolvedValue(codeDiff);
    mutateAsync.mockResolvedValue({});
    render(<AgentChangesPanel workspaceId="ws1" liveChanges={null} onEditFile={() => {}} />);
    await screen.findByText('clip.mov');
    fireEvent.change(screen.getByLabelText('Changes tracking mode'), { target: { value: 'documents' } });
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ id: 'ws1', data: { kind: 'documents' } }));
    await waitFor(() => expect(fetchWorkspaceChanges).toHaveBeenCalledTimes(2));
  });
});
