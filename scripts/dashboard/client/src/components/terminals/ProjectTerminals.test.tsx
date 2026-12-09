// @vitest-environment jsdom
/**
 * ProjectTerminals: one project's terminals, from the SERVER (GET + the live
 * socket list + the activity topic), arranged in a server-saved split layout.
 *
 * TerminalView is a prop-recording stub (xterm does not run in jsdom). The API
 * module, the socket feed and the activity topic are faked at their modules, so
 * the real hook, reducer and view run.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent, within } from '@testing-library/react';
import type { TerminalActivity, TerminalRow } from '../../lib/api/terminal';
import { ApiError } from '../../lib/api/base';
import { freshSplitState, splitLeaf, leaves } from '../../lib/split-tree';
import { ConfirmProvider } from '../../contexts/ConfirmContext';

type ViewProps = {
  terminalId: string;
  isVisible: boolean;
  fontSize?: number;
  serverStt?: unknown;
  onSendInputRef?: (fn: (data: string) => void) => void;
  onClearRef?: (fn: () => void) => void;
};
const views = vi.hoisted(() => ({ log: [] as ViewProps[], mounts: [] as string[], sent: [] as Array<[string, string]> }));
vi.mock('../TerminalView', () => ({
  default: function MockTerminalView(p: ViewProps) {
    views.log.push(p);
    React.useEffect(() => { views.mounts.push(p.terminalId); }, [p.terminalId]);
    React.useEffect(() => { p.onSendInputRef?.((data) => views.sent.push([p.terminalId, data])); });
    return <div data-testid="terminal-view" data-id={p.terminalId} data-visible={String(p.isVisible)} data-stt={String(!!p.serverStt)} />;
  },
}));

// The live socket list and the activity topic, as controllable stores.
const live = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    rows: null as TerminalRow[] | null,
    activity: {} as Record<string, TerminalActivity>,
    listeners,
    emit() { for (const fn of listeners) fn(); },
  };
});
vi.mock('./terminal-feed', async () => {
  const R = await import('react');
  const sub = (fn: () => void) => { live.listeners.add(fn); return () => { live.listeners.delete(fn); }; };
  return { useTerminalFeed: () => R.useSyncExternalStore(sub, () => live.rows) };
});
vi.mock('./useTerminalActivity', async () => {
  const R = await import('react');
  const sub = (fn: () => void) => { live.listeners.add(fn); return () => { live.listeners.delete(fn); }; };
  return { useTerminalActivity: () => R.useSyncExternalStore(sub, () => live.activity) };
});

const api = vi.hoisted(() => ({
  get: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  putLayout: vi.fn(),
  start: vi.fn(),
  rerun: vi.fn(),
  restart: vi.fn(),
  del: vi.fn(),
  checkpoint: vi.fn(),
  voice: vi.fn(),
  input: vi.fn(),
}));
vi.mock('../../lib/api/terminal', async (orig) => ({
  ...(await orig<typeof import('../../lib/api/terminal')>()),
  getProjectTerminals: (...a: unknown[]) => api.get(...a),
  createProjectTerminal: (...a: unknown[]) => api.create(...a),
  patchTerminal: (...a: unknown[]) => api.patch(...a),
  putProjectLayout: (...a: unknown[]) => api.putLayout(...a),
  startTerminal: (...a: unknown[]) => api.start(...a),
  rerunTerminal: (...a: unknown[]) => api.rerun(...a),
  restartTerminal: (...a: unknown[]) => api.restart(...a),
  deleteTerminalSession: (...a: unknown[]) => api.del(...a),
  getTerminalCheckpoint: (...a: unknown[]) => api.checkpoint(...a),
  putTerminalVoiceTarget: (...a: unknown[]) => api.voice(...a),
  postTerminalInput: (...a: unknown[]) => api.input(...a),
}));

const showToast = vi.fn();
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
const mobile = vi.hoisted(() => ({ on: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.on, useIsCompact: () => mobile.on }));

class StubResizeObserver { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver;

import ProjectTerminals from './ProjectTerminals';
import { resetTerminalAttention, isOnScreen } from './terminal-attention';

const idle: TerminalActivity = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null };
function row(id: string, over: Partial<TerminalRow> = {}): TerminalRow {
  return { id, name: id.toUpperCase(), color: null, workspaceId: 'ws1', cwd: 'E:/ws1', createdAt: 0, alive: true, activity: idle, ...over };
}

/** Let promises (GET, POST, ...) resolve and their state land. */
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

function serve(terminals: TerminalRow[], layout: unknown = null) {
  api.get.mockResolvedValue({ terminals, layout, max: 16 });
}

/** The socket list delivers a new snapshot of EVERY project's terminals. */
function feed(rows: TerminalRow[]) {
  act(() => { live.rows = rows; live.emit(); });
}

