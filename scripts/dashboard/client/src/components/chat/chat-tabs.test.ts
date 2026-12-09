import { describe, it, expect } from 'vitest';
import {
  chatTabsReducer, initialTabsState, tabKey, activeTab, viewForTab, projectIdOfTab,
  toSavedTabs, navKeyOfTab, openNavKeys, MAX_SAVED_CHAT_TABS, canSplit, paneKeys,
  MAIN_TAB, MAIN_TAB_KEY, terminalTabKey, terminalProjectOfKey, generalPaneKey, pinnedGeneralChatId, type ChatTab, type ChatTabsState, type SavedChatTabs,
} from './chat-tabs';
import type { ChatProject } from '../../lib/api/chat-projects';
import type { NavChat, NavProject } from './nav/types';

const agent = (workspaceId: string, chatId: string): ChatTab => ({ kind: 'agent', workspaceId, chatId });
const open = (s: ChatTabsState, tab: ChatTab) => chatTabsReducer(s, { type: 'open', tab });

describe('initial state', () => {
  it('is the main tab alone, active', () => {
    const s = initialTabsState();
    expect(s.tabs.map(tabKey)).toEqual([MAIN_TAB_KEY]);
    expect(s.activeKey).toBe(MAIN_TAB_KEY);
  });

  it('restores the terminal as the active tab when the panel was left on it (the terminals of General)', () => {
    const s = initialTabsState({ terminal: true });
    expect(activeTab(s)).toEqual({ kind: 'terminal', id: null, projectId: 'general' });
    expect(s.tabs.map(tabKey)).toEqual([MAIN_TAB_KEY, 'terminal:general']);
    expect(s.activeKey).toBe(terminalTabKey('general', null));
  });
});

describe('open', () => {
  it('appends a new tab and activates it', () => {
    const s = open(initialTabsState(), agent('w', 'a'));
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a']);
    expect(s.activeKey).toBe('agent:w/a');
  });

  it('activates an already-open tab instead of opening a second copy', () => {
    let s = open(initialTabsState(), agent('w', 'a'));
    s = open(s, agent('w', 'b'));
    s = open(s, agent('w', 'a'));
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a', 'agent:w/b']);
    expect(s.activeKey).toBe('agent:w/a');
  });

  it('two chats of ONE workspace are two tabs', () => {
    let s = open(initialTabsState(), agent('w', 'a'));
    s = open(s, agent('w', 'b'));
    expect(s.tabs).toHaveLength(3);
  });

  it('opens ONE tab PER TERMINAL, across projects, like chats', () => {
    let s = open(initialTabsState(), { kind: 'terminal', id: 't1', projectId: 'general' });
    s = open(s, { kind: 'terminal', id: 't2', projectId: 'w' });
    s = open(s, { kind: 'terminal', id: 't3', projectId: 'w' });
    expect(s.tabs.map(tabKey)).toEqual(['main', 'terminal:general/t1', 'terminal:w/t2', 'terminal:w/t3']);
    s = open(s, { kind: 'terminal', id: 't1', projectId: 'general' });
    expect(s.tabs).toHaveLength(4);
    expect(activeTab(s)).toEqual({ kind: 'terminal', id: 't1', projectId: 'general' });
  });

  it('a terminal named for a project that has only the unnamed tab takes that tab over in place', () => {
    let s = initialTabsState({ terminal: true });
    s = open(s, agent('w', 'a'));
    s = open(s, { kind: 'terminal', id: 't1', projectId: 'general' });
    expect(s.tabs.map(tabKey)).toEqual(['main', 'terminal:general/t1', 'agent:w/a']);
    expect(s.activeKey).toBe('terminal:general/t1');
  });

  it("an unnamed terminal tab activates that project's open terminal tab rather than adding one", () => {
    let s = open(initialTabsState(), { kind: 'terminal', id: 't1', projectId: 'w' });
    s = open(s, agent('w', 'a'));
    s = open(s, { kind: 'terminal', id: null, projectId: 'w' });
    expect(s.tabs).toHaveLength(3);
    expect(s.activeKey).toBe('terminal:w/t1');
  });

  it('returns the SAME state when nothing changes (no needless re-render)', () => {
    const s = open(initialTabsState(), agent('w', 'a'));
    expect(open(s, agent('w', 'a'))).toBe(s);
  });
});

// Tabs stay in PROJECT ORDER (2026-10-28), so the grouped Open chats menu, the
// full-screen strip and Alt+N agree: docs/plans/2026-10-28-open-chats-desktop-grouped-running.md
describe('project order', () => {
  it("a chat of a project already open goes after that project's last tab", () => {
    let s = open(initialTabsState(), agent('w', 'a'));
    s = open(s, agent('x', 'b'));
    s = open(s, agent('w', 'c'));
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a', 'agent:w/c', 'agent:x/b']);
    expect(s.activeKey).toBe('agent:w/c');
  });

  it("a General terminal joins the main tab's group", () => {
    let s = open(initialTabsState(), agent('x', 'b'));
    s = open(s, { kind: 'terminal', id: 't1', projectId: 'general' });
    expect(s.tabs.map(tabKey)).toEqual(['main', 'terminal:general/t1', 'agent:x/b']);
  });

  it('adopting a saved set that is not grouped regroups it stably', () => {
    const saved: SavedChatTabs = {
      tabs: [
        { kind: 'agent', workspaceId: 'w', chatId: 'a' },
        { kind: 'agent', workspaceId: 'x', chatId: 'b' },
        { kind: 'agent', workspaceId: 'w', chatId: 'c' },
      ],
      activeKey: 'agent:x/b',
    };
    const s = chatTabsReducer(initialTabsState(), { type: 'adopt', saved });
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a', 'agent:w/c', 'agent:x/b']);
    expect(s.activeKey).toBe('agent:x/b');
  });
});

describe('close', () => {
  it('never closes main', () => {
    const s = initialTabsState();
    expect(chatTabsReducer(s, { type: 'close', key: MAIN_TAB_KEY })).toBe(s);
  });

  it('closing the active tab activates its right neighbour, else its left', () => {
    let s = open(open(open(initialTabsState(), agent('w', 'a')), agent('w', 'b')), agent('w', 'c'));
    s = chatTabsReducer(s, { type: 'activate', key: 'agent:w/b' });
    s = chatTabsReducer(s, { type: 'close', key: 'agent:w/b' });
    expect(s.activeKey).toBe('agent:w/c');
    s = chatTabsReducer(s, { type: 'close', key: 'agent:w/c' });
    expect(s.activeKey).toBe('agent:w/a');
  });

  it('closing a background tab leaves the active one alone', () => {
    let s = open(open(initialTabsState(), agent('w', 'a')), agent('w', 'b'));
    s = chatTabsReducer(s, { type: 'close', key: 'agent:w/a' });
    expect(s.activeKey).toBe('agent:w/b');
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/b']);
  });
});

