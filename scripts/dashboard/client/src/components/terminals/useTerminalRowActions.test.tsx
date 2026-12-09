// @vitest-environment jsdom
/**
 * The ONE definition of a terminal row's actions (rename, colour, close, and
 * "+ New terminal"), used by the chat panel's projects pane and the project
 * page's history pane (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md,
 * Phase C). Close ends the shell over DELETE; a terminal whose command is
 * RUNNING asks first, naming it and how long the command has run.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { ConfirmProvider } from '../../contexts/ConfirmContext';
import type { TerminalActivity } from '../../lib/api/terminal';
import { useTerminalRowActions, closeTerminalPrompt, type TerminalRowActions } from './useTerminalRowActions';

const api = vi.hoisted(() => ({
  patchTerminal: vi.fn(),
  deleteTerminalSession: vi.fn(),
  createProjectTerminal: vi.fn(),
}));
vi.mock('../../lib/api/terminal', async (orig) => ({
  ...(await orig<typeof import('../../lib/api/terminal')>()),
  patchTerminal: (...a: unknown[]) => api.patchTerminal(...a),
  deleteTerminalSession: (...a: unknown[]) => api.deleteTerminalSession(...a),
  createProjectTerminal: (...a: unknown[]) => api.createProjectTerminal(...a),
}));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => toast }));

const MIN = 60_000;
const idle: TerminalActivity = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null };

let actions: TerminalRowActions;
function setup() {
  const { result } = renderHook(() => useTerminalRowActions(), {
    wrapper: ({ children }) => <ConfirmProvider>{children}</ConfirmProvider>,
  });
  actions = result.current;
}

beforeEach(() => {
  api.patchTerminal.mockReset().mockResolvedValue({});
  api.deleteTerminalSession.mockReset().mockResolvedValue({ ok: true });
  api.createProjectTerminal.mockReset();
  toast.showToast.mockReset();
});
afterEach(cleanup);

describe('closeTerminalPrompt: only a RUNNING command asks', () => {
  it('names the terminal and how long its command has run', () => {
    const now = 1_000_000_000;
    const p = closeTerminalPrompt({ id: 't1', name: 'server', activity: { ...idle, status: 'running', commandStartedAt: now - 12 * MIN } }, now);
    expect(p?.title).toContain('server');
    expect(p?.message).toContain('running for 12m');
    expect(p?.message).toMatch(/ends the shell/i);
  });

  it.each(['idle', 'failed', 'stopped', 'unknown'] as const)('%s closes at once (no prompt)', (status) => {
    expect(closeTerminalPrompt({ id: 't1', name: 'x', activity: { ...idle, status } }, 0)).toBeNull();
  });
});

describe('useTerminalRowActions', () => {
  it('close on an idle terminal calls DELETE at once, with no dialog', async () => {
    setup();
    let closed: boolean | undefined;
    await act(async () => { closed = await actions.close({ id: 't1', name: 'scratch', activity: idle }); });
    expect(api.deleteTerminalSession).toHaveBeenCalledWith('t1');
    expect(closed).toBe(true);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('close on a RUNNING terminal asks first; Cancel does nothing', async () => {
    setup();
    const running = { ...idle, status: 'running' as const, commandStartedAt: Date.now() - 12 * MIN };
    let pending!: Promise<boolean>;
    act(() => { pending = actions.close({ id: 't2', name: 'server', activity: running }); });
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('server');
    expect(dialog.textContent).toContain('running for 12m');
    expect(api.deleteTerminalSession).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(await pending).toBe(false);
    expect(api.deleteTerminalSession).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('close on a RUNNING terminal, confirmed, calls DELETE', async () => {
    setup();
    const running = { ...idle, status: 'running' as const, commandStartedAt: Date.now() - 2 * MIN };
    let pending!: Promise<boolean>;
    act(() => { pending = actions.close({ id: 't2', name: 'server', activity: running }); });
    await screen.findByRole('alertdialog');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close terminal' })); });
    expect(await pending).toBe(true);
    expect(api.deleteTerminalSession).toHaveBeenCalledWith('t2');
  });

  it('a failed DELETE toasts and reports not closed', async () => {
    api.deleteTerminalSession.mockRejectedValue(new Error('boom'));
    setup();
    let closed: boolean | undefined;
    await act(async () => { closed = await actions.close({ id: 't1', name: 'scratch', activity: idle }); });
    expect(closed).toBe(false);
    expect(toast.showToast).toHaveBeenCalledWith('error', expect.stringMatching(/close the terminal: boom/));
  });

  it('rename PATCHes the name; colour PATCHes the colour', async () => {
    setup();
    await act(async () => { actions.rename('t1', 'build'); });
    expect(api.patchTerminal).toHaveBeenCalledWith('t1', { name: 'build' });
    await act(async () => { actions.setColor('t1', 'teal'); });
    expect(api.patchTerminal).toHaveBeenCalledWith('t1', { color: 'teal' });
    await act(async () => { actions.setColor('t1', null); });
    expect(api.patchTerminal).toHaveBeenCalledWith('t1', { color: null });
  });

  it('a refused PATCH toasts', async () => {
    api.patchTerminal.mockRejectedValue(new Error('400: bad colour'));
    setup();
    await act(async () => { actions.setColor('t1', 'teal'); });
    expect(toast.showToast).toHaveBeenCalledWith('error', expect.stringMatching(/bad colour/));
  });

  it('create makes a terminal in the project and resolves its row', async () => {
    api.createProjectTerminal.mockResolvedValue({ id: 't9', name: 'T9' });
    setup();
    let row: unknown;
    await act(async () => { row = await actions.create('ws-1'); });
    expect(api.createProjectTerminal).toHaveBeenCalledWith('ws-1');
    expect(row).toEqual({ id: 't9', name: 'T9' });
  });

  it('create past the cap toasts the limit and resolves null', async () => {
    const { ApiError } = await import('../../lib/api/base');
    api.createProjectTerminal.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'terminal_cap', max: 16 })));
    setup();
    let row: unknown = 'unset';
    await act(async () => { row = await actions.create('ws-1'); });
    expect(row).toBeNull();
    expect(toast.showToast).toHaveBeenCalledWith('error', expect.stringMatching(/Terminal limit reached: 16/));
  });
});