type Props = React.ComponentProps<typeof ProjectTerminals>;
function mount(over: Partial<Props> = {}) {
  const props: Props = { workspaceId: 'ws1', isVisible: true, ...over };
  const wrap = (p: Props) => <ConfirmProvider><ProjectTerminals {...p} /></ConfirmProvider>;
  const utils = render(wrap(props));
  return { ...utils, rerender: (next: Partial<Props>) => utils.rerender(wrap({ ...props, ...next })) };
}

const viewFor = (id: string) => screen.getAllByTestId('terminal-view').find(v => v.dataset.id === id);
const tabs = () => screen.getAllByRole('tab').map(t => t.getAttribute('data-terminal-id'));

beforeEach(() => {
  views.log.length = 0;
  views.mounts.length = 0;
  views.sent.length = 0;
  live.rows = null;
  live.activity = {};
  mobile.on = false;
  for (const fn of Object.values(api)) fn.mockReset();
  api.putLayout.mockResolvedValue(undefined);
  api.del.mockResolvedValue({ ok: true });
  api.patch.mockImplementation(async (id: string, patch: Partial<TerminalRow>) => row(id, patch));
  api.checkpoint.mockResolvedValue({ ok: true, scrollback: 'PS E:\\ws1> npm test\r\nok\r\n', lastCommandLine: 'npm test' });
  api.voice.mockResolvedValue({ ok: true });
  api.input.mockResolvedValue({ ok: true });
  showToast.mockClear();
  resetTerminalAttention();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('state comes from the server', () => {
  it('loads the project and shows its terminals in the saved layout', async () => {
    let l = freshSplitState(['a']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['b']);
    serve([row('a'), row('b')], l);
    mount();
    await settle();
    expect(api.get).toHaveBeenCalledWith('ws1');
    const groups = screen.getAllByTestId('terminal-group');
    expect(groups).toHaveLength(2);
    expect(within(groups[0]).getByText('A')).toBeTruthy();
    expect(within(groups[1]).getByText('B')).toBeTruthy();
  });

  it('General is the project key `general`', async () => {
    serve([]);
    mount({ workspaceId: null });
    await settle();
    expect(api.get).toHaveBeenCalledWith('general');
  });

  it('an invalid saved layout becomes one group holding every terminal', async () => {
    serve([row('a'), row('b')], { root: 'garbage' });
    mount();
    await settle();
    expect(screen.getAllByTestId('terminal-group')).toHaveLength(1);
    expect(tabs()).toEqual(['a', 'b']);
  });

  it('follows the live list: a terminal opened elsewhere appears, one closed elsewhere goes', async () => {
    serve([row('a')]);
    mount();
    await settle();
    feed([row('a'), row('b'), row('x', { workspaceId: 'other' })]);
    expect(tabs()).toEqual(['a', 'b']);
    feed([row('b')]);
    expect(tabs()).toEqual(['b']);
  });

  it('an empty project offers a terminal instead of spawning one', async () => {
    serve([]);
    mount();
    await settle();
    expect(api.create).not.toHaveBeenCalled();
    expect(screen.getByText(/No terminals in this project/)).toBeTruthy();
  });

  it('a different project shows ITS terminals, never the previous one\'s', async () => {
    api.get.mockImplementation(async (key: string) => ({ terminals: [row(`${key}-t`, { workspaceId: key })], layout: null, max: 16 }));
    const { rerender } = mount({ workspaceId: 'wsA' });
    await settle();
    expect(tabs()).toEqual(['wsA-t']);
    rerender({ workspaceId: 'wsB' });
    expect(screen.queryAllByRole('tab').map(t => t.getAttribute('data-terminal-id'))).not.toContain('wsA-t');
    await settle();
    expect(tabs()).toEqual(['wsB-t']);
  });
});

describe('creating terminals', () => {
  it('"+" asks the server for one in this project and shows it at once, active', async () => {
    serve([row('a')]);
    api.create.mockResolvedValue(row('n'));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }));
    await settle();
    expect(api.create).toHaveBeenCalledWith('ws1');
    expect(tabs()).toEqual(['a', 'n']);
    expect(viewFor('n')?.dataset.visible).toBe('true');
  });

  it('past the cap, a toast says so and nothing opens', async () => {
    serve([row('a')]);
    api.create.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'terminal_cap', max: 16 })));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }));
    await settle();
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/limit reached.*16/i));
    expect(tabs()).toEqual(['a']);
  });

  it('split right / split down opens a new terminal in a new group', async () => {
    serve([row('a')]);
    api.create.mockResolvedValueOnce(row('r')).mockResolvedValueOnce(row('d'));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Split terminal right' }));
    await settle();
    expect(screen.getAllByTestId('terminal-group')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Split terminal down' }));
    await settle();
    expect(screen.getAllByTestId('terminal-group')).toHaveLength(3);
  });
});

describe('the layout is saved on the server', () => {
  it('a change is PUT, debounced, and the load itself is not', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    serve([row('a'), row('b')], freshSplitState(['a', 'b']));
    mount();
    await settle();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(api.putLayout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: /B/ }));
    fireEvent.click(screen.getByRole('tab', { name: /A/ }));
    fireEvent.click(screen.getByRole('tab', { name: /B/ }));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(api.putLayout).toHaveBeenCalledTimes(1);
    const [key, layout] = api.putLayout.mock.calls[0];
    expect(key).toBe('ws1');
    expect(leaves((layout as ReturnType<typeof freshSplitState<string>>).root)[0].activeTabId).toBe('b');
  });
});