describe('activateIndex (Alt+1..9)', () => {
  it('activates the tab at that position and ignores one past the end', () => {
    let s = open(open(initialTabsState(), agent('w', 'a')), agent('w', 'b'));
    s = chatTabsReducer(s, { type: 'activateIndex', index: 0 });
    expect(s.activeKey).toBe('main');
    s = chatTabsReducer(s, { type: 'activateIndex', index: 2 });
    expect(s.activeKey).toBe('agent:w/b');
    expect(chatTabsReducer(s, { type: 'activateIndex', index: 8 })).toBe(s);
  });

  it('ignores an unknown key', () => {
    const s = initialTabsState();
    expect(chatTabsReducer(s, { type: 'activate', key: 'agent:x/y' })).toBe(s);
  });
});

describe('views and projects', () => {
  it('an agent tab is that workspace view; main and terminal are the main view', () => {
    expect(viewForTab(agent('w', 'a'))).toEqual({ kind: 'agent', workspaceId: 'w' });
    expect(viewForTab({ kind: 'main' })).toEqual({ kind: 'main' });
    expect(viewForTab({ kind: 'terminal', id: 't1', projectId: 'w' })).toEqual({ kind: 'main' });
  });

  it('names the project of each tab', () => {
    expect(projectIdOfTab(agent('w', 'a'))).toBe('w');
    expect(projectIdOfTab({ kind: 'main' })).toBe('general');
    // A terminal tab carries its project: the surface shows that project's terminals.
    expect(projectIdOfTab({ kind: 'terminal', id: 't1', projectId: 'w2' })).toBe('w2');
    expect(projectIdOfTab({ kind: 'terminal', id: null, projectId: 'w3' })).toBe('w3');
  });
});

// --- Persistence: the ONE shared set of open tabs (settings key chat_tabs) ---

const saved = (keys: [string, string][], activeKey = 'main'): SavedChatTabs => ({
  tabs: keys.map(([workspaceId, chatId]) => ({ kind: 'agent' as const, workspaceId, chatId })),
  activeKey,
});
const adopt = (s: ChatTabsState, sv: SavedChatTabs) => chatTabsReducer(s, { type: 'adopt', saved: sv });

describe('toSavedTabs', () => {
  it('saves agent tabs only, without display hints; main is implicit and the terminal is never saved', () => {
    let s = initialTabsState({ terminal: true });
    s = open(s, { kind: 'agent', workspaceId: 'w', chatId: 'a', hint: { title: 'T', harness: 'pi' } });
    s = open(s, agent('v', 'b'));
    expect(toSavedTabs(s)).toEqual(saved([['w', 'a'], ['v', 'b']], 'agent:v/b'));
  });

  it('an active terminal saves the chat focused before it (the terminal is not part of the shared set)', () => {
    const fromAgent = open(open(initialTabsState(), agent('w', 'a')), { kind: 'terminal', id: null, projectId: 'general' });
    expect(toSavedTabs(fromAgent).activeKey).toBe('agent:w/a');
    const fromMain = open(initialTabsState(), { kind: 'terminal', id: null, projectId: 'general' });
    expect(toSavedTabs(fromMain).activeKey).toBe('main');
  });

  it(`keeps at most MAX_SAVED_CHAT_TABS (${MAX_SAVED_CHAT_TABS}, the server's cap) -- the most recently opened`, () => {
    expect(MAX_SAVED_CHAT_TABS).toBe(30);
    let s = initialTabsState();
    for (let i = 0; i < 32; i += 1) s = open(s, agent('w', `c${i}`));
    s = chatTabsReducer(s, { type: 'activate', key: 'agent:w/c0' });
    const out = toSavedTabs(s);
    expect(out.tabs).toHaveLength(30);
    expect(out.tabs[0]).toMatchObject({ chatId: 'c2' });
    // The active tab fell outside the saved window, so main is what is saved.
    expect(out.activeKey).toBe('main');
  });
});

describe('adopt (the saved set, once, when settings load)', () => {
  it('a fresh window takes the saved tabs and the saved active tab', () => {
    const s = adopt(initialTabsState(), saved([['w', 'a'], ['v', 'b']], 'agent:w/a'));
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a', 'agent:v/b']);
    expect(s.activeKey).toBe('agent:w/a');
    expect(toSavedTabs(s)).toEqual(saved([['w', 'a'], ['v', 'b']], 'agent:w/a'));
  });

  it('keeps a tab opened before the settings arrived, after the saved ones, and keeps it active', () => {
    const before = open(initialTabsState(), agent('x', 'early'));
    const s = adopt(before, saved([['w', 'a']], 'agent:w/a'));
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a', 'agent:x/early']);
    expect(s.activeKey).toBe('agent:x/early');
  });

  it('keeps the locally restored terminal tab (with General, project order) and leaves it active', () => {
    const s = adopt(initialTabsState({ terminal: true }), saved([['w', 'a']], 'agent:w/a'));
    expect(s.tabs.map(tabKey)).toEqual(['main', 'terminal:general', 'agent:w/a']);
    expect(s.activeKey).toBe('terminal:general');
    // ...and writes the saved set back as it found it, active tab included.
    expect(toSavedTabs(s)).toEqual(saved([['w', 'a']], 'agent:w/a'));
  });

  it('does not duplicate a tab that is both saved and already open', () => {
    const before = open(initialTabsState(), agent('w', 'a'));
    const s = adopt(before, saved([['w', 'a'], ['v', 'b']], 'agent:v/b'));
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a', 'agent:v/b']);
  });

  it('an empty saved set changes nothing', () => {
    const before = initialTabsState();
    expect(adopt(before, saved([]))).toBe(before);
  });
});

