// @vitest-environment jsdom
/**
 * Open chats (calm D11): the ONE list behind the desktop header title's menu
 * and the phone's sheet -- switch, close, every chat, a new chat, a terminal.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import OpenChatsList from './OpenChatsList';
import type { ChatTabView } from './ChatTabs';

afterEach(cleanup);

const tabs: ChatTabView[] = [
  { key: 'main', title: 'Plan the week', projectId: 'general', harness: 'pi', state: 'idle', closable: false },
  { key: 'agent:fw/a', title: 'Redesign', project: 'work', projectId: 'fw', harness: 'claude-code', state: 'unread', closable: true },
  { key: 'terminal:general', title: 'pwsh', project: 'General', projectId: 'general', harness: 'terminal', state: 'idle', closable: true },
];

function setup(over: Partial<Parameters<typeof OpenChatsList>[0]> = {}) {
  const props = {
    variant: 'menu' as const,
    tabs, activeKey: 'main',
    onActivate: vi.fn(), onClose: vi.fn(), onAllChats: vi.fn(), onNewChat: vi.fn(), onOpenTerminal: vi.fn(), onDone: vi.fn(),
    ...over,
  };
  render(<OpenChatsList {...props} />);
  return props;
}

describe('OpenChatsList, menu (the desktop header title)', () => {
  it('rows are menu items named "Project / Title"; the one on screen is current; picking one switches and closes', () => {
    const p = setup();
    expect(screen.getByRole('menuitem', { name: /Plan the week/ }).getAttribute('aria-current')).toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: /work \/ Redesign/ }));
    expect(p.onActivate).toHaveBeenCalledWith('agent:fw/a');
    expect(p.onDone).toHaveBeenCalled();
  });

  it('a closable row has its own Close; the main chat has none; closing keeps the menu', () => {
    const p = setup();
    expect(screen.queryByRole('button', { name: 'Close Plan the week' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close work / Redesign' }));
    expect(p.onClose).toHaveBeenCalledWith('agent:fw/a');
    expect(p.onDone).not.toHaveBeenCalled();
  });

  it('All chats (Ctrl B), New chat and Open a terminal, then the Alt+1..9 hint', () => {
    const p = setup();
    fireEvent.click(screen.getByRole('menuitem', { name: /All chats/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New chat' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open a terminal' }));
    expect(p.onAllChats).toHaveBeenCalledTimes(1);
    expect(p.onNewChat).toHaveBeenCalledTimes(1);
    expect(p.onOpenTerminal).toHaveBeenCalledTimes(1);
    expect(p.onDone).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/Ctrl B/)).toBeTruthy();
    expect(screen.getByText('Alt+1..9 or Alt+[ ] switch between open chats')).toBeTruthy();
    // Item I: the keys the menu's two rows have.
    expect(screen.getByText('Alt N')).toBeTruthy();
    expect(screen.getByText('Ctrl B')).toBeTruthy();
  });

  it('state is a dot plus a word for a screen reader, never colour alone', () => {
    setup();
    expect(screen.getByLabelText('unread')).toBeTruthy();
  });

  it('no Files row on the desktop menu (Files has its own header control there)', () => {
    setup();
    expect(screen.queryByRole('menuitem', { name: 'Files' })).toBeNull();
  });
});

describe('OpenChatsList, sheet (a phone)', () => {
  it('plain buttons, plus Files, and the 44px rows a finger needs', () => {
    const p = setup({ variant: 'sheet', onOpenFiles: vi.fn() });
    expect(screen.queryByRole('menuitem')).toBeNull();
    const terminal = screen.getByRole('button', { name: 'Terminal' });
    expect(terminal.className).toContain('min-h-11');
    fireEvent.click(terminal);
    expect(p.onOpenTerminal).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    expect(p.onOpenFiles).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Alt+1..9 or Alt+[ ] switch between open chats')).toBeNull();
  });
});

// Varied on purpose: a project's tabs are NOT adjacent, the main chat has no
// `project`, and one agent tab's project name has not loaded yet.
describe('OpenChatsList, sheet: grouped by project', () => {
  const mixed: ChatTabView[] = [
    { key: 'main', title: 'Plan the week', projectId: 'general', harness: 'pi', state: 'idle', closable: false },
    { key: 'agent:fw/a', title: 'Redesign', project: 'work', projectId: 'fw', harness: 'claude-code', state: 'unread', closable: true },
    { key: 'terminal:general', title: 'pwsh', project: 'General', projectId: 'general', harness: 'terminal', state: 'idle', closable: true },
    { key: 'agent:fw/b', title: 'Spec', project: 'work', projectId: 'fw', harness: 'pi', state: 'idle', closable: true },
    { key: 'agent:zz/c', title: 'Loading', projectId: 'zz', harness: 'pi', state: 'idle', closable: true },
  ];
  const rowsOf = (name: string) => {
    const group = screen.getByRole('group', { name });
    return Array.from(group.querySelectorAll('li > button:first-child')).map((b) => b.getAttribute('aria-label'));
  };

  it('one group per project, in order of its first open tab, chats in tab order inside', () => {
    setup({ variant: 'sheet', tabs: mixed });
    // Named by aria-labelledby (the visible heading), so read the heading.
    const groups = screen.getAllByRole('group').map((g) => document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent);
    expect(groups).toEqual(['General', 'work', 'zz']);
    expect(rowsOf('General')).toEqual(['Plan the week', 'General / pwsh']);
    expect(rowsOf('work')).toEqual(['work / Redesign, unread', 'work / Spec']);
  });

  it('the main chat is under General; a project with no name yet is under its id, never General', () => {
    setup({ variant: 'sheet', tabs: mixed });
    expect(rowsOf('General')).toContain('Plan the week');
    expect(rowsOf('zz')).toEqual(['Loading']);
  });

  it('each group has a visible heading, and a row under it does not repeat the project', () => {
    setup({ variant: 'sheet', tabs: mixed });
    const work = screen.getByRole('group', { name: 'work' });
    expect(work.textContent?.match(/work/g)).toHaveLength(1);
  });

  it('the desktop menu groups the same way (2026-10-28); tabs arrive in project order, so row N is Alt+N', () => {
    const grouped = [mixed[0], mixed[2], mixed[1], mixed[3], mixed[4]];
    setup({ variant: 'menu', tabs: grouped });
    const groups = screen.getAllByRole('group').map((g) => document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent);
    expect(groups).toEqual(['General', 'work', 'zz']);
    const names = screen.getAllByRole('menuitem').slice(0, 5).map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(grouped.map((t) => (t.project ? `${t.project} / ${t.title}` : t.title) + (t.state === 'idle' ? '' : `, ${t.state}`)));
    expect(screen.getByRole('group', { name: 'work' }).textContent?.match(/work/g)).toHaveLength(1);
  });
});

/** 2026-10-28: running agents whose chat is not open, after the open chats. */
describe('OpenChatsList: Running elsewhere', () => {
  const running = [{ key: 'fw/build', title: 'Build', project: 'work' }];

  for (const variant of ['menu', 'sheet'] as const) {
    it(`${variant}: lists each running chat lit, with its project; a pick opens it and closes the list`, () => {
      const props = setup({ variant, running, onOpenRunning: vi.fn() });
      const group = screen.getByRole('group', { name: 'Running elsewhere' });
      const row = within(group).getByRole(variant === 'menu' ? 'menuitem' : 'button', { name: 'work / Build, running' });
      expect(row.getAttribute('data-live')).toBe('true');
      expect(row.textContent).toContain('work');
      expect(within(group).queryByLabelText(/^Close/)).toBeNull();
      fireEvent.click(row);
      expect(props.onOpenRunning).toHaveBeenCalledWith('fw/build');
      expect(props.onDone).toHaveBeenCalled();
    });
  }

  it('absent when nothing runs elsewhere', () => {
    setup({ running: [], onOpenRunning: vi.fn() });
    expect(screen.queryByRole('group', { name: 'Running elsewhere' })).toBeNull();
  });
});