describe('closing, renaming, colour', () => {
  it('close kills over REST (never a socket destroy) and the terminal leaves', async () => {
    serve([row('a'), row('b')]);
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Close terminal B' }));
    await settle();
    expect(api.del).toHaveBeenCalledWith('b');
    feed([row('a')]);
    expect(tabs()).toEqual(['a']);
  });

  it('closing a RUNNING terminal asks first, naming it; Cancel sends no DELETE and keeps the tab', async () => {
    const running: TerminalActivity = { status: 'running', exitCode: null, commandStartedAt: Date.now() - 3 * 60_000, lastFinish: null };
    serve([row('a', { name: 'server', activity: running })]);
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Close terminal server' }));
    await settle();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/server/);
    expect(dialog.textContent).toMatch(/running for 3m/);
    expect(api.del).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    await settle();
    expect(api.del).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(tabs()).toEqual(['a']);
  });

  it('closing a RUNNING terminal and confirming sends the DELETE and the terminal leaves', async () => {
    const running: TerminalActivity = { status: 'running', exitCode: null, commandStartedAt: Date.now() - 60_000, lastFinish: null };
    serve([row('a'), row('b', { name: 'server', activity: running })]);
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Close terminal server' }));
    await screen.findByRole('alertdialog');
    expect(api.del).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close terminal' })); });
    await settle();
    expect(api.del).toHaveBeenCalledWith('b');
    feed([row('a')]);
    expect(tabs()).toEqual(['a']);
  });

  it('closing an IDLE terminal sends the DELETE at once, with no prompt', async () => {
    serve([row('a')]);
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Close terminal A' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await settle();
    expect(api.del).toHaveBeenCalledWith('a');
  });

  it('the live activity decides: a terminal that turned running since the load asks', async () => {
    serve([row('a')]);
    mount();
    await settle();
    act(() => {
      live.activity = { a: { status: 'running', exitCode: null, commandStartedAt: Date.now(), lastFinish: null } };
      live.emit();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close terminal A' }));
    await screen.findByRole('alertdialog');
    expect(api.del).not.toHaveBeenCalled();
  });

  it('a failed close says so and keeps the terminal', async () => {
    serve([row('a')]);
    api.del.mockRejectedValue(new Error('boom'));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Close terminal A' }));
    await settle();
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/boom/));
    expect(tabs()).toEqual(['a']);
  });

  it('rename goes to the server (double-click the name, type, Enter)', async () => {
    serve([row('a')]);
    mount();
    await settle();
    fireEvent.doubleClick(screen.getByText('A'));
    const input = screen.getByRole('textbox', { name: 'Terminal name' });
    fireEvent.change(input, { target: { value: '  build  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await settle();
    expect(api.patch).toHaveBeenCalledWith('a', { name: 'build' });
  });

  it('a colour is picked while renaming and goes to the server', async () => {
    serve([row('a')]);
    mount();
    await settle();
    fireEvent.doubleClick(screen.getByText('A'));
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Color teal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Color teal' }));
    await settle();
    expect(api.patch).toHaveBeenCalledWith('a', { color: 'teal' });
  });

  it('restart asks the server for a fresh shell under the SAME id: nothing is created or closed, the tab stays', async () => {
    serve([row('a'), row('b', { name: 'server' })]);
    api.restart.mockResolvedValue(row('b', { name: 'server' }));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('tab', { name: /server/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Restart terminal' }));
    await settle();
    expect(api.restart).toHaveBeenCalledWith('b');
    expect(api.create).not.toHaveBeenCalled();
    expect(api.del).not.toHaveBeenCalled();
    expect(tabs()).toEqual(['a', 'b']);
  });

  it('a refused restart is toasted', async () => {
    serve([row('a')]);
    api.restart.mockRejectedValue(new ApiError(400, 'Project directory not found'));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Restart terminal' }));
    await settle();
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/Could not restart the terminal: .*not found/));
  });
});

describe('a stopped terminal is a tile, never a shell', () => {
  it('renders the tile with its saved output instead of attaching a view', async () => {
    serve([row('a', { alive: false, activity: { ...idle, status: 'stopped' } })]);
    mount();
    await settle();
    expect(screen.queryByTestId('terminal-view')).toBeNull();
    const tile = screen.getByTestId('stopped-terminal');
    expect(api.checkpoint).toHaveBeenCalledWith('a');
    expect(tile.querySelector('pre')?.textContent).toContain('npm test');
  });

  it('Start shell starts it under the same id, and the tile gives way once the list says it runs', async () => {
    serve([row('a', { alive: false })]);
    api.start.mockResolvedValue(row('a'));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Start shell' }));
    await settle();
    expect(api.start).toHaveBeenCalledWith('a');
    feed([row('a')]);
    expect(viewFor('a')).toBeTruthy();
    expect(screen.queryByTestId('stopped-terminal')).toBeNull();
  });

  it('Re-run is offered with the last command, and a failed start gives the buttons back', async () => {
    serve([row('a', { alive: false })]);
    api.rerun.mockRejectedValue(new Error('409: alive'));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Re-run npm test' }));
    await settle();
    expect(api.rerun).toHaveBeenCalledWith('a');
    expect(showToast).toHaveBeenCalledWith('error', 'Re-run failed: 409: alive');
    expect((screen.getByRole('button', { name: 'Start shell' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers no Re-run when the last command was the exit that stopped it (CODE-23)', async () => {
    serve([row('a', { alive: false })]);
    api.checkpoint.mockResolvedValue({ ok: true, scrollback: 'PS> exit', lastCommandLine: ' exit ' });
    mount();
    await settle();
    expect(screen.queryByRole('button', { name: /^Re-run/ })).toBeNull();
  });

  it('Start shell is a neutral fill, never the accent: three stopped splits drew three green buttons (CODE-23)', async () => {
    serve([row('a', { alive: false })]);
    mount();
    await settle();
    const start = screen.getByRole('button', { name: 'Start shell' }) as HTMLButtonElement;
    expect(start.getAttribute('style') ?? '').not.toContain('--pt-accent');
  });

  it('offers no Re-run when no last command is known', async () => {
    serve([row('a', { alive: false })]);
    api.checkpoint.mockResolvedValue({ ok: true, scrollback: '', lastCommandLine: null });
    mount();
    await settle();
    expect(screen.queryByRole('button', { name: /^Re-run/ })).toBeNull();
  });

  it('offers Resume Claude only when the checkpoint has a resume command, and its title shows the command', async () => {
    serve([row('a', { alive: false })]);
    mount();
    await settle();
    expect(screen.queryByRole('button', { name: /Resume Claude/ })).toBeNull();
  });

  it('Resume Claude starts the terminal with { resume: true } for that id', async () => {
    serve([row('a', { alive: false })]);
    api.checkpoint.mockResolvedValue({
      ok: true, scrollback: '', lastCommandLine: null,
      resume: { kind: 'claude', command: 'claude --resume abc123' }, savedAt: 1760000000000,
    });
    api.start.mockResolvedValue(row('a'));
    mount();
    await settle();
    const btn = screen.getByRole('button', { name: /Resume Claude/ });
    expect(btn.getAttribute('title')).toContain('claude --resume abc123');
    fireEvent.click(btn);
    await settle();
    expect(api.start).toHaveBeenCalledWith('a', { resume: true });
  });

  it.each([
    ['codex', 'Resume Codex', 'codex resume 01a1d7ca-d6a9-7752-b7f0-a8e48a419ff7'],
    ['opencode', 'Resume OpenCode', 'opencode --session ses_abc'],
    ['pi', 'Resume Pi', 'pi --session "C:/x y/s.jsonl"'],
  ])('a %s checkpoint offers "%s"', async (kind, label, command) => {
    serve([row('a', { alive: false })]);
    api.checkpoint.mockResolvedValue({ ok: true, scrollback: '', lastCommandLine: null, resume: { kind, command }, savedAt: null });
    mount();
    await settle();
    const btn = screen.getByRole('button', { name: label });
    expect(btn.getAttribute('title')).toContain(command);
    expect(screen.queryByRole('button', { name: /Resume Claude/ })).toBeNull();
  });

  it('a failed resume toasts like Start and gives the buttons back', async () => {
    serve([row('a', { alive: false })]);
    api.checkpoint.mockResolvedValue({
      ok: true, scrollback: '', lastCommandLine: null,
      resume: { kind: 'claude', command: 'claude --resume abc123' }, savedAt: null,
    });
    api.start.mockRejectedValue(new Error('400: no_resume'));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Resume Claude/ }));
    await settle();
    expect(showToast).toHaveBeenCalledWith('error', 'Resume Claude failed: 400: no_resume');
    expect((screen.getByRole('button', { name: 'Start shell' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a checkpoint that cannot be read says so instead of showing nothing', async () => {
    serve([row('a', { alive: false })]);
    api.checkpoint.mockRejectedValue(new Error('404: gone'));
    mount();
    await settle();
    expect(screen.getByText(/Saved output unavailable: 404: gone/)).toBeTruthy();
  });

  describe('auto-resume (the server says autoResume)', () => {
    const eligible = { ok: true, scrollback: '', lastCommandLine: null, resume: null, savedAt: null, autoResume: true };

    it('starts it ONCE when the tile is first visible, saying "Resuming..."', async () => {
      serve([row('a', { alive: false })]);
      api.checkpoint.mockResolvedValue(eligible);
      api.start.mockResolvedValue(row('a'));
      mount();
      await settle();
      expect(api.start).toHaveBeenCalledTimes(1);
      expect(api.start).toHaveBeenCalledWith('a', { auto: true });
      expect(screen.getByText(/Resuming\.\.\./)).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Start shell' }) as HTMLButtonElement).disabled).toBe(true);
      // A re-render (the live list ticking) never starts it again.
      feed([row('a', { alive: false })]);
      await settle();
      expect(api.start).toHaveBeenCalledTimes(1);
    });

    it('never starts while the tile is hidden, and starts once when it is shown', async () => {
      serve([row('a', { alive: false })]);
      api.checkpoint.mockResolvedValue(eligible);
      api.start.mockResolvedValue(row('a'));
      const { rerender } = mount({ isVisible: false });
      await settle();
      expect(api.checkpoint).not.toHaveBeenCalled();
      expect(api.start).not.toHaveBeenCalled();
      rerender({ isVisible: true });
      await settle();
      expect(api.start).toHaveBeenCalledTimes(1);
      expect(api.start).toHaveBeenCalledWith('a', { auto: true });
      rerender({ isVisible: false });
      rerender({ isVisible: true });
      await settle();
      expect(api.start).toHaveBeenCalledTimes(1);
    });

    it('does not start when the checkpoint does not say autoResume', async () => {
      serve([row('a', { alive: false })]);
      api.checkpoint.mockResolvedValue({ ...eligible, autoResume: false });
      mount();
      await settle();
      expect(api.start).not.toHaveBeenCalled();
      expect(screen.queryByText(/Resuming\.\.\./)).toBeNull();
    });

    it('ignores 409 terminal_alive (another device won): no toast', async () => {
      serve([row('a', { alive: false })]);
      api.checkpoint.mockResolvedValue(eligible);
      api.start.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'Terminal is already running', code: 'terminal_alive' })));
      mount();
      await settle();
      expect(api.start).toHaveBeenCalledTimes(1);
      expect(showToast).not.toHaveBeenCalled();
    });

    it('shows any other failure and gives the buttons back', async () => {
      serve([row('a', { alive: false })]);
      api.checkpoint.mockResolvedValue(eligible);
      api.start.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'not eligible', code: 'not_eligible' })));
      mount();
      await settle();
      expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/^Resume failed: 409/));
      expect((screen.getByRole('button', { name: 'Start shell' }) as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByText(/Resuming\.\.\./)).toBeNull();
      expect(api.start).toHaveBeenCalledTimes(1);
    });
  });
});