describe('prune (tabs whose chat no longer exists)', () => {
  const project = (id: string, chatIds: string[], error?: string): ChatProject => ({
    id, name: id, directory: `/${id}`, kind: 'workspace', terminals: [], error,
    chats: chatIds.map((cid) => ({
      id: cid, title: cid, backend: 'pi', updatedAt: '2026-10-01T00:00:00Z', pinned: false, archived: false,
      preview: null, parentChatId: null, model: null, agent: null, messageCount: null, costUsd: null,
    })),
  });
  const prune = (s: ChatTabsState, projects: ChatProject[]) => chatTabsReducer(s, { type: 'prune', projects });

  it('drops a restored tab whose chat is gone, and one whose whole workspace is gone', () => {
    const s0 = adopt(initialTabsState(), saved([['w', 'a'], ['w', 'gone'], ['dead', 'x']], 'agent:w/gone'));
    const s = prune(s0, [project('w', ['a'])]);
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a']);
    // The active tab went; its left neighbour took over, exactly as a close does.
    expect(s.activeKey).toBe('agent:w/a');
  });

  it('keeps a just-created tab (it carries a hint) that the list has not caught up with', () => {
    const s0 = open(initialTabsState(), { kind: 'agent', workspaceId: 'w', chatId: 'new', hint: { harness: 'pi' } });
    expect(prune(s0, [project('w', [])])).toBe(s0);
  });

  it('keeps every tab of a workspace the server could not read (listed with an error and no chats)', () => {
    const s0 = adopt(initialTabsState(), saved([['w', 'a']]));
    expect(prune(s0, [project('w', [], 'directory missing')])).toBe(s0);
  });

  describe('a restored terminal pane (AC6)', () => {
    const idle = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } as const;
    const withTerminals = (p: ChatProject, ids: string[]): ChatProject =>
      ({ ...p, terminals: ids.map((id) => ({ id, name: id, alive: false, color: null, activity: idle })) });
    const savedPane: SavedChatTabs = {
      tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }, { kind: 'terminal', projectId: 'w', id: 't1' }],
      activeKey: 'agent:w/a',
      split: { open: true, otherKey: 'terminal:w/t1', side: 'left' },
    };

    it('drops a restored terminal its project no longer lists; the chat is left alone', () => {
      const s = prune(adopt(initialTabsState(), savedPane), [project('w', ['a'])]);
      expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a']);
      expect(s.activeKey).toBe('agent:w/a');
      expect(paneKeys(s)).toBeNull();
    });

    it('keeps a restored terminal that is listed (stopped or running)', () => {
      const s0 = adopt(initialTabsState(), savedPane);
      expect(prune(s0, [withTerminals(project('w', ['a']), ['t1'])])).toBe(s0);
    });

    it('never drops a terminal opened in this window (the list may not have caught up)', () => {
      const s0 = open(initialTabsState(), { kind: 'terminal', id: 'fresh', projectId: 'w' });
      expect(prune(s0, [project('w', [])])).toBe(s0);
    });
  });

  it('returns the SAME state when every tab still exists', () => {
    const s0 = adopt(initialTabsState(), saved([['w', 'a']]));
    expect(prune(s0, [project('w', ['a'])])).toBe(s0);
  });
});

describe('navKeyOfTab (the navigator row a tab shows)', () => {
  it('maps main to the open General chat, an agent tab to its chat, a terminal to its row', () => {
    expect(navKeyOfTab({ kind: 'main' }, 'g1')).toBe('general/g1');
    expect(navKeyOfTab({ kind: 'main' }, null)).toBeUndefined();
    expect(navKeyOfTab(agent('w', 'a'), null)).toBe('w/a');
    // The key is unchanged from before: `<project>/terminal:<id>`.
    expect(navKeyOfTab({ kind: 'terminal', id: 't1', projectId: 'w' }, null)).toBe('w/terminal:t1');
    expect(navKeyOfTab({ kind: 'terminal', id: 't1', projectId: 'general' }, null)).toBe('general/terminal:t1');
    expect(navKeyOfTab({ kind: 'terminal', id: null, projectId: 'w' }, null)).toBeUndefined();
  });
});

describe('openNavKeys (the ONE definition of an open row)', () => {
  const chatRow = (projectId: string, id: string): NavChat =>
    ({ key: `${projectId}/${id}`, projectId, chatId: id, title: id, harness: 'pi', state: 'idle' });
  const term = (projectId: string, id: string, alive = true): NavChat =>
    ({ key: `${projectId}/terminal:${id}`, projectId, chatId: id, title: id, harness: 'terminal', state: 'idle', terminal: { alive, color: null, activity: { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } } });
  const projects: NavProject[] = [
    { id: 'general', name: 'General', kind: 'general', chats: [chatRow('general', 'g1'), term('general', 't-gen')] },
    { id: 'fw', name: 'fw', kind: 'workspace', chats: [chatRow('fw', 'a1'), term('fw', 't-fw'), term('fw', 't-old', false)] },
  ];

  it('is every tab row in tab order, then every LIVE terminal in project order', () => {
    expect(openNavKeys([{ kind: 'main' }, agent('fw', 'a1'), { kind: 'terminal', id: null, projectId: 'general' }], 'g1', projects))
      .toEqual(['general/g1', 'fw/a1', 'general/terminal:t-gen', 'fw/terminal:t-fw']);
  });

  it('a stopped terminal is not open: it has no shell until it is started', () => {
    expect(openNavKeys([{ kind: 'main' }], null, projects)).not.toContain('fw/terminal:t-old');
  });

  it('the terminal the terminal tab shows is listed once, at the place of that tab', () => {
    expect(openNavKeys([{ kind: 'main' }, { kind: 'terminal', id: 't-fw', projectId: 'fw' }], 'g1', projects))
      .toEqual(['general/g1', 'fw/terminal:t-fw', 'general/terminal:t-gen']);
  });
});

