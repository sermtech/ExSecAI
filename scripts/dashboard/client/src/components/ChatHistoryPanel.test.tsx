// @vitest-environment jsdom
/**
 * The project page's history pane (AgentLane mounts it) lists THIS project's
 * terminals when given `terminals`, with the same close button and Rename /
 * Color / Close terminal menu as the chat panel's projects pane
 * (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md, "Owner
 * decision: BOTH left panes"). The rows come from the page's ONE live terminal
 * list, so a close anywhere removes the row here too.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmProvider } from '../contexts/ConfirmContext';
import type { TerminalActivity, TerminalRow } from '../lib/api/terminal';
import ChatHistoryPanel from './ChatHistoryPanel';

// The live list, as a store a test can play the server's broadcast into.
const feedStore = vi.hoisted(() => {
  let rows: unknown[] | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => rows,
    set: (next: unknown[] | null) => { rows = next; for (const fn of listeners) fn(); },
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
});
vi.mock('./terminals/terminal-feed', async () => {
  const R = await import('react');
  return { useTerminalFeed: () => R.useSyncExternalStore(feedStore.subscribe, feedStore.get) };
});
const activity = vi.hoisted(() => ({ map: {} as Record<string, unknown> }));
vi.mock('./terminals/useTerminalActivity', () => ({ useTerminalActivity: () => activity.map }));
const api = vi.hoisted(() => ({
  patchTerminal: vi.fn(),
  deleteTerminalSession: vi.fn(),
  createProjectTerminal: vi.fn(),
}));
vi.mock('../lib/api/terminal', async (orig) => ({
  ...(await orig<typeof import('../lib/api/terminal')>()),
  patchTerminal: (...a: unknown[]) => api.patchTerminal(...a),
  deleteTerminalSession: (...a: unknown[]) => api.deleteTerminalSession(...a),
  createProjectTerminal: (...a: unknown[]) => api.createProjectTerminal(...a),
}));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('../hooks/useToast', () => ({ useToast: () => toast }));

const idle: TerminalActivity = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null };
const running: TerminalActivity = { ...idle, status: 'running', commandStartedAt: Date.now() - 12 * 60_000 };
const term = (id: string, name: string, workspaceId: string | null, act: TerminalActivity = idle): TerminalRow => ({
  id, name, color: null, workspaceId, cwd: 'E:/x', createdAt: 0, alive: true, activity: act,
});

function setup(terminals?: { workspaceId: string; onOpen: (id: string) => void }) {
  render(
    <QueryClientProvider client={new QueryClient()}>
    <ConfirmProvider>
      <ChatHistoryPanel
        isOpen
        onClose={vi.fn()}
        chatListVersion={0}
        currentChatId={null}
        onOpenChat={vi.fn()}
        onNewSession={vi.fn()}
        onRename={vi.fn()}
        onSetPinned={vi.fn()}
        onSetArchived={vi.fn()}
        onDelete={vi.fn()}
        chats={[]}
        storageScope="test"
        terminals={terminals}
      />
    </ConfirmProvider>
    </QueryClientProvider>,
  );
}
const section = () => screen.getByRole('region', { name: 'Terminals' });
const rowOf = (name: string) => within(section()).getByText(name).closest('[role="button"]') as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  activity.map = {};
  api.patchTerminal.mockReset().mockResolvedValue({});
  api.deleteTerminalSession.mockReset().mockResolvedValue({ ok: true });
  api.createProjectTerminal.mockReset();
  toast.showToast.mockReset();
  feedStore.set([
    term('t-srv', 'server', 'ws-1', running),
    term('t-tst', 'tests', 'ws-1'),
    term('t-other', 'elsewhere', 'ws-2'),
    term('t-gen', 'general-shell', null),
  ]);
});
afterEach(cleanup);

describe('ChatHistoryPanel: terminals section', () => {
  it('is absent unless asked for, so the other callers are unchanged', () => {
    setup();
    expect(screen.queryByRole('region', { name: 'Terminals' })).toBeNull();
    expect(screen.queryByRole('button', { name: /New terminal/ })).toBeNull();
  });

  it("lists THIS project's terminals only, each with its status dot", () => {
    setup({ workspaceId: 'ws-1', onOpen: vi.fn() });
    expect(within(section()).getByRole('heading', { name: 'Terminals' })).toBeTruthy();
    expect(within(section()).getByText('server')).toBeTruthy();
    expect(within(section()).getByText('tests')).toBeTruthy();
    expect(within(section()).queryByText('elsewhere')).toBeNull();
    expect(within(section()).queryByText('general-shell')).toBeNull();
    expect(within(rowOf('server')).getByTestId('terminal-dot').getAttribute('data-kind')).toBe('running');
    expect(within(rowOf('tests')).getByTestId('terminal-dot').getAttribute('data-kind')).toBe('idle');
  });

  it('clicking a row (or Enter on it) opens that terminal', () => {
    const onOpen = vi.fn();
    setup({ workspaceId: 'ws-1', onOpen });
    fireEvent.click(rowOf('tests'));
    expect(onOpen).toHaveBeenCalledWith('t-tst');
    fireEvent.keyDown(rowOf('server'), { key: 'Enter' });
    expect(onOpen).toHaveBeenLastCalledWith('t-srv');
  });

  it('+ New terminal makes one in THIS project, then opens it', async () => {
    api.createProjectTerminal.mockResolvedValue(term('t-new', 'T3', 'ws-1'));
    const onOpen = vi.fn();
    setup({ workspaceId: 'ws-1', onOpen });
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: 'New terminal' })); });
    expect(api.createProjectTerminal).toHaveBeenCalledWith('ws-1');
    expect(onOpen).toHaveBeenCalledWith('t-new');
  });

  it('+ New terminal past the cap toasts the limit and opens nothing', async () => {
    const { ApiError } = await import('../lib/api/base');
    api.createProjectTerminal.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'terminal_cap', max: 16 })));
    const onOpen = vi.fn();
    setup({ workspaceId: 'ws-1', onOpen });
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: 'New terminal' })); });
    expect(toast.showToast).toHaveBeenCalledWith('error', expect.stringMatching(/Terminal limit reached: 16/));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('the close button on an idle terminal ends its shell at once and does not open it', async () => {
    const onOpen = vi.fn();
    setup({ workspaceId: 'ws-1', onOpen });
    await act(async () => { fireEvent.click(within(rowOf('tests')).getByRole('button', { name: 'Close terminal tests' })); });
    expect(api.deleteTerminalSession).toHaveBeenCalledWith('t-tst');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('closing a RUNNING terminal asks first, naming it; Cancel changes nothing', async () => {
    setup({ workspaceId: 'ws-1', onOpen: vi.fn() });
    await act(async () => { fireEvent.click(within(rowOf('server')).getByRole('button', { name: 'Close terminal server' })); });
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('server');
    expect(dialog.textContent).toContain('running for 12m');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' })); });
    expect(api.deleteTerminalSession).not.toHaveBeenCalled();
    expect(within(section()).getByText('server')).toBeTruthy();
  });

  it('the row menu button is 44px with a square hit layer on a finger, no retired touch-compact-sm', () => {
    setup({ workspaceId: 'ws-1', onOpen: vi.fn() });
    const more = within(rowOf('tests')).getByRole('button', { name: 'More options for tests' });
    const cls = (more.getAttribute('class') ?? '').split(/\s+/);
    expect(cls).toEqual(expect.arrayContaining(['coarse:min-w-11', 'coarse:min-h-11', 'before:-inset-px']));
    expect(cls).not.toContain('touch-compact-sm');
  });

  it('the row menu renames, recolours and closes through the same actions', async () => {
    setup({ workspaceId: 'ws-1', onOpen: vi.fn() });
    fireEvent.click(within(rowOf('tests')).getByRole('button', { name: 'More options for tests' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    const input = screen.getByRole('textbox', { name: 'New terminal name' });
    fireEvent.change(input, { target: { value: 'build' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    expect(api.patchTerminal).toHaveBeenCalledWith('t-tst', { name: 'build' });
    fireEvent.click(within(rowOf('tests')).getByRole('button', { name: 'More options for tests' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Color pink' })); });
    expect(api.patchTerminal).toHaveBeenCalledWith('t-tst', { color: 'pink' });
    fireEvent.click(within(rowOf('tests')).getByRole('button', { name: 'More options for tests' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Close terminal/ })); });
    expect(api.deleteTerminalSession).toHaveBeenCalledWith('t-tst');
  });

  it('a close ANYWHERE (the live list drops it) removes the row here, and a rename shows', () => {
    setup({ workspaceId: 'ws-1', onOpen: vi.fn() });
    act(() => feedStore.set([term('t-srv', 'api', 'ws-1', running), term('t-other', 'elsewhere', 'ws-2')]));
    expect(within(section()).queryByText('tests')).toBeNull();
    expect(within(section()).getByText('api')).toBeTruthy();
  });

  it('says so when the project has no terminals', () => {
    feedStore.set([term('t-other', 'elsewhere', 'ws-2')]);
    setup({ workspaceId: 'ws-1', onOpen: vi.fn() });
    expect(within(section()).getByText('No terminals')).toBeTruthy();
  });
});