describe('status', () => {
  it('a dot per tab: running, failed with its code, stopped -- and none for unknown', async () => {
    serve([
      row('r', { activity: { ...idle, status: 'running', commandStartedAt: 1 } }),
      row('f', { activity: { ...idle, status: 'failed', exitCode: 7 } }),
      row('u', { activity: { ...idle, status: 'unknown' } }),
    ]);
    mount();
    await settle();
    const dotOf = (id: string) => screen.getByRole('tab', { name: new RegExp(id.toUpperCase()) }).querySelector('[data-testid="terminal-dot"]');
    expect(dotOf('r')?.getAttribute('data-kind')).toBe('running');
    expect(dotOf('f')?.getAttribute('title')).toBe('Failed (exit 7)');
    expect(dotOf('u')).toBeNull();
  });

  it('the activity topic overrides the row it was loaded with', async () => {
    serve([row('a')]);
    mount();
    await settle();
    act(() => { live.activity = { a: { ...idle, status: 'running', commandStartedAt: 5 } }; live.emit(); });
    const dot = screen.getByRole('tab', { name: /A/ }).querySelector('[data-testid="terminal-dot"]');
    expect(dot?.getAttribute('data-kind')).toBe('running');
  });

  it('reports what it shows, so a finish there is not news', async () => {
    let l = freshSplitState(['a', 'b']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['c']);
    serve([row('a'), row('b'), row('c')], l);
    const { rerender } = mount();
    await settle();
    expect(isOnScreen('a') && isOnScreen('c')).toBe(true);
    expect(isOnScreen('b')).toBe(false);
    rerender({ isVisible: false });
    expect(isOnScreen('a')).toBe(false);
  });
});

