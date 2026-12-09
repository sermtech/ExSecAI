// @vitest-environment jsdom
/**
 * "Open terminal here" (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md,
 * Done-when 3): the workspace explorer offers it on a folder of its file rail,
 * creates the terminal over REST with the folder's PROJECT-RELATIVE path, then
 * asks the page to show it (`useWorkspaceSurface().showTerminal`). A refusal is
 * a toast naming the reason, never a silent nothing.
 *
 * The REAL AgentFileRail runs, so the prop is proved to reach the tree; the
 * tree itself is a stub with a button per folder it would offer the item on.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { ApiError } from '../../lib/api/base';
import { WorkspaceSurfaceContext } from './workspace-surface-context';
import { WorkspaceFolderContext } from './workspace-folder-context';

vi.mock('../files/FileTreePanel', () => ({
  default: (p: { onOpenTerminalHere?: (dir: string) => void; onFileOpen?: (f: { path: string }) => void }) => (
    <div data-testid="tree" data-has-terminal-here={String(!!p.onOpenTerminalHere)}>
      <button type="button" onClick={() => p.onFileOpen?.({ path: 'README.md' })}>open-readme</button>
      <button type="button" onClick={() => p.onOpenTerminalHere?.('scripts/deep')}>here-scripts</button>
      <button type="button" onClick={() => p.onOpenTerminalHere?.('')}>here-root</button>
    </div>
  ),
}));
vi.mock('../../hooks/useWorkspaceAgent', () => ({ useWorkspaceAgent: () => ({ changes: null }) }));
let compact = false;
vi.mock('../../hooks/useIsMobile', () => ({ useIsCompact: () => compact, useIsMobile: () => compact }));
vi.mock('./AgentLane/AgentFileEditorModal', () => ({ default: (p: { filePath: string }) => <div data-testid="editor">{p.filePath}</div> }));
const showToast = vi.fn();
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
const create = vi.fn();
vi.mock('../../lib/api/terminal', async (orig) => ({
  ...(await orig<typeof import('../../lib/api/terminal')>()),
  createProjectTerminal: (...a: unknown[]) => create(...a),
}));

import WorkspaceExplorer from './WorkspaceExplorer';
import { RAIL_OPEN_KEY } from '../../lib/agent-rail-state';
import { useWorkspaceExplorer } from './workspace-explorer-context';

/** Stands in for the header's Files toggle. */
function FilesToggle() {
  const { filesOpen, toggleFiles } = useWorkspaceExplorer();
  return <button type="button" aria-pressed={filesOpen} onClick={toggleFiles}>files-toggle</button>;
}

const showTerminal = vi.fn();
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

function mount() {
  return render(
    <WorkspaceSurfaceContext.Provider value={{ showTerminal }}>
      <WorkspaceFolderContext.Provider value={{ selectedDir: '', setSelectedDir: vi.fn() }}>
        <WorkspaceExplorer workspaceId="ws-1" visible>
          <FilesToggle />
        </WorkspaceExplorer>
      </WorkspaceFolderContext.Provider>
    </WorkspaceSurfaceContext.Provider>,
  );
}

beforeEach(() => {
  compact = false;
  localStorage.clear();
  create.mockReset();
  showTerminal.mockReset();
  showToast.mockReset();
});
afterEach(cleanup);

describe('Open terminal here', () => {
  it('reaches the tree through the rail', () => {
    mount();
    expect(screen.getByTestId('tree').dataset.hasTerminalHere).toBe('true');
  });

  it('creates a terminal in that folder (project-relative) and shows it', async () => {
    create.mockResolvedValue({ id: 't-9' });
    mount();
    fireEvent.click(screen.getByText('here-scripts'));
    await settle();
    expect(create).toHaveBeenCalledWith('ws-1', { subdir: 'scripts/deep' });
    expect(showTerminal).toHaveBeenCalledWith('t-9');
    expect(showToast).not.toHaveBeenCalled();
  });

  it('the workspace root makes a plain project terminal (no subdir)', async () => {
    create.mockResolvedValue({ id: 't-1' });
    mount();
    fireEvent.click(screen.getByText('here-root'));
    await settle();
    expect(create).toHaveBeenCalledWith('ws-1', {});
    expect(showTerminal).toHaveBeenCalledWith('t-1');
  });

  it('a 409 terminal_cap is a toast naming the cap, and nothing is shown', async () => {
    create.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'terminal_cap', max: 16 })));
    mount();
    fireEvent.click(screen.getByText('here-scripts'));
    await settle();
    expect(showTerminal).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/16 terminals/));
  });

  it('a 400 is a toast carrying the server\'s reason', async () => {
    create.mockRejectedValue(new ApiError(400, JSON.stringify({ error: 'Not a directory: E:\\x', code: 'bad_subdir' })));
    mount();
    fireEvent.click(screen.getByText('here-scripts'));
    await settle();
    expect(showTerminal).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/scripts\/deep.*Not a directory/));
  });
});

describe('the Explorer on a phone (CODE-04, CODE-11)', () => {
  it('draws no permanent Explorer strip; the Files toggle opens a sheet with a Close button', () => {
    compact = true;
    mount();
    expect(screen.queryByLabelText('Show files panel')).toBeNull();
    expect(screen.queryByTestId('tree')).toBeNull();
    fireEvent.click(screen.getByText('files-toggle'));
    const sheet = screen.getByRole('dialog', { name: 'Explorer' });
    expect(sheet.contains(screen.getByTestId('tree'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close explorer' }));
    expect(screen.queryByRole('dialog', { name: 'Explorer' })).toBeNull();
  });

  it('never restores the sheet open, even when a desktop session saved the rail open', () => {
    localStorage.setItem(RAIL_OPEN_KEY, 'true');
    compact = true;
    mount();
    expect(screen.queryByRole('dialog', { name: 'Explorer' })).toBeNull();
    expect(screen.getByText('files-toggle').getAttribute('aria-pressed')).toBe('false');
  });

  it('opening a file closes the sheet so the editor is not under it', () => {
    compact = true;
    mount();
    fireEvent.click(screen.getByText('files-toggle'));
    fireEvent.click(screen.getByText('open-readme'));
    expect(screen.queryByRole('dialog', { name: 'Explorer' })).toBeNull();
    expect(screen.getByTestId('editor').textContent).toBe('README.md');
  });

  it('a desktop still has the inline rail and its reopen strip', () => {
    mount();
    expect(screen.getByTestId('tree')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Explorer' })).toBeNull();
  });
});
