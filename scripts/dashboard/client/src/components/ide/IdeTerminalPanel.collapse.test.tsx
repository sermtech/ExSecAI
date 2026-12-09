// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import IdeTerminalPanel from './IdeTerminalPanel';
import { freshSplitState, splitLeaf, leaves, type SplitState } from '../../lib/split-tree';
import { initProjectTerms } from '../terminals/project-terminals';
import type { ProjectTerminalsApi } from '../terminals/useProjectTerminals';
import type { TerminalRow } from '../../lib/api/terminal';

// The real TerminalView builds an xterm instance and opens a WebSocket. What
// matters here is only WHETHER it is mounted, how often, and what isVisible it
// is handed -- a remount is what costs a shell its scrollback.
const mountLog = vi.hoisted(() => ({ mounts: [] as string[] }));
vi.mock('../TerminalView', () => ({
  default: function MockTerminalView({ isVisible, terminalId }: { isVisible: boolean; terminalId: string }) {
    React.useEffect(() => { mountLog.mounts.push(terminalId); }, [terminalId]);
    return <div data-testid="terminal-view" data-visible={String(isVisible)} data-id={terminalId} />;
  },
}));
vi.mock('../terminals/terminal-feed', () => ({ useTerminalFeed: () => null }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

// react-resizable-panels constructs a ResizeObserver when a Group mounts, and
// jsdom has none. The split panel renders real Groups, so it needs a stub.
class StubResizeObserver {
  observe() { /* no layout in jsdom */ }
  unobserve() { /* no layout in jsdom */ }
  disconnect() { /* no layout in jsdom */ }
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver;

afterEach(cleanup);
beforeEach(() => { mountLog.mounts = []; });

const idle = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } as const;
const row = (id: string, alive = true): TerminalRow =>
  ({ id, name: id.toUpperCase(), color: null, workspaceId: 'ws1', cwd: 'E:/ws1', createdAt: 0, alive, activity: idle });

/** A ProjectTerminalsApi over a fixed layout, the way IdePage hands the lifted hook down. */
function api(rows: TerminalRow[], layout: SplitState<string>, dispatch = vi.fn()): ProjectTerminalsApi {
  const state = initProjectTerms(layout, rows.map(r => r.id));
  return {
    wsKey: 'ws1', workspaceId: 'ws1', state, loadError: null, focusPending: false,
    rowById: new Map(rows.map(r => [r.id, r])), ordered: rows, dispatch,
    create: vi.fn(), close: vi.fn(), rename: vi.fn(), setColor: vi.fn(), restart: vi.fn(),
    start: vi.fn(), rerun: vi.fn(),
  };
}

const one = () => api([row('t1'), row('t2', false)], freshSplitState(['t1', 't2']));

function renderPanel(props: Partial<React.ComponentProps<typeof IdeTerminalPanel>> = {}) {
  return render(<IdeTerminalPanel terminals={props.terminals ?? one()} isVisible {...props} />);
}

describe('IdeTerminalPanel collapsed', () => {
  it('keeps every terminal MOUNTED behind display:none, never unmounted', () => {
    renderPanel({ collapsed: true, pos: 'bottom' });
    const views = screen.getAllByTestId('terminal-view');
    expect(views).toHaveLength(1); // t2 is stopped: a tile, not a view
    // A collapsed panel that is still laid out would let the ResizeObserver fit
    // xterm to about one row and SIGWINCH the shell; hidden is the safe state.
    expect(views[0].closest('[style*="display: none"]')).not.toBeNull();
  });

  it('tells the terminals they are not visible, so the re-show refit fires on expand', () => {
    renderPanel({ collapsed: true });
    for (const view of screen.getAllByTestId('terminal-view')) {
      expect(view.dataset.visible).toBe('false');
    }
  });

  it('shows the strip with a chip per terminal saying whether its shell runs', () => {
    renderPanel({ collapsed: true });
    expect(screen.getByTestId('ide-panel-strip')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'T1, shell running' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'T2, stopped' })).toBeTruthy();
  });

  it('sits along the bottom or down the right, following the panel position', () => {
    const terminals = one();
    const { rerender } = render(<IdeTerminalPanel terminals={terminals} isVisible collapsed pos="bottom" />);
    expect(screen.getByTestId('ide-panel-strip').dataset.pos).toBe('bottom');
    rerender(<IdeTerminalPanel terminals={terminals} isVisible collapsed pos="right" />);
    expect(screen.getByTestId('ide-panel-strip').dataset.pos).toBe('right');
  });

  it('expands and focuses the terminal whose chip was clicked', () => {
    const dispatch = vi.fn();
    const onExpand = vi.fn();
    renderPanel({ collapsed: true, terminals: api([row('t1'), row('t2')], freshSplitState(['t1', 't2']), dispatch), onExpand });
    fireEvent.click(screen.getByRole('button', { name: 'T2, shell running' }));
    expect(dispatch).toHaveBeenCalledWith({ type: 'setActive', id: 't2' });
    expect(onExpand).toHaveBeenCalled();
  });

  it('expanded, offers move and collapse, and marks the active terminal visible', () => {
    const onTogglePos = vi.fn();
    const onCollapse = vi.fn();
    renderPanel({ collapsed: false, pos: 'bottom', onTogglePos, onCollapse });
    expect(screen.queryByTestId('ide-panel-strip')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Move panel to the right' }));
    expect(onTogglePos).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse panel' }));
    expect(onCollapse).toHaveBeenCalled();

    expect(screen.getAllByTestId('terminal-view').find(v => v.dataset.id === 't1')?.dataset.visible).toBe('true');
  });

  it('draws no layout chrome when the page gives it none (the mobile switcher)', () => {
    renderPanel({});
    expect(screen.queryByRole('button', { name: /Move panel/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Collapse panel' })).toBeNull();
  });
});

describe('IdeTerminalPanel groups', () => {
  const split = (dispatch = vi.fn()) => {
    let l = freshSplitState(['t1']);
    l = splitLeaf(l, l.focusedLeafId, 'row', ['t2']);
    return api([row('t1'), row('t2')], l, dispatch);
  };

  it('renders one group per leaf, each with its own tabs', () => {
    renderPanel({ terminals: split() });
    const groups = screen.getAllByTestId('terminal-group');
    expect(groups).toHaveLength(2);
    expect(groups[0].textContent).toContain('T1');
    expect(groups[0].textContent).not.toContain('T2');
    expect(groups[1].textContent).toContain('T2');
  });

  it('shows the active terminal of EVERY group at once -- that is the point of a split', () => {
    renderPanel({ terminals: split() });
    expect(screen.getAllByTestId('terminal-view').filter(v => v.dataset.visible === 'true')).toHaveLength(2);
  });

  it('marks which group is focused', () => {
    renderPanel({ terminals: split() });
    expect(screen.getAllByTestId('terminal-group').map(g => g.dataset.focused)).toEqual(['false', 'true']);
  });

  it('takes focus on a pointer down anywhere in a group', () => {
    const dispatch = vi.fn();
    const terminals = split(dispatch);
    renderPanel({ terminals });
    fireEvent.pointerDown(screen.getAllByTestId('terminal-group')[0]);
    expect(dispatch).toHaveBeenCalledWith({ type: 'focusLeaf', leafId: leaves(terminals.state!.layout.root)[0].id });
  });

  it('asks for a split in either direction', () => {
    const terminals = split();
    renderPanel({ terminals });
    fireEvent.click(screen.getByRole('button', { name: 'Split terminal right' }));
    expect(terminals.create).toHaveBeenCalledWith({ split: 'row' });
    fireEvent.click(screen.getByRole('button', { name: 'Split terminal down' }));
    expect(terminals.create).toHaveBeenCalledWith({ split: 'column' });
  });

  it('does NOT remount a terminal when the panel collapses or expands', () => {
    const terminals = split();
    const { rerender } = render(<IdeTerminalPanel terminals={terminals} isVisible />);
    expect(mountLog.mounts).toHaveLength(2);
    for (const collapsed of [true, false, true]) {
      rerender(<IdeTerminalPanel terminals={terminals} isVisible collapsed={collapsed} />);
    }
    // Still the two original mounts: collapsing hides chrome, it does not
    // rebuild the tree under it.
    expect(mountLog.mounts).toHaveLength(2);
  });
});