describe('mounting: hidden, never unmounted', () => {
  it('every terminal stays mounted; only each group\'s active one is visible', async () => {
    let l = freshSplitState(['a', 'b']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['c']);
    serve([row('a'), row('b'), row('c')], l);
    mount();
    await settle();
    expect(screen.getAllByTestId('terminal-view')).toHaveLength(3);
    expect(viewFor('a')?.dataset.visible).toBe('true');
    expect(viewFor('b')?.dataset.visible).toBe('false');
    expect(viewFor('b')?.closest('[style*="display: none"]')).not.toBeNull();
    expect(viewFor('c')?.dataset.visible).toBe('true');
  });

  it('gives the voice transport to exactly one terminal: the focused group\'s active one', async () => {
    let l = freshSplitState(['a']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['c']);
    serve([row('a'), row('c')], l);
    mount({ serverStt: {} as never });
    await settle();
    const withStt = screen.getAllByTestId('terminal-view').filter(v => v.dataset.stt === 'true');
    expect(withStt.map(v => v.dataset.id)).toEqual(['c']);
  });
});

describe('requests from the chat panel', () => {
  it('a focus request shows that terminal without ever showing the previous one on the way', async () => {
    serve([row('a'), row('b')]);
    const { rerender } = mount({ isVisible: false });
    await settle();
    views.log.length = 0;
    rerender({ isVisible: true, focusTerminalId: 'b' });
    expect(views.log.filter(v => v.terminalId === 'a' && v.isVisible)).toEqual([]);
    expect(viewFor('b')?.dataset.visible).toBe('true');
  });

  it('a request for a terminal not listed yet lands when it arrives, once', async () => {
    serve([row('a')]);
    const { rerender } = mount({ focusTerminalId: 'late' });
    await settle();
    feed([row('a'), row('late')]);
    expect(viewFor('late')?.dataset.visible).toBe('true');
    rerender({ focusTerminalId: 'late' });
    fireEvent.click(screen.getByRole('tab', { name: /^A/ }));
    expect(viewFor('a')?.dataset.visible).toBe('true');
  });

  it('reports nothing while loading or while a requested terminal is on its way, so it cannot cancel the request', async () => {
    serve([row('a')]);
    const onFocusedTerminalChange = vi.fn();
    mount({ focusTerminalId: 'late', onFocusedTerminalChange });
    expect(onFocusedTerminalChange).not.toHaveBeenCalled();
    await settle();
    expect(onFocusedTerminalChange).not.toHaveBeenCalled();
    feed([row('a'), row('late')]);
    expect(onFocusedTerminalChange).toHaveBeenLastCalledWith('late');
  });

  it('a click while a request waits IS reported: the user picked, and that replaces the request', async () => {
    serve([row('a'), row('b')]);
    const onFocusedTerminalChange = vi.fn();
    mount({ focusTerminalId: 'gone', onFocusedTerminalChange });
    await settle();
    expect(onFocusedTerminalChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: /^B/ }));
    expect(onFocusedTerminalChange).toHaveBeenLastCalledWith('b');
  });

  it('reports the terminal on screen on mount and whenever it changes', async () => {
    serve([row('a'), row('b')]);
    const onFocusedTerminalChange = vi.fn();
    mount({ onFocusedTerminalChange });
    await settle();
    expect(onFocusedTerminalChange).toHaveBeenLastCalledWith('a');
    fireEvent.click(screen.getByRole('tab', { name: /B/ }));
    expect(onFocusedTerminalChange).toHaveBeenLastCalledWith('b');
  });
});