describe('terminalFocused (the tab strip follows the terminal picked on the surface)', () => {
  const t = (projectId: string, id: string | null): ChatTab => ({ kind: 'terminal', id, projectId });
  const state = (tabs: ChatTab[], active: ChatTab): ChatTabsState => ({ ...initialTabsState(), tabs, activeKey: tabKey(active) });

  it('a terminal picked on the ACTIVE surface opens its own tab next to the active one, and activates it', () => {
    const s = state([{ kind: 'main' }, t('w', 'a'), agent('w', 'x')], t('w', 'a'));
    const next = chatTabsReducer(s, { type: 'terminalFocused', projectId: 'w', id: 'b' });
    expect(next.tabs.map(tabKey)).toEqual(['main', 'terminal:w/a', 'terminal:w/b', 'agent:w/x']);
    expect(next.activeKey).toBe('terminal:w/b');
  });

  it('a terminal that already has a tab: that tab is activated, nothing added', () => {
    const s = state([{ kind: 'main' }, t('w', 'a'), t('w', 'b')], t('w', 'a'));
    const next = chatTabsReducer(s, { type: 'terminalFocused', projectId: 'w', id: 'b' });
    expect(next.tabs).toBe(s.tabs);
    expect(next.activeKey).toBe('terminal:w/b');
  });

  it('the unnamed tab becomes the terminal on screen, in place', () => {
    const s = state([{ kind: 'main' }, t('w', null), agent('w', 'x')], t('w', null));
    const next = chatTabsReducer(s, { type: 'terminalFocused', projectId: 'w', id: 'a' });
    expect(next.tabs.map(tabKey)).toEqual(['main', 'terminal:w/a', 'agent:w/x']);
    expect(next.activeKey).toBe('terminal:w/a');
  });

  it('the unnamed tab is dropped when the terminal on screen already has a tab', () => {
    const s = state([{ kind: 'main' }, t('w', 'a'), t('w', null)], t('w', null));
    const next = chatTabsReducer(s, { type: 'terminalFocused', projectId: 'w', id: 'a' });
    expect(next.tabs.map(tabKey)).toEqual(['main', 'terminal:w/a']);
    expect(next.activeKey).toBe('terminal:w/a');
  });

  it('a HIDDEN surface (not the active tab, or another project) changes nothing; nor does the same id or none', () => {
    const onChat = state([{ kind: 'main' }, t('w', 'a')], { kind: 'main' });
    expect(chatTabsReducer(onChat, { type: 'terminalFocused', projectId: 'w', id: 'b' })).toBe(onChat);
    const onOther = state([{ kind: 'main' }, t('w', 'a'), t('v', 'c')], t('v', 'c'));
    expect(chatTabsReducer(onOther, { type: 'terminalFocused', projectId: 'w', id: 'b' })).toBe(onOther);
    const same = state([{ kind: 'main' }, t('w', 'a')], t('w', 'a'));
    expect(chatTabsReducer(same, { type: 'terminalFocused', projectId: 'w', id: 'a' })).toBe(same);
    expect(chatTabsReducer(same, { type: 'terminalFocused', projectId: 'w', id: null })).toBe(same);
  });
});

