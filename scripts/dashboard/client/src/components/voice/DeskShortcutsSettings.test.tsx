// @vitest-environment jsdom
/**
 * Desk shortcuts card: rows and the agent list come from the server's GET, a
 * save sends the WHOLE document, and the server's 400 reason / skipped-row
 * problems are shown rather than swallowed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import DeskShortcutsSettings from './DeskShortcutsSettings';
import { getDeskShortcuts, putDeskShortcuts, type DeskShortcutsInfo } from '../../lib/api/voice';
import { fetchWorkspaces } from '../../lib/api/workspaces';

vi.mock('../../lib/api/voice', () => ({
  getDeskShortcuts: vi.fn(),
  putDeskShortcuts: vi.fn(),
}));
vi.mock('../../lib/api/workspaces', () => ({
  fetchWorkspaces: vi.fn(),
}));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

function info(over: Partial<DeskShortcutsInfo> = {}): DeskShortcutsInfo {
  return {
    enabled: true,
    rows: [{ id: 'a1', label: 'Dash', path: 'E:\\PROJECTS\\dash', agent: 'pi', chord: 'ctrl+f9' }],
    problems: [],
    agents: ['cmd', 'pi', 'claude', 'opencode'],
    keys: [
      { name: 'numpad_multiply', label: 'Numpad *', bareSafe: true },
      { name: 'f9', label: 'F9', bareSafe: false },
    ],
    modifiers: ['ctrl', 'alt', 'shift', 'win'],
    dictationHotkey: 'ctrl+f10',
    chatHotkey: null,
    status: { enabled: true, state: 'armed', detail: '', mic: null, hotkey: null, chatHotkey: null, pid: 1 },
    ...over,
  };
}

async function renderCard(data: DeskShortcutsInfo = info()) {
  vi.mocked(getDeskShortcuts).mockResolvedValue(data);
  render(<DeskShortcutsSettings isOpen />, { wrapper });
  await screen.findByLabelText('Label 1').catch(() => undefined);
}

beforeEach(() => {
  vi.mocked(getDeskShortcuts).mockReset();
  vi.mocked(putDeskShortcuts).mockReset().mockResolvedValue(info());
  vi.mocked(fetchWorkspaces).mockReset().mockResolvedValue([]);
});

afterEach(cleanup);

describe('DeskShortcutsSettings', () => {
  it('renders the rows from GET', async () => {
    await renderCard();
    expect((screen.getByLabelText('Label 1') as HTMLInputElement).value).toBe('Dash');
    expect((screen.getByLabelText('Path 1') as HTMLInputElement).value).toBe('E:\\PROJECTS\\dash');
    expect((screen.getByLabelText('Agent 1') as HTMLSelectElement).value).toBe('pi');
    expect((screen.getByLabelText('Chord key 1') as HTMLSelectElement).value).toBe('f9');
  });

  it('builds the agent options from the response', async () => {
    await renderCard(info({ agents: ['cmd', 'pi', 'zed'] }));
    const names = Array.from((screen.getByLabelText('Agent 1') as HTMLSelectElement).options).map((o) => o.value);
    expect(names).toEqual(['cmd', 'pi', 'zed']);
  });

  it('notes the permission flag when claude is chosen', async () => {
    await renderCard();
    expect(screen.queryByText(/dangerously-skip-permissions/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Agent 1'), { target: { value: 'claude' } });
    expect(screen.getByText('starts with --dangerously-skip-permissions')).toBeTruthy();
  });

  it('adding a row and saving sends the whole document', async () => {
    await renderCard();
    fireEvent.click(screen.getByText('Add shortcut'));
    fireEvent.change(screen.getByLabelText('Label 2'), { target: { value: 'Docs' } });
    fireEvent.change(screen.getByLabelText('Path 2'), { target: { value: 'E:\\docs' } });
    fireEvent.change(screen.getByLabelText('Agent 2'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(putDeskShortcuts).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putDeskShortcuts).mock.calls[0]![0]).toEqual({
      enabled: true,
      rows: [
        { id: 'a1', label: 'Dash', path: 'E:\\PROJECTS\\dash', agent: 'pi', chord: 'ctrl+f9' },
        { label: 'Docs', path: 'E:\\docs', agent: 'claude', chord: 'numpad_multiply' },
      ],
    });
  });

  it('shows the server reason when a save is refused', async () => {
    vi.mocked(putDeskShortcuts).mockRejectedValue(new Error('path is not an existing directory'));
    await renderCard();
    fireEvent.change(screen.getByLabelText('Path 1'), { target: { value: 'E:\\nope' } });
    fireEvent.click(screen.getByText('Save'));
    expect(await screen.findByText('path is not an existing directory')).toBeTruthy();
  });

  it('shows skipped-row problems as warnings', async () => {
    await renderCard(info({ problems: ['Row "Old" was skipped: unknown agent "vim".'] }));
    expect(screen.getByText('Row "Old" was skipped: unknown agent "vim".')).toBeTruthy();
  });

  it('flags a chord that dictation already uses', async () => {
    await renderCard(info({ dictationHotkey: 'ctrl+f9' }));
    expect(screen.getByText('ctrl+f9 is already used by desk dictation.')).toBeTruthy();
  });

  it('reports an unsaved edit to its host, and its end on save (SET-03)', async () => {
    const onDirtyChange = vi.fn();
    vi.mocked(getDeskShortcuts).mockResolvedValue(info());
    render(<DeskShortcutsSettings isOpen onDirtyChange={onDirtyChange} />, { wrapper });
    await screen.findByLabelText('Label 1');
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    fireEvent.change(screen.getByLabelText('Label 1'), { target: { value: 'Dash 2' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
  });
});