describe('showPair: the chat panel asks for two terminals side by side', () => {
  const groups = () => screen.getAllByTestId('terminal-group');
  const groupTabs = (g: HTMLElement) => within(g).getAllByRole('tab').map(t => t.getAttribute('data-terminal-id'));

  it('a new nonce lays the pair out once both are listed; the same nonce again does nothing', async () => {
    serve([row('a'), row('b'), row('c')]);
    const { rerender } = mount({ showPair: { first: 'c', second: 'b', nonce: 1 } });
    await settle();
    expect(groups().map(groupTabs)).toEqual([['c'], ['b', 'a']]);
    // The user re-arranges; the same nonce must not undo it.
    fireEvent.click(screen.getByRole('button', { name: 'Layout: one terminal' }));
    expect(groups()).toHaveLength(1);
    rerender({ showPair: { first: 'c', second: 'b', nonce: 1 } });
    expect(groups()).toHaveLength(1);
    // A new nonce applies again.
    rerender({ showPair: { first: 'a', second: 'b', nonce: 2 } });
    expect(groups().map(groupTabs)).toEqual([['a'], ['b', 'c']]);
  });

  it('waits while one terminal is not listed yet, then applies once it arrives', async () => {
    serve([row('a'), row('b')]);
    mount({ showPair: { first: 'a', second: 'late', nonce: 1 } });
    await settle();
    expect(groups()).toHaveLength(1);
    feed([row('a'), row('b'), row('late')]);
    expect(groups().map(groupTabs)).toEqual([['a'], ['late', 'b']]);
  });
});

describe('per-group voice target and Ctrl+C', () => {
  it('act on that group\'s active terminal, by id, over REST', async () => {
    serve([row('a')]);
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Set voice target A' }));
    expect(api.voice).toHaveBeenCalledWith({ sessionId: 'a' });
    fireEvent.click(screen.getByRole('button', { name: 'Send Ctrl+C to A' }));
    expect(api.input).toHaveBeenCalledWith({ sessionId: 'a', key: 'ctrl-c' });
  });
});