describe('split view (docs/plans/2026-10-30-chat-split-view.md)', () => {
  const A = agent('w', 'a');
  const B = agent('v', 'b');
  const C = agent('x', 'c');
  const term: ChatTab = { kind: 'terminal', id: 't1', projectId: 'w' };
  const act = (s: ChatTabsState, key: string) => chatTabsReducer(s, { type: 'activate', key });
  const toggle = (s: ChatTabsState) => chatTabsReducer(s, { type: 'toggleSplit' });
  const toSide = (s: ChatTabsState, tab: ChatTab) => chatTabsReducer(s, { type: 'openToSide', tab });
  /** main, B, A open; A focused, B focused before it. */
  const three = () => act(open(open(initialTabsState(), B), A), 'agent:w/a');

  it('starts unsplit with nothing remembered', () => {
    expect(initialTabsState().split).toEqual({ open: false, otherKey: null, side: 'left' });
    expect(paneKeys(initialTabsState())).toBeNull();
  });

  it('AC1: Split shows the previously focused chat beside the focused one; again goes back to one, all tabs kept', () => {
    let s = act(three(), 'agent:v/b');
    s = act(s, 'agent:w/a');
    s = toggle(s);
    expect(s.activeKey).toBe('agent:w/a');
    expect(s.split).toEqual({ open: true, otherKey: 'agent:v/b', side: 'left' });
    s = toggle(s);
    expect(s.split.open).toBe(false);
    expect(paneKeys(s)).toBeNull();
    expect(s.activeKey).toBe('agent:w/a');
    expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:v/b', 'agent:w/a']);
  });

  it('AC2: splitting again brings back the chat that was last in the other pane', () => {
    let s = toSide(three(), C);
    expect(s.split.otherKey).toBe('agent:x/c');
    s = toggle(s);
    s = act(s, 'agent:v/b');
    s = act(s, 'agent:w/a');
    s = toggle(s);
    expect(s.split).toMatchObject({ open: true, otherKey: 'agent:x/c' });
  });

  it('AC2: remembered chat closed -> the previously focused tab', () => {
    let s = toSide(three(), C);
    s = toggle(s);
    s = chatTabsReducer(s, { type: 'close', key: 'agent:x/c' });
    s = act(s, 'agent:v/b');
    s = act(s, 'agent:w/a');
    s = toggle(s);
    expect(s.split.otherKey).toBe('agent:v/b');
  });

  it('AC2: nothing remembered and no previous tab -> General', () => {
    const s = toggle({ ...open(initialTabsState(), A), previousKey: null });
    expect(s.split).toMatchObject({ open: true, otherKey: 'main' });
  });

  it('AC2: General focused, nothing remembered, no previous -> the first other open chat', () => {
    const s = toggle({ ...act(open(open(initialTabsState(), A), B), 'main'), previousKey: null });
    expect(s.split).toMatchObject({ open: true, otherKey: 'agent:w/a' });
  });

  it('AC2: only one chat open -> Split does nothing (canSplit false)', () => {
    const s = initialTabsState();
    expect(canSplit(s)).toBe(false);
    expect(toggle(s)).toBe(s);
    expect(canSplit(open(s, A))).toBe(true);
  });

  it('AC3: activating the chat in the other pane moves focus there; panes keep their places', () => {
    let s = toggle(three()); // A focused left, B right
    s = act(s, 'agent:v/b');
    expect(s.activeKey).toBe('agent:v/b');
    expect(s.split).toEqual({ open: true, otherKey: 'agent:w/a', side: 'right' });
    expect(paneKeys(s)).toEqual({ left: 'agent:w/a', right: 'agent:v/b' });
  });

  it('AC3: activating a third chat replaces the focused pane only', () => {
    let s = open(toggle(three()), C);
    expect(s.activeKey).toBe('agent:x/c');
    expect(s.split).toMatchObject({ open: true, otherKey: 'agent:v/b' });
    expect(paneKeys(s)).toEqual({ left: 'agent:x/c', right: 'agent:v/b' });
    s = act(s, 'main');
    expect(paneKeys(s)).toEqual({ left: 'main', right: 'agent:v/b' });
  });

  it('AC3/A2: General in the other pane -- activating main focuses that pane', () => {
    let s = act(toggle(open(initialTabsState(), A)), 'main');
    expect(s.activeKey).toBe('main');
    expect(s.split).toMatchObject({ open: true, otherKey: 'agent:w/a', side: 'right' });
    s = open(s, { kind: 'main' });
    expect(s.activeKey).toBe('main');
  });

  it('AC4: openToSide puts a chat in the other pane without moving focus, adding its tab', () => {
    const s = toSide(three(), C);
    expect(s.activeKey).toBe('agent:w/a');
    expect(s.split).toEqual({ open: true, otherKey: 'agent:x/c', side: 'left' });
    expect(s.tabs.map(tabKey)).toContain('agent:x/c');
  });

  it('AC4: openToSide on the focused chat changes nothing', () => {
    const s = three();
    expect(toSide(s, A)).toBe(s);
  });

  it("AC7: closing either pane's tab returns to one pane showing the other chat", () => {
    const s = toggle(three()); // A focused, B other
    const closedOther = chatTabsReducer(s, { type: 'close', key: 'agent:v/b' });
    expect(closedOther.activeKey).toBe('agent:w/a');
    expect(closedOther.split).toMatchObject({ open: false, otherKey: null });
    const closedFocused = chatTabsReducer(s, { type: 'close', key: 'agent:w/a' });
    expect(closedFocused.activeKey).toBe('agent:v/b');
    // The remaining chat was on the right: `side` follows it, so its pane (and
    // the read-aloud channel ChatPanel derives from the side) does not change.
    expect(closedFocused.split).toEqual({ open: false, otherKey: null, side: 'right' });
  });

  // A TERMINAL IN A PANE (docs/plans/2026-11-09-split-terminal-pane.md): a terminal is a
  // pane like a chat, at most ONE terminal across the two panes (B1).
  describe('a terminal pane', () => {
    const T2: ChatTab = { kind: 'terminal', id: 't2', projectId: 'w' }; // same project as `term`
    const TB: ChatTab = { kind: 'terminal', id: 't3', projectId: 'v' }; // another project

    // Found by test/manual/two-terminal-panes-walk.mjs (2026-11-09): on reload the
    // window restores its last terminal locally and its surface NAMES it before the
    // settings arrive. That terminal is one the saved split already holds (here in the
    // OTHER pane); kept as "the window's own choice" it landed in both places, settle
    // closed the split, and toSavedTabs then saved no terminal at all.
    it('adopt: a local active terminal the saved split already holds does not override the saved focus', () => {
      const local: ChatTabsState = { ...initialTabsState(), tabs: [MAIN_TAB, TB], activeKey: tabKey(TB) };
      const s = chatTabsReducer(local, {
        type: 'adopt',
        saved: {
          tabs: [{ kind: 'terminal', projectId: 'v', id: 't3' }, { kind: 'terminal', projectId: 'w', id: 't1' }],
          activeKey: 'terminal:w/t1',
          split: { open: true, otherKey: 'terminal:v/t3', side: 'right' },
        },
      });
      expect(s.activeKey).toBe('terminal:w/t1');
      expect(paneKeys(s)).toEqual({ left: 'terminal:v/t3', right: 'terminal:w/t1' });
      expect(toSavedTabs(s).split).toMatchObject({ open: true, otherKey: 'terminal:v/t3' });
    });

    it('AC1: openToSide puts a terminal in the other pane; the chat keeps focus', () => {
      const s = toSide(three(), term);
      expect(s.activeKey).toBe('agent:w/a');
      expect(s.tabs.map(tabKey)).toContain('terminal:w/t1');
      expect(paneKeys(s)).toEqual({ left: 'agent:w/a', right: 'terminal:w/t1' });
    });

    it('AC1: from a terminal, openToSide puts a chat in the other pane; the terminal keeps focus', () => {
      const s = toSide(open(three(), term), C);
      expect(s.activeKey).toBe('terminal:w/t1');
      expect(paneKeys(s)).toEqual({ left: 'terminal:w/t1', right: 'agent:x/c' });
    });

    it('AC2: Split with a terminal in front puts the chat focused before it beside it', () => {
      const onTerm = open(three(), term); // A was focused before the terminal
      expect(canSplit(onTerm)).toBe(true);
      expect(paneKeys(toggle(onTerm))).toEqual({ left: 'terminal:w/t1', right: 'agent:w/a' });
    });

    it('a terminal opened while split takes the focused pane; the other pane stays', () => {
      const s = open(toggle(three()), term); // A focused left, B right
      expect(paneKeys(s)).toEqual({ left: 'terminal:w/t1', right: 'agent:v/b' });
      expect(toggle(s).split.open).toBe(false);
    });

    it('AC3: activating the terminal in the other pane moves focus there; panes keep their places', () => {
      const s = act(toSide(three(), term), 'terminal:w/t1');
      expect(s.activeKey).toBe('terminal:w/t1');
      expect(paneKeys(s)).toEqual({ left: 'agent:w/a', right: 'terminal:w/t1' });
      expect(act(s, 'agent:w/a').activeKey).toBe('agent:w/a');
    });

    it('a second terminal of the SAME project opened to the side replaces the terminal pane', () => {
      expect(paneKeys(toSide(toSide(three(), term), T2))).toEqual({ left: 'agent:w/a', right: 'terminal:w/t2' });
      // From a focused terminal: the new one takes the focused pane, the chat stays.
      expect(paneKeys(toSide(toSide(open(three(), term), C), T2))).toEqual({ left: 'terminal:w/t2', right: 'agent:x/c' });
    });

    it('focusing a second terminal of the same project while one is in the other pane puts the chat that left focus there', () => {
      const s = open(toSide(three(), term), T2); // A focused, t1 beside; then t2 opened
      expect(s.activeKey).toBe('terminal:w/t2');
      expect(paneKeys(s)).toEqual({ left: 'terminal:w/t2', right: 'agent:w/a' });
    });

    it('two-terminal AC1: a terminal of another project opened to the side of a focused terminal splits, focus stays', () => {
      const s = toSide(open(three(), term), TB);
      expect(s.activeKey).toBe('terminal:w/t1');
      expect(s.split.open).toBe(true);
      expect(paneKeys(s)).toEqual({ left: 'terminal:w/t1', right: 'terminal:v/t3' });
    });

    it('two-terminal AC1: the same with the terminal in the other pane first (either side)', () => {
      const s = toSide(toSide(three(), term), TB); // A focused, term beside; TB replaces the beside pane
      expect(paneKeys(s)).toEqual({ left: 'agent:w/a', right: 'terminal:v/t3' });
      const both = open(s, term); // focus the first terminal: TB stays beside
      expect(both.activeKey).toBe('terminal:w/t1');
      expect(paneKeys(both)).toEqual({ left: 'terminal:w/t1', right: 'terminal:v/t3' });
    });

    it('two-terminal AC1: Split from a focused terminal offers a terminal of another project, not of the same one', () => {
      const withSame = open(open(three(), term), T2); // t2 focused, t1 focused before it (same project)
      const noOther = toggle(withSame);
      expect(paneKeys(noOther)).toEqual({ left: 'terminal:w/t2', right: 'main' }); // not t1: same project
      const withOther = open(open(three(), term), TB); // TB focused, term before it
      expect(paneKeys(toggle(withOther))).toEqual({ left: 'terminal:v/t3', right: 'terminal:w/t1' });
    });

    it('two-terminal AC5: a two-project terminal split is saved with both tabs and restored', () => {
      const s = toSide(open(three(), term), TB);
      const saved = toSavedTabs(s);
      expect(saved.tabs.filter((t) => t.kind === 'terminal')).toEqual(expect.arrayContaining([
        { kind: 'terminal', projectId: 'w', id: 't1' }, { kind: 'terminal', projectId: 'v', id: 't3' },
      ]));
      expect(saved.activeKey).toBe('terminal:w/t1');
      expect(saved.split).toEqual({ open: true, otherKey: 'terminal:v/t3', side: 'left' });
      const back = chatTabsReducer(initialTabsState(), { type: 'adopt', saved });
      expect(paneKeys(back)).toEqual({ left: 'terminal:w/t1', right: 'terminal:v/t3' });
    });

    it('two-terminal AC5: both saved terminals beat the unnamed terminal a window restores locally', () => {
      const saved: SavedChatTabs = {
        tabs: [{ kind: 'terminal', projectId: 'w', id: 't1' }, { kind: 'terminal', projectId: 'v', id: 't3' }],
        activeKey: 'terminal:w/t1',
        split: { open: true, otherKey: 'terminal:v/t3', side: 'left' },
      };
      const back = chatTabsReducer(initialTabsState({ terminal: true }), { type: 'adopt', saved });
      expect(back.tabs.map(tabKey)).not.toContain('terminal:general');
      expect(paneKeys(back)).toEqual({ left: 'terminal:w/t1', right: 'terminal:v/t3' });
    });

    it('two-terminal AC7: settle keeps a two-project split and still corrects a same-project one', () => {
      const keep = open(toSide(open(three(), term), TB), TB); // TB focused, term beside it
      expect(keep.activeKey).toBe('terminal:v/t3');
      expect(paneKeys(keep)).toEqual({ left: 'terminal:w/t1', right: 'terminal:v/t3' });
      const fixed = open(toSide(three(), term), T2); // same project: corrected as before
      expect(paneKeys(fixed)).toEqual({ left: 'terminal:w/t2', right: 'agent:w/a' });
    });

    it('terminalProjectOfKey names the project of a terminal key, null for any other key', () => {
      expect(terminalProjectOfKey('terminal:w/t1')).toBe('w');
      expect(terminalProjectOfKey('terminal:w')).toBe('w');
      expect(terminalProjectOfKey('agent:w/a')).toBeNull();
      expect(terminalProjectOfKey('main')).toBeNull();
      expect(terminalProjectOfKey('general:abc')).toBeNull();
    });

    it("AC7-old: closing the terminal pane's tab returns to the chat alone", () => {
      const s = chatTabsReducer(toSide(three(), term), { type: 'close', key: 'terminal:w/t1' });
      expect(s.activeKey).toBe('agent:w/a');
      expect(paneKeys(s)).toBeNull();
    });
  });

  it('the focused chat and the other chat are never the same key', () => {
    let s = toggle(three());
    s = act(s, 'agent:v/b');
    s = act(s, 'agent:w/a');
    expect(s.activeKey).not.toBe(s.split.otherKey);
  });

  describe('saving (AC6)', () => {
    it('writes the split beside the tabs', () => {
      const s = act(toggle(three()), 'agent:v/b');
      expect(toSavedTabs(s)).toEqual({
        tabs: [{ kind: 'agent', workspaceId: 'v', chatId: 'b' }, { kind: 'agent', workspaceId: 'w', chatId: 'a' }],
        activeKey: 'agent:v/b',
        split: { open: true, otherKey: 'agent:w/a', side: 'right' },
      });
    });

    it('keeps a remembered pair while unsplit', () => {
      const s = toggle(toggle(three()));
      expect(toSavedTabs(s).split).toEqual({ open: false, otherKey: 'agent:v/b', side: 'left' });
    });

    it('omits split when nothing is remembered', () => {
      expect(toSavedTabs(three()).split).toBeUndefined();
    });

    it('AC5: a named terminal in the split is saved, in the other pane or focused', () => {
      const beside = toSide(open(initialTabsState(), A), term);
      expect(toSavedTabs(beside)).toEqual({
        tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }, { kind: 'terminal', projectId: 'w', id: 't1' }],
        activeKey: 'agent:w/a',
        split: { open: true, otherKey: 'terminal:w/t1', side: 'left' },
      });
      const focused = act(beside, 'terminal:w/t1');
      expect(toSavedTabs(focused)).toMatchObject({ activeKey: 'terminal:w/t1', split: { otherKey: 'agent:w/a' } });
    });

    it('a terminal outside the split is still never saved; an unnamed one never is', () => {
      const s = open(toggle(open(initialTabsState(), A)), term); // terminal focused beside main
      const alone = { ...s, split: { ...s.split, otherKey: null, open: false } };
      expect(toSavedTabs(alone).tabs).toEqual([{ kind: 'agent', workspaceId: 'w', chatId: 'a' }]);
      const unnamed = toSide(open(initialTabsState(), A), { kind: 'terminal', id: null, projectId: 'w' });
      expect(toSavedTabs(unnamed)).toEqual({ tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }], activeKey: 'agent:w/a' });
    });

    it('AC5: a saved terminal in front wins over the unnamed terminal a window restores locally, which goes', () => {
      // A window left on a terminal starts on the UNNAMED General terminal (initialTabsState);
      // the saved set names the terminal that was actually in front (walk, 2026-11-09).
      const s = chatTabsReducer(initialTabsState({ terminal: true }), {
        type: 'adopt',
        saved: {
          tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }, { kind: 'terminal', projectId: 'w', id: 't1' }],
          activeKey: 'terminal:w/t1',
          split: { open: true, otherKey: 'agent:w/a', side: 'right' },
        },
      });
      expect(s.activeKey).toBe('terminal:w/t1');
      expect(s.tabs.map(tabKey)).toEqual(['main', 'agent:w/a', 'terminal:w/t1']);
      expect(paneKeys(s)).toEqual({ left: 'agent:w/a', right: 'terminal:w/t1' });
    });

    it('AC5: a saved terminal in the OTHER pane also beats the local unnamed terminal (review: a second device erased the split)', () => {
      const s = chatTabsReducer(initialTabsState({ terminal: true }), {
        type: 'adopt',
        saved: {
          tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }, { kind: 'terminal', projectId: 'w', id: 't1' }],
          activeKey: 'agent:w/a',
          split: { open: true, otherKey: 'terminal:w/t1', side: 'left' },
        },
      });
      expect(s.tabs.map(tabKey)).not.toContain('terminal:general');
      expect(paneKeys(s)).toEqual({ left: 'agent:w/a', right: 'terminal:w/t1' });
    });

    it('never writes a terminal the saved split does not name (review: 30-tab cap cut the other chat -> 400 on every write)', () => {
      let s = initialTabsState();
      for (let i = 0; i <= MAX_SAVED_CHAT_TABS; i += 1) s = open(s, agent('w', `c${i}`));
      s = toSide(open(s, term), agent('w', 'c0')); // terminal focused, the OLDEST chat beside it
      const out = toSavedTabs(s);
      const terminals = out.tabs.filter((t) => t.kind === 'terminal');
      for (const t of terminals) {
        const key = `terminal:${t.projectId}/${t.id}`;
        expect(out.split && (out.split.otherKey === key || out.activeKey === key)).toBeTruthy();
      }
      expect(out.activeKey === 'main' || out.tabs.some((t) => (t.kind === 'agent' ? `agent:${t.workspaceId}/${t.chatId}` : `terminal:${t.projectId}/${t.id}`) === out.activeKey)).toBe(true);
    });

    it('Ctrl+click on a named terminal takes over its project\'s unnamed tab in place, as open does (review)', () => {
      const s = toSide(open(initialTabsState({ terminal: true }), A), { kind: 'terminal', id: 't9', projectId: 'general' });
      expect(s.tabs.map(tabKey)).toEqual(['main', 'terminal:general/t9', 'agent:w/a']);
      expect(paneKeys(s)).toEqual({ left: 'agent:w/a', right: 'terminal:general/t9' });
    });

    it('AC5: adopts a saved terminal pane', () => {
      const s = adoptSplit({
        tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }, { kind: 'terminal', projectId: 'w', id: 't1' }],
        activeKey: 'agent:w/a',
        split: { open: true, otherKey: 'terminal:w/t1', side: 'left' },
      });
      expect(paneKeys(s)).toEqual({ left: 'agent:w/a', right: 'terminal:w/t1' });
    });

    it('a window that starts on a terminal writes an adopted split back unchanged', () => {
      const sv: SavedChatTabs = {
        tabs: [{ kind: 'agent', workspaceId: 'v', chatId: 'b' }, { kind: 'agent', workspaceId: 'w', chatId: 'a' }],
        activeKey: 'agent:v/b',
        split: { open: true, otherKey: 'main', side: 'right' },
      };
      const s = chatTabsReducer(initialTabsState({ terminal: true }), { type: 'adopt', saved: sv });
      expect(s.activeKey).toBe('terminal:general');
      expect(toSavedTabs(s)).toEqual(sv);
    });

    it('adopts a saved split', () => {
      const s = adoptSplit({
        tabs: [{ kind: 'agent', workspaceId: 'v', chatId: 'b' }, { kind: 'agent', workspaceId: 'w', chatId: 'a' }],
        activeKey: 'agent:v/b',
        split: { open: true, otherKey: 'main', side: 'right' },
      });
      expect(s.activeKey).toBe('agent:v/b');
      expect(s.split).toEqual({ open: true, otherKey: 'main', side: 'right' });
      expect(paneKeys(s)).toEqual({ left: 'main', right: 'agent:v/b' });
    });

    it('drops an adopted split that collides with a window-local active tab', () => {
      const local = open(initialTabsState(), A);
      const s = chatTabsReducer(local, {
        type: 'adopt',
        saved: { tabs: [{ kind: 'agent', workspaceId: 'w', chatId: 'a' }], activeKey: 'main', split: { open: true, otherKey: 'agent:w/a', side: 'left' } },
      });
      expect(s.activeKey).toBe('agent:w/a');
      expect(s.split).toMatchObject({ open: false, otherKey: null });
    });

    it('a pruned other chat unsplits', () => {
      const s = adoptSplit({
        tabs: [{ kind: 'agent', workspaceId: 'v', chatId: 'b' }, { kind: 'agent', workspaceId: 'w', chatId: 'a' }],
        activeKey: 'agent:w/a',
        split: { open: true, otherKey: 'agent:v/b', side: 'left' },
      });
      const projects = [{ id: 'w', name: 'W', chats: [{ id: 'a' }] }] as unknown as ChatProject[];
      const pruned = chatTabsReducer(s, { type: 'prune', projects });
      expect(pruned.tabs.map(tabKey)).toEqual(['main', 'agent:w/a']);
      expect(pruned.split).toMatchObject({ open: false, otherKey: null });
    });
  });
});