describe('dragging a terminal into another group', () => {
  it('moves it there', async () => {
    let l = freshSplitState(['a']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['b', 'c']);
    serve([row('a'), row('b'), row('c')], l);
    mount();
    await settle();
    const data = new Map<string, string>();
    const dataTransfer = {
      types: [] as string[],
      setData: (k: string, v: string) => { data.set(k, v); dataTransfer.types.push(k); },
      getData: (k: string) => data.get(k) ?? '',
      effectAllowed: '', dropEffect: '',
    };
    fireEvent.dragStart(screen.getByRole('tab', { name: /C/ }), { dataTransfer });
    const [left] = screen.getAllByTestId('terminal-group');
    fireEvent.dragOver(left, { dataTransfer });
    fireEvent.drop(left, { dataTransfer });
    const groups = screen.getAllByTestId('terminal-group');
    expect(within(groups[0]).getAllByRole('tab').map(t => t.getAttribute('data-terminal-id'))).toEqual(['a', 'c']);
  });
});

describe('dropping a file from the explorer', () => {
  const fileDrag = (payload: object) => {
    const data = new Map<string, string>([['application/x-exsecai-file', JSON.stringify(payload)]]);
    return { types: [...data.keys()], getData: (k: string) => data.get(k) ?? '', dropEffect: '' };
  };

  it('types the quoted ABSOLUTE path at the focused group\'s terminal, never a return', async () => {
    // Absolute, because a terminal opened in a subfolder ("Open terminal here")
    // would resolve the project-relative path against the wrong folder.
    let l = freshSplitState(['a']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['b']);
    serve([row('a'), row('b', { cwd: 'E:\\ws1\\scripts' })], l);
    mount();
    await settle();
    const target = screen.getAllByTestId('terminal-group')[0].parentElement!;
    fireEvent.drop(target, { dataTransfer: fileDrag({
      scope: 'workspace', workspaceId: 'ws1', path: "docs/it's.md", name: "it's.md", type: 'file',
      absolutePath: "E:\\ws1\\docs\\it's.md",
    }) });
    expect(views.sent).toEqual([['b', "'E:\\ws1\\docs\\it''s.md' "]]);
  });

  it('refuses a workspace drag that carries no absolute path, loudly, rather than type a path relative to the wrong folder', async () => {
    serve([row('a')]);
    mount();
    await settle();
    const target = screen.getAllByTestId('terminal-group')[0].parentElement!;
    fireEvent.drop(target, { dataTransfer: fileDrag({ scope: 'workspace', workspaceId: 'ws1', path: 'x.md', name: 'x.md', type: 'file' }) });
    expect(views.sent).toEqual([]);
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/folder on disk/));
  });

  it('a project (General) drag types its project-relative path: General terminals run at the data root', async () => {
    serve([row('a', { workspaceId: null })]);
    mount({ workspaceId: null });
    await settle();
    const target = screen.getAllByTestId('terminal-group')[0].parentElement!;
    fireEvent.drop(target, { dataTransfer: fileDrag({ scope: 'project', path: 'TASKS/a.md', name: 'a.md', type: 'file' }) });
    expect(views.sent).toEqual([['a', "'TASKS/a.md' "]]);
  });

  it('refuses a file from another workspace, loudly', async () => {
    serve([row('a')]);
    mount();
    await settle();
    const target = screen.getAllByTestId('terminal-group')[0].parentElement!;
    fireEvent.drop(target, { dataTransfer: fileDrag({ scope: 'workspace', workspaceId: 'other', path: 'x.md', name: 'x.md', type: 'file' }) });
    expect(views.sent).toEqual([]);
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/different workspace/));
  });
});

describe('header', () => {
  it('names the directory the active terminal runs in', async () => {
    serve([row('a', { cwd: 'E:/PROJECTS/app' })]);
    mount();
    await settle();
    expect(screen.getByText('E:/PROJECTS/app')).toBeTruthy();
  });

  it('font size changes reach every terminal', async () => {
    serve([row('a')]);
    mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Increase font size' }));
    expect(views.log[views.log.length - 1].fontSize).toBe(14);
  });
});

describe('on a phone', () => {
  it('shows one terminal at a time and a drawer that lists them all', async () => {
    mobile.on = true;
    let l = freshSplitState(['a']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['b']);
    serve([row('a'), row('b')], l);
    mount();
    await settle();
    expect(screen.getAllByTestId('terminal-view').filter(v => v.dataset.visible === 'true')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Terminals' }));
    const drawer = screen.getByRole('dialog', { name: 'Terminals' });
    fireEvent.click(within(drawer).getByText('A'));
    expect(viewFor('a')?.dataset.visible).toBe('true');
    expect(viewFor('b')?.dataset.visible).toBe('false');
  });

  // Design Rule H2: 44px on a finger, with the square WebKit hit layer.
  const HIT = ['coarse:min-h-11', 'relative', 'before:absolute', "before:content-['']", 'before:-inset-px'];
  const cls = (el: HTMLElement) => (el.getAttribute('class') ?? '').split(/\s+/);

  it('every phone control is 44px on a finger', async () => {
    mobile.on = true;
    serve([row('a'), row('b')]);
    mount();
    await settle();
    const strip = screen.getByRole('button', { name: 'Terminals' }).parentElement as HTMLElement;
    expect(cls(strip)).toContain('coarse:h-12');
    for (const name of ['Terminals', 'New terminal']) {
      expect(cls(screen.getByRole('button', { name }))).toEqual(expect.arrayContaining([...HIT, 'coarse:min-w-11']));
    }
    for (const tab of within(strip).getAllByRole('button').filter(b => /^(A|B)$/.test(b.textContent ?? ''))) {
      expect(cls(tab)).toEqual(expect.arrayContaining(HIT));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Terminals' }));
    const drawer = screen.getByRole('dialog', { name: 'Terminals' });
    expect(cls(within(drawer).getByRole('button', { name: 'Close terminal A' }))).toEqual(expect.arrayContaining([...HIT, 'coarse:min-w-11']));
    expect(cls(within(drawer).getByRole('button', { name: 'Open a terminal' }))).toEqual(expect.arrayContaining(HIT));
    expect(cls(within(drawer).getByText('A').parentElement as HTMLElement)).toContain('coarse:h-11');
  });

  it('the empty state Open a terminal is 44px on a finger', async () => {
    mobile.on = true;
    serve([]);
    mount();
    await settle();
    expect(cls(screen.getByRole('button', { name: 'Open a terminal' }))).toEqual(expect.arrayContaining(HIT));
  });
});

describe('layout presets', () => {
  const four = () => [row('a'), row('b'), row('c'), row('d')];
  const btn = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const LABELS = ['Layout: one terminal', 'Layout: two side by side', 'Layout: two stacked', 'Layout: two by two'];
  const pressed = () => LABELS.filter(l => btn(l).getAttribute('aria-pressed') === 'true');
  const groups = () => screen.getAllByTestId('terminal-group');
  /** Per group, the visible terminal first then its background tabs. */
  const visibleViews = () => screen.getAllByTestId('terminal-view').filter(v => v.dataset.visible === 'true').map(v => v.dataset.id);
  const groupTabs = (g: HTMLElement) => within(g).getAllByRole('tab').map(t => t.getAttribute('data-terminal-id'));

  it('renders the four buttons with their labels; a group of 4 reads as "one"', async () => {
    serve(four());
    mount();
    await settle();
    for (const l of LABELS) expect(btn(l)).toBeTruthy();
    expect(pressed()).toEqual(['Layout: one terminal']);
    expect(groups()).toHaveLength(1);
  });

  it('each preset shows 1, 2, 2, 4 of the existing terminals, creates none, and saves ONCE per click', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    serve(four(), freshSplitState(['a', 'b', 'c', 'd']));
    mount();
    await settle();
    const steps: [string, number][] = [
      ['Layout: two side by side', 2], ['Layout: two stacked', 2], ['Layout: two by two', 4], ['Layout: one terminal', 1],
    ];
    let saves = 0;
    for (const [label, panes] of steps) {
      fireEvent.click(btn(label));
      act(() => { vi.advanceTimersByTime(2000); });
      saves += 1;
      expect(groups()).toHaveLength(panes);
      expect(visibleViews()).toHaveLength(panes);
      expect(pressed()).toEqual([label]);
      expect(api.putLayout).toHaveBeenCalledTimes(saves);
    }
    expect(api.create).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('terminal-view')).toHaveLength(4);
    const [key, saved] = api.putLayout.mock.calls[saves - 1];
    expect(key).toBe('ws1');
    expect(leaves((saved as ReturnType<typeof freshSplitState<string>>).root)).toHaveLength(1);
  });

  it('puts the ACTIVE terminal first and the leftovers behind the last pane', async () => {
    serve(four(), freshSplitState(['a', 'b', 'c', 'd']));
    mount();
    await settle();
    fireEvent.click(screen.getByRole('tab', { name: /C/ }));
    fireEvent.click(btn('Layout: two side by side'));
    const [first, second] = groups();
    expect(groupTabs(first)).toEqual(['c']);
    expect(groupTabs(second)).toEqual(['a', 'b', 'd']);
    expect(visibleViews()).toEqual(['c', 'a']);
  });

  it('a hand-made layout highlights none', async () => {
    let l = freshSplitState(['a', 'b', 'c', 'd']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['b']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['c']);
    serve(four(), l);
    mount();
    await settle();
    expect(groups()).toHaveLength(3);
    expect(pressed()).toEqual([]);
  });

  it('with ONE terminal only "one" is enabled, and the others say why', async () => {
    serve([row('a')]);
    mount();
    await settle();
    expect(btn('Layout: one terminal').disabled).toBe(false);
    for (const l of LABELS.slice(1)) {
      expect(btn(l).disabled).toBe(true);
      expect(btn(l).title).toMatch(/at least two terminals/);
    }
  });

  it('with no terminals every preset is disabled (not hidden)', async () => {
    serve([]);
    mount();
    await settle();
    for (const l of LABELS) expect(btn(l).disabled).toBe(true);
  });

  it('is not offered on a phone: the mobile mode is always one pane', async () => {
    mobile.on = true;
    serve(four());
    mount();
    await settle();
    expect(screen.queryByRole('button', { name: /^Layout:/ })).toBeNull();
  });
});