function adoptSplit(saved: SavedChatTabs): ChatTabsState {
  return chatTabsReducer(initialTabsState(), { type: 'adopt', saved });
}

describe('General chats in a split (owner 2026-10-30: any chat in either pane)', () => {
  const A = agent('w', 'a');
  const act = (s: ChatTabsState, key: string) => chatTabsReducer(s, { type: 'activate', key });
  const pick = (s: ChatTabsState, chatId: string, mainChatId: string | null) =>
    chatTabsReducer(s, { type: 'pickGeneral', chatId, mainChatId });
  const side = (s: ChatTabsState, chatId: string, mainChatId: string | null) =>
    chatTabsReducer(s, { type: 'generalToSide', chatId, mainChatId });
  /** General (showing g1) left, A right and focused. */
  const generalLeftAgentFocused = () => act(chatTabsReducer(initialTabsState(), { type: 'openToSide', tab: A }), 'agent:w/a');

  it('pinned General keys round-trip', () => {
    expect(generalPaneKey('g2')).toBe('general:g2');
    expect(pinnedGeneralChatId('general:g2')).toBe('g2');
    expect(pinnedGeneralChatId('main')).toBeNull();
    expect(pinnedGeneralChatId('agent:w/a')).toBeNull();
  });

  it('a General pick with an agent focused and General in the other pane loads it in the FOCUSED pane', () => {
    const s0 = generalLeftAgentFocused();
    expect(paneKeys(s0)).toEqual({ left: 'main', right: 'agent:w/a' });
    const s = pick(s0, 'g2', 'g1');
    expect(s.activeKey).toBe('main');
    // The focused (right) pane now shows General g2; g1 stays where it was, pinned.
    expect(paneKeys(s)).toEqual({ left: 'general:g1', right: 'main' });
    expect(s.split.side).toBe('right');
  });

  it('a pick of the General chat already shown in the other pane moves focus there', () => {
    const s = pick(generalLeftAgentFocused(), 'g1', 'g1');
    expect(s.activeKey).toBe('main');
    expect(paneKeys(s)).toEqual({ left: 'main', right: 'agent:w/a' });
  });

  it('General focused: a pick of another General chat re-points the focused pane only', () => {
    let s = side(act(open(initialTabsState(), A), 'main'), 'g3', 'g1'); // main(g1) left, g3 right
    expect(paneKeys(s)).toEqual({ left: 'main', right: 'general:g3' });
    s = pick(s, 'g2', 'g1');
    expect(paneKeys(s)).toEqual({ left: 'main', right: 'general:g3' });
  });

  it('a pick of the pinned General chat (or a press in its pane) moves focus there, swapping the two', () => {
    const s0 = side(initialTabsState(), 'g3', 'g1'); // main(g1) left focused, g3 right
    const s = pick(s0, 'g3', 'g1');
    expect(s.activeKey).toBe('main');
    // main now shows g3 on the right; g1 is pinned on the left.
    expect(paneKeys(s)).toEqual({ left: 'general:g1', right: 'main' });
  });

  it('an agent focused, a General chat pinned in the other pane: pressing it focuses it, the agent goes beside', () => {
    const s0 = side(open(initialTabsState(), A), 'g3', 'g1'); // A left focused, g3 right
    expect(paneKeys(s0)).toEqual({ left: 'agent:w/a', right: 'general:g3' });
    const s = pick(s0, 'g3', 'g1');
    expect(s.activeKey).toBe('main');
    expect(paneKeys(s)).toEqual({ left: 'agent:w/a', right: 'main' });
  });

  it('generalToSide: two General chats side by side, focus stays', () => {
    const s = side(initialTabsState(), 'g2', 'g1');
    expect(s.activeKey).toBe('main');
    expect(s.split).toEqual({ open: true, otherKey: 'general:g2', side: 'left' });
    expect(canSplit(s)).toBe(true);
  });

  it('generalToSide of the chat main already shows puts main itself in the other pane', () => {
    const s = side(open(initialTabsState(), A), 'g1', 'g1');
    expect(s.split).toMatchObject({ open: true, otherKey: 'main' });
    expect(side(initialTabsState(), 'g1', 'g1')).toEqual(initialTabsState());
  });

  it('main moving onto the pinned chat by itself drops the pinned pane (never the same chat twice)', () => {
    const s0 = side(initialTabsState(), 'g2', 'g1');
    const s = chatTabsReducer(s0, { type: 'unpinGeneral', chatId: 'g2' });
    expect(s.split).toMatchObject({ open: false, otherKey: null });
    expect(chatTabsReducer(s0, { type: 'unpinGeneral', chatId: 'g9' })).toBe(s0);
  });

  it('activating a pinned key directly is a caller bug and throws (it must go through pickGeneral)', () => {
    const s0 = side(initialTabsState(), 'g2', 'g1');
    expect(() => act(s0, 'general:g2')).toThrow(/pickGeneral/);
  });

  it('restores two General chats side by side when no project tab is saved (found by the walk)', () => {
    const s = adoptSplit({ tabs: [], activeKey: 'main', split: { open: true, otherKey: 'general:g2', side: 'right' } });
    expect(paneKeys(s)).toEqual({ left: 'general:g2', right: 'main' });
  });

  it('a pinned chat continued elsewhere is followed: the pane shows the chat its socket moved to', () => {
    const s0 = side(initialTabsState(), 'g2', 'g1');
    const s = chatTabsReducer(s0, { type: 'repinGeneral', from: 'g2', to: 'g5' });
    expect(s.split).toMatchObject({ open: true, otherKey: 'general:g5' });
    expect(chatTabsReducer(s0, { type: 'repinGeneral', from: 'g7', to: 'g5' })).toBe(s0);
  });

  it('saves, restores and prunes a pinned General pane', () => {
    const s0 = side(open(initialTabsState(), A), 'g3', 'g1');
    const sv = toSavedTabs(s0);
    expect(sv.split).toEqual({ open: true, otherKey: 'general:g3', side: 'left' });
    const back = adoptSplit(sv);
    expect(paneKeys(back)).toEqual({ left: 'agent:w/a', right: 'general:g3' });
    const general = { id: 'general', name: 'General', chats: [{ id: 'g1' }] } as unknown as ChatProject;
    const w = { id: 'w', name: 'W', chats: [{ id: 'a' }] } as unknown as ChatProject;
    expect(chatTabsReducer(back, { type: 'prune', projects: [general, w] }).split).toMatchObject({ open: false, otherKey: null });
    const kept = { ...general, chats: [{ id: 'g3' }] } as unknown as ChatProject;
    expect(paneKeys(chatTabsReducer(back, { type: 'prune', projects: [kept, w] }))).toEqual({ left: 'agent:w/a', right: 'general:g3' });
  });

  it('keeps a pinned pane whose chat is listed under an AGENT group (an agent chat is a General chat to the panel)', () => {
    const s0 = side(open(initialTabsState(), A), 'g3', 'g1');
    const general = { id: 'general', name: 'General', kind: 'general', chats: [{ id: 'g1' }] } as unknown as ChatProject;
    const w = { id: 'w', name: 'W', chats: [{ id: 'a' }] } as unknown as ChatProject;
    const researcher = { id: 'researcher', name: 'Research Analyst', kind: 'agent', chats: [{ id: 'g3' }] } as unknown as ChatProject;
    expect(paneKeys(chatTabsReducer(s0, { type: 'prune', projects: [general, researcher, w] }))).toEqual({ left: 'agent:w/a', right: 'general:g3' });
    const other = { ...researcher, chats: [{ id: 'zz' }] } as unknown as ChatProject;
    expect(chatTabsReducer(s0, { type: 'prune', projects: [general, other, w] }).split).toMatchObject({ open: false, otherKey: null });
  });
});
