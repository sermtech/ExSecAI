// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

const restores: Array<() => void> = [];
const afterTest = (fn: () => void) => { restores.push(fn); };
afterEach(() => { restores.splice(0).forEach((f) => f()); });
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import ChatNavigator from './ChatNavigator';
import type { NavChat, NavProject } from './types';
import type { NavScope } from './scope-model';

afterEach(() => cleanup());

function chat(overrides: Partial<NavChat> & Pick<NavChat, 'key' | 'chatId'>): NavChat {
  return { projectId: 'p1', title: 'Untitled', harness: 'pi', state: 'idle', ...overrides };
}

const projects: NavProject[] = [
  {
    id: 'p1',
    name: 'exsecai',
    directory: 'E:/PROJECTS/exsecai',
    kind: 'workspace',
    chats: [
      chat({ key: '1', chatId: '1', title: 'Chat redesign plan', state: 'running' }),
      chat({ key: '2', chatId: '2', title: 'Dedupe chat stores', state: 'unread', pinned: true }),
    ],
  },
  {
    id: 'p2',
    name: 'butler',
    kind: 'workspace',
    chats: [chat({ key: '3', chatId: '3', title: 'Barge-in stop semantics', state: 'idle' })],
  },
];

function baseProps(overrides: Partial<React.ComponentProps<typeof ChatNavigator>> = {}) {
  return {
    projects,
    archivedCount: 37,
    filter: 'all' as const,
    onFilterChange: vi.fn(),
    query: '',
    onQueryChange: vi.fn(),
    now: 0,
    expandedProjectIds: new Set(['p1', 'p2']),
    onToggleProject: vi.fn(),
    onSelectChat: vi.fn(),
    onNewChat: vi.fn(),
    onNewProjectChat: vi.fn(),
    onNewProject: vi.fn(),
    onCollapse: vi.fn(),
    detail: 'standard' as const,
    onOpenViewMenu: vi.fn(),
    openChatKeys: [] as string[],
    activeGroupExpanded: true,
    onToggleActiveGroup: vi.fn(),
    scope: 'chats' as NavScope,
    onScopeChange: vi.fn(),
    filtersOpen: true,
    onToggleFilters: vi.fn(),
    ...overrides,
  };
}

const GM_PROJECT: NavProject = {
  id: 'general', name: 'General', kind: 'general',
  chats: [
    chat({ key: 'general:g1', chatId: 'g1', projectId: 'general', title: 'Morning' }),
    chat({ key: 'general:gm', chatId: 'gm', projectId: 'general', title: 'Fleet check', agent: 'general-manager', updatedAt: 0 }),
  ],
};

describe('ChatNavigator: AGENTS group', () => {
  const MANAGER_GROUP: NavProject = { id: ':manager', name: 'Chief', kind: 'general', chats: [] };
  const designer: NavProject = {
    id: 'designer', name: 'Designer', kind: 'agent', color: '#0ea5e9',
    chats: [
      chat({ key: 'general/d1', chatId: 'd1', projectId: 'general', title: 'Logo ideas', state: 'unread', agent: 'designer', updatedAt: 1 }),
      chat({ key: 'general/d2', chatId: 'd2', projectId: 'general', title: 'Poster', agent: 'designer', updatedAt: 2 }),
    ],
  };
  const broken: NavProject = { id: 'broken', name: 'Broken one', kind: 'agent', agentError: 'agent.md body: must start with "# Agent:"', chats: [] };
  const withAgents = (over: Partial<React.ComponentProps<typeof ChatNavigator>> = {}) => baseProps({
    scope: 'agents' as NavScope,
    projects: [MANAGER_GROUP, designer, broken, { ...GM_PROJECT, chats: [] }, ...projects],
    expandedProjectIds: new Set(['designer', 'broken', 'general', 'p1', 'p2']),
    ...over,
  });

  // Changed with the scope tabs: the agent groups are the whole Agents tab (no "Agents" heading
  // inside it, no Chief or workspace groups around it).
  it('the Agents tab shows each agent as a group with its chats, and nothing else', () => {
    render(<ChatNavigator {...withAgents()} />);
    const section = screen.getByTestId('agents-section');
    expect(within(section).getByText('Designer')).toBeTruthy();
    expect(within(section).getByText('Logo ideas')).toBeTruthy();
    expect(within(section).getByText('Poster')).toBeTruthy();
    expect(document.querySelector('[data-project-id=":manager"]')).toBeNull();
    expect(document.querySelector('[data-project-id="general"]')).toBeNull();
    expect(document.querySelector('[data-project-id="p1"]')).toBeNull();
  });

  it('the Chief group and the workspace groups are on the Workspaces tab', () => {
    render(<ChatNavigator {...withAgents({ scope: 'workspaces' })} />);
    expect(screen.queryByTestId('agents-section')).toBeNull();
    expect(document.querySelector('[data-project-id=":manager"]')).toBeTruthy();
    expect(document.querySelector('[data-project-id="p1"]')).toBeTruthy();
  });

  it('is not rendered when there are no agents', () => {
    render(<ChatNavigator {...baseProps()} />);
    expect(screen.queryByTestId('agents-section')).toBeNull();
  });

  it('the + of an agent asks for a new chat in THAT agent (the harness menu opens from it)', () => {
    const onNewProjectChat = vi.fn();
    render(<ChatNavigator {...withAgents({ onNewProjectChat })} />);
    fireEvent.click(screen.getByRole('button', { name: 'New chat in Designer' }));
    expect(onNewProjectChat).toHaveBeenCalledWith('designer', expect.any(HTMLElement));
  });

  it('marks an agent with a chat that needs you, and a pack that does not load in red', () => {
    render(<ChatNavigator {...withAgents()} />);
    const section = screen.getByTestId('agents-section');
    const designerGroup = section.querySelector('[data-project-id="designer"]') as HTMLElement;
    expect(within(designerGroup).getByTestId('agent-attention').querySelector('[aria-label="Unread"]')).toBeTruthy();
    expect(within(designerGroup).queryByTestId('agent-error')).toBeNull();
    const brokenGroup = section.querySelector('[data-project-id="broken"]') as HTMLElement;
    const mark = within(brokenGroup).getByTestId('agent-error');
    expect(mark.getAttribute('title')).toContain('must start with');
    expect(mark.querySelector('[aria-label="Error"]')).toBeTruthy();
    expect(within(brokenGroup).queryByTestId('agent-attention')).toBeNull();
  });

  it('an agent chat row opens like a General chat (the row gets the chat as listed)', () => {
    const onSelectChat = vi.fn();
    render(<ChatNavigator {...withAgents({ onSelectChat })} />);
    fireEvent.click(within(screen.getByTestId('agents-section')).getByText('Logo ideas'));
    expect(onSelectChat.mock.calls[0][0]).toMatchObject({ key: 'general/d1', projectId: 'general', chatId: 'd1' });
  });

  it('agent groups are not draggable and never fold into Quiet projects, even with only old chats', () => {
    const old = { ...designer, chats: designer.chats.map((c) => ({ ...c, state: 'idle' as const, updatedAt: 1 })) };
    const props = {
      projects: [MANAGER_GROUP, old, broken, { ...GM_PROJECT, chats: [] }, ...projects],
      now: 90 * 24 * 3600 * 1000, onToggleQuietOpen: vi.fn(), onReorderProjects: vi.fn(),
    };
    const { rerender } = render(<ChatNavigator {...withAgents(props)} />);
    const group = screen.getByTestId('agents-section').querySelector('[data-project-id="designer"]') as HTMLElement;
    expect(group).toBeTruthy();
    expect(within(group).getByTestId('project-band').getAttribute('draggable')).toBeNull();
    // The workspace groups (their own tab), by contrast, are draggable.
    rerender(<ChatNavigator {...withAgents({ ...props, scope: 'workspaces' })} />);
    expect(document.querySelector('[data-project-id="designer"]')).toBeNull();
    const ws = document.querySelector('[data-project-id="p1"]') as HTMLElement;
    expect(within(ws).getByTestId('project-band').getAttribute('draggable')).toBe('true');
  });
});

describe('ChatNavigator: General Manager row', () => {
  const withGm = (over: Partial<React.ComponentProps<typeof ChatNavigator>> = {}) =>
    baseProps({ projects: [GM_PROJECT, ...projects], expandedProjectIds: new Set(['general', 'p1', 'p2']), onAskManager: vi.fn(), ...over });

  it.each(['all', 'running', 'unread', 'pinned', 'open', 'archived'] as const)('is shown on top under the %s filter', (filter) => {
    render(<ChatNavigator {...withGm({ filter })} />);
    expect(screen.getByRole('button', { name: 'Chief' })).toBeTruthy();
  });

  it('is shown during a search that matches nothing', () => {
    render(<ChatNavigator {...withGm({ query: 'zzzzqq' })} />);
    expect(screen.getByRole('button', { name: 'Chief' })).toBeTruthy();
  });

  it('sits before every group in DOM order', () => {
    render(<ChatNavigator {...withGm({ openChatKeys: ['1'] })} />);
    const row = screen.getByTestId('manager-row');
    const group = screen.getByRole('group', { name: 'Active chats' });
    expect(row.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the GM chat is not repeated in Active or its project, even when open in a tab', () => {
    render(<ChatNavigator {...withGm({ openChatKeys: ['general:gm', 'general:g1'] })} />);
    expect(screen.queryByText('Fleet check')).toBeNull();
    expect(screen.getAllByText('Morning').length).toBeGreaterThan(0);
  });

  it('"No chats match" renders BELOW the row, which stays on top', () => {
    render(<ChatNavigator {...withGm({ query: 'zzzzqq' })} />);
    const row = screen.getByTestId('manager-row');
    const none = screen.getByText(/No chats match/);
    expect(row.compareDocumentPosition(none) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a search for the GM title counts the row as the hit: no "No chats match"', () => {
    render(<ChatNavigator {...withGm({ query: 'fleet check' })} />);
    expect(screen.queryByText(/No chats match/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Chief' })).toBeTruthy();
  });

  it('is the first keyboard row: Enter from search clicks it, ArrowDown from it moves on', () => {
    const onAskManager = vi.fn();
    render(<ChatNavigator {...withGm({ onAskManager })} />);
    fireEvent.keyDown(screen.getByLabelText('Search chats'), { key: 'Enter' });
    expect(onAskManager).toHaveBeenCalledTimes(1);
    screen.getByRole('button', { name: 'Chief' }).focus();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Chief' }), { key: 'ArrowDown' });
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Chief' }));
    expect(document.activeElement?.hasAttribute('data-chat-key')).toBe(true);
  });

  it('its row menu goes to onMenuChat with the GM chat; in select mode it is a checkbox instead', () => {
    const onMenuChat = vi.fn();
    render(<ChatNavigator {...withGm({ onMenuChat, onDeleteChats: vi.fn() })} />);
    fireEvent.click(screen.getByRole('button', { name: 'More options for Chief' }));
    expect(onMenuChat).toHaveBeenCalledWith(expect.objectContaining({ key: 'general:gm' }), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));
    expect(screen.queryByRole('button', { name: 'More options for Chief' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chief' }));
    expect(screen.getByText('1 selected')).toBeTruthy();
  });

  it('the jump strip counts still include the GM', () => {
    const running = { ...GM_PROJECT, chats: [{ ...GM_PROJECT.chats[1], state: 'running' as const }] };
    render(<ChatNavigator {...baseProps({ projects: [running], expandedProjectIds: new Set(['general']), onAskManager: vi.fn() })} />);
    expect(screen.getByRole('button', { name: '1 running' })).toBeTruthy();
  });

  it('revealing the GM scrolls to its row and does not expand its project', () => {
    const onToggleProject = vi.fn();
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    afterTest(() => { Element.prototype.scrollIntoView = original; });
    render(<ChatNavigator {...withGm({ expandedProjectIds: new Set(['p1']), onToggleProject, revealRequest: { key: 'general:gm', nonce: 1 } })} />);
    expect(onToggleProject).not.toHaveBeenCalled();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(screen.getByTestId('manager-row'));
  });

  it('a click calls the ask-manager handler', () => {
    const onAskManager = vi.fn();
    render(<ChatNavigator {...withGm({ onAskManager })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chief' }));
    expect(onAskManager).toHaveBeenCalledTimes(1);
  });

  it('with no GM chat it reads "Start General Manager"', () => {
    render(<ChatNavigator {...baseProps({ onAskManager: vi.fn() })} />);
    expect(screen.getByRole('button', { name: 'Start Chief' })).toBeTruthy();
  });

  it('without the handler there is no row', () => {
    render(<ChatNavigator {...baseProps()} />);
    expect(screen.queryByTestId('manager-row')).toBeNull();
  });
});

describe('ChatNavigator', () => {
  it('renders every project group and its chats when the filter is all', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope })} />);
    expect(screen.getByText('exsecai')).toBeTruthy();
    expect(screen.getByText('butler')).toBeTruthy();
    expect(screen.getByText('Chat redesign plan')).toBeTruthy();
    expect(screen.getByText('Barge-in stop semantics')).toBeTruthy();
  });

  // Changed with the scope tabs: the Unread chip became "Needs me" (every tab), and the chips
  // no longer carry running / unread counts -- the jump strip below still does.
  it('shows how many chats need you on the Needs me chip', () => {
    render(<ChatNavigator {...baseProps()} />);
    expect(screen.getByRole('button', { name: /^Needs me/ }).textContent).toContain('1');
    expect(screen.getByRole('button', { name: '1 running' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 unread' })).toBeTruthy();
  });

  it('applying the pinned filter hides projects with nothing pinned', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, filter: 'pinned' })} />);
    expect(screen.getByText('exsecai')).toBeTruthy();
    expect(screen.queryByText('butler')).toBeNull();
    expect(screen.getByText('Dedupe chat stores')).toBeTruthy();
    expect(screen.queryByText('Chat redesign plan')).toBeNull();
  });

  it('typing in search calls onQueryChange, and the query narrows what renders', () => {
    const onQueryChange = vi.fn();
    const { rerender } = render(<ChatNavigator {...baseProps({ onQueryChange })} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search chats' }), { target: { value: 'barge' } });
    expect(onQueryChange).toHaveBeenCalledWith('barge');

    rerender(<ChatNavigator {...baseProps({ query: 'barge' })} />);
    expect(screen.getByText('Barge-in stop semantics')).toBeTruthy();
    expect(screen.queryByText('Chat redesign plan')).toBeNull();
  });

  it('clicking a state chip calls onFilterChange with that filter, and clicking it again clears it', () => {
    const onFilterChange = vi.fn();
    const { rerender } = render(<ChatNavigator {...baseProps({ onFilterChange })} />);
    fireEvent.click(screen.getByRole('button', { name: /^Pinned/ }));
    expect(onFilterChange).toHaveBeenCalledWith('pinned');
    rerender(<ChatNavigator {...baseProps({ onFilterChange, filter: 'pinned' })} />);
    expect(screen.getByRole('button', { name: /^Pinned/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /^Pinned/ }));
    expect(onFilterChange).toHaveBeenLastCalledWith('all');
  });

  // Calm redesign: the header's "+" is New chat (the dashed button went), and
  // New project is the footer's one button beside Archived.
  it('wires the new-chat button, the new-project button and collapse', () => {
    const onNewChat = vi.fn();
    const onNewProject = vi.fn();
    const onCollapse = vi.fn();
    render(<ChatNavigator {...baseProps({ onNewChat, onNewProject, onCollapse })} />);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(onNewChat).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    expect(onNewProject).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Collapse projects/ }));
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it('shows the archived count in the footer', () => {
    render(<ChatNavigator {...baseProps({ archivedCount: 37 })} />);
    expect(screen.getByRole('button', { name: 'Archived 37' })).toBeTruthy();
  });

  it('a project group toggle calls onToggleProject with its id', () => {
    const onToggleProject = vi.fn();
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, onToggleProject })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse exsecai' }));
    expect(onToggleProject).toHaveBeenCalledWith('p1');
  });

  it('selecting a chat row calls onSelectChat with that chat', () => {
    const onSelectChat = vi.fn();
    render(<ChatNavigator {...baseProps({ onSelectChat })} />);
    fireEvent.click(screen.getByRole('button', { name: /Chat redesign plan/ }));
    expect(onSelectChat).toHaveBeenCalledWith(projects[0].chats[0]);
  });

  it("a project group's + calls onNewProjectChat with its project id", () => {
    const onNewProjectChat = vi.fn();
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, onNewProjectChat })} />);
    fireEvent.click(screen.getByRole('button', { name: 'New chat in butler' }));
    expect(onNewProjectChat).toHaveBeenCalledWith('p2', expect.any(HTMLElement));
  });

  it('the "View" button calls onOpenViewMenu with itself as the anchor', () => {
    const onOpenViewMenu = vi.fn();
    render(<ChatNavigator {...baseProps({ onOpenViewMenu })} />);
    fireEvent.click(screen.getByRole('button', { name: 'List view options' }));
    expect(onOpenViewMenu).toHaveBeenCalledWith(expect.any(HTMLElement));
  });

  it('passes the detail level down to ProjectGroup/ChatRow (compact drops the pin icon)', () => {
    render(<ChatNavigator {...baseProps({ detail: 'compact' })} />);
    expect(screen.queryByLabelText('Pinned')).toBeNull();
  });

  describe('the Active group', () => {
    const NOW = Date.parse('2026-10-01T12:00:00Z');
    const withTimes: NavProject[] = [
      { ...projects[0], chats: [
        { ...projects[0].chats[0], updatedAt: NOW - 30 * 60 * 1000 },
        { ...projects[0].chats[1], updatedAt: NOW - 10 * 3600 * 1000 },
      ] },
      { ...projects[1], chats: [{ ...projects[1].chats[0], projectId: 'p2', updatedAt: NOW - 50 * 3600 * 1000 }] },
    ];
    const activeRegion = () => screen.getByRole('group', { name: 'Active chats' });

    it('lists running agents first, then open-tab chats, then recent ones, at the top, under their project', () => {
      // "Chat redesign plan" is running and only recent; "Barge-in" is an idle open tab.
      render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'] })} />);
      const region = activeRegion();
      const rows = within(region).getAllByRole('button').filter((b) => b.getAttribute('tabindex') === '0');
      expect(rows.map((r) => r.textContent)).toEqual([
        expect.stringContaining('Chat redesign plan'),
        expect.stringContaining('Barge-in stop semantics'),
      ]);
      expect(rows[0].getAttribute('data-live')).toBe('true');
      expect(within(screen.getByRole('group', { name: 'Active in exsecai' })).getByRole('button', { name: /Chat redesign plan/ })).toBeTruthy();
      expect(within(screen.getByRole('group', { name: 'Active in butler' })).getByRole('button', { name: /Barge-in stop semantics/ })).toBeTruthy();
      // It sits above every project group.
      const all = screen.getByText('Active').compareDocumentPosition(screen.getAllByText('exsecai').at(-1)!);
      expect(all & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('an open chat carries the open marker in the Active group AND in its project', () => {
      render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'] })} />);
      const openRows = screen.getAllByRole('button', { name: /Barge-in stop semantics/ });
      expect(openRows).toHaveLength(2);
      for (const row of openRows) expect(row.getAttribute('data-open')).toBe('true');
      // A recent chat that is not open has no marker.
      for (const row of screen.getAllByRole('button', { name: /Chat redesign plan/ })) {
        expect(row.getAttribute('data-open')).toBeNull();
      }
    });

    // Findability (2026-11-06, D11 reversed): Active shows COPIES; every chat stays
    // in its project, where spatial memory put it, and no "+N in Active" line is drawn.
    it('a chat the Active group shows ALSO stays in the Chats list, and no "+N in Active" line is drawn', () => {
      render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'] })} />);
      for (const title of [/Chat redesign plan/, /Barge-in stop semantics/]) {
        const rows = screen.getAllByRole('button', { name: title });
        expect(rows).toHaveLength(2);
        expect(rows.filter((r) => r.closest('[data-nav-place="flat"]'))).toHaveLength(1);
      }
      expect(screen.queryByText(/in Active$/)).toBeNull();
    });

    it('a COLLAPSED Active group hides nothing: every chat is back in the Chats list', () => {
      render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'], activeGroupExpanded: false })} />);
      expect(screen.getByRole('button', { name: /Barge-in stop semantics/ }).closest('[data-nav-place="flat"]')).not.toBeNull();
      expect(screen.queryByText(/in Active$/)).toBeNull();
    });

    // The quiet rail (2026-10-29) closes the group with a bottom hairline; a
    // full border, corners or a tint would make it a card again.
    it('is a plain section, not a card', () => {
      render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'] })} />);
      const cls = activeRegion().className;
      expect(cls).not.toMatch(/(^|\s)border(\s|$)/);
      expect(cls).not.toMatch(/\brounded/);
      expect(cls).not.toMatch(/\bbg-/);
    });

    it('clicking an Active row selects that chat exactly as its project row does', () => {
      const onSelectChat = vi.fn();
      render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'], onSelectChat })} />);
      fireEvent.click(within(activeRegion()).getByRole('button', { name: /Barge-in stop semantics/ }));
      expect(onSelectChat).toHaveBeenCalledWith(withTimes[1].chats[0]);
    });

    it("an Active project's + calls the same onNewProjectChat as its project group's +", () => {
      const onNewProjectChat = vi.fn();
      render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'], onNewProjectChat })} />);
      const active = screen.getByRole('group', { name: 'Active in butler' });
      fireEvent.click(within(active).getByRole('button', { name: 'New chat in butler (Active)' }));
      expect(onNewProjectChat).toHaveBeenCalledWith('p2', expect.any(HTMLElement));
    });

    it('collapses like a project group', () => {
      const onToggleActiveGroup = vi.fn();
      const { rerender } = render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'], onToggleActiveGroup })} />);
      fireEvent.click(screen.getByRole('button', { name: 'Collapse Active' }));
      expect(onToggleActiveGroup).toHaveBeenCalledTimes(1);
      rerender(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'], activeGroupExpanded: false })} />);
      expect(screen.getByRole('button', { name: 'Expand Active' })).toBeTruthy();
      expect(screen.getAllByRole('button', { name: /Barge-in stop semantics/ })).toHaveLength(1);
    });

    it('is hidden when nothing is open or recent', () => {
      render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW + 100 * 3600 * 1000 })} />);
      expect(screen.queryByRole('group', { name: 'Active chats' })).toBeNull();
    });

    it('follows the filter and the search like every other group', () => {
      const { rerender } = render(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'], query: 'barge' })} />);
      expect(within(activeRegion()).queryByText('Chat redesign plan')).toBeNull();
      rerender(<ChatNavigator {...baseProps({ projects: withTimes, now: NOW, openChatKeys: ['3'], filter: 'running' })} />);
      expect(within(activeRegion()).getByText('Chat redesign plan')).toBeTruthy();
      expect(within(activeRegion()).queryByText('Barge-in stop semantics')).toBeNull();
    });
  });

  // Changed with the scope tabs: the Chats tab has no "Open" chip any more (its chips are Running,
  // Pinned, Archived); the `open` filter value stays in nav-model and still narrows when passed.
  it('the open filter value still shows only chats open in a tab, in the Workspaces groups too', () => {
    const { rerender } = render(<ChatNavigator {...baseProps({ openChatKeys: ['3'], filter: 'open' })} />);
    expect(screen.queryByRole('button', { name: /^Open/ })).toBeNull();
    expect(screen.queryByText('Chat redesign plan')).toBeNull();
    expect(screen.getAllByText('Barge-in stop semantics').length).toBeGreaterThan(0);
    rerender(<ChatNavigator {...baseProps({ scope: 'workspaces', openChatKeys: ['3'], filter: 'open', activeGroupExpanded: false })} />);
    expect(screen.queryByText('exsecai')).toBeNull();
    expect(screen.getByText('butler')).toBeTruthy();
  });
});

// A tab clicked in the strip REVEALS its chat here: the row in its PROJECT group
// (not its copy in the Active group) is scrolled into view, and a collapsed
// project is expanded first. A click in this list itself sends no reveal.
describe('ChatNavigator reveal (tab strip -> left pane)', () => {
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  });
  afterEach(() => { Element.prototype.scrollIntoView = original; });

  it('scrolls the project-group row into view when the chat is listed there', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, revealRequest: { key: '3', nonce: 1 } })} />);
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0].getAttribute('data-chat-key')).toBe('3');
    expect(scrolled[0].closest('[data-nav-place="project"]')).not.toBeNull();
  });

  // Findability: a collapsed project still lists the chat on screen, so the reveal
  // lands on that row IN ITS PROJECT without opening (and persisting) the project.
  it('the chat on screen in a COLLAPSED project is revealed in its project, without expanding it', () => {
    const onToggleProject = vi.fn();
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, openChatKeys: ['3'], selectedChatKey: '3', expandedProjectIds: new Set(['p1']), onToggleProject, revealRequest: { key: '3', nonce: 1 } })} />);
    expect(onToggleProject).not.toHaveBeenCalled();
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0].getAttribute('data-chat-key')).toBe('3');
    expect(scrolled[0].closest('[data-nav-place="project"]')).not.toBeNull();
  });

  it('expands a collapsed project first, then scrolls once its row renders', () => {
    const onToggleProject = vi.fn();
    const props = baseProps({ scope: 'workspaces' as NavScope, expandedProjectIds: new Set(['p1']), onToggleProject, revealRequest: { key: '3', nonce: 1 } });
    const { rerender } = render(<ChatNavigator {...props} />);
    expect(onToggleProject).toHaveBeenCalledWith('p2');
    expect(scrolled).toHaveLength(0);
    rerender(<ChatNavigator {...props} expandedProjectIds={new Set(['p1', 'p2'])} />);
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0].getAttribute('data-chat-key')).toBe('3');
  });

  it('a new nonce for the same chat reveals again; an unchanged request does not', () => {
    const props = baseProps({ revealRequest: { key: '1', nonce: 1 } });
    const { rerender } = render(<ChatNavigator {...props} />);
    rerender(<ChatNavigator {...props} now={5} />);
    expect(scrolled).toHaveLength(1);
    rerender(<ChatNavigator {...props} revealRequest={{ key: '1', nonce: 2 }} />);
    expect(scrolled).toHaveLength(2);
  });
});

describe('ChatNavigator search (2026-10-01)', () => {
  const searchBox = () => screen.getByRole('textbox', { name: 'Search chats' });

  // Changed with the scope tabs: one placeholder per tab ("Search chats" on the Chats tab, which
  // still lists message hits below the title matches).
  it('the placeholder names the tab', () => {
    render(<ChatNavigator {...baseProps()} />);
    expect(searchBox().getAttribute('placeholder')).toBe('Search chats');
  });

  it('adds an "In messages" section from 3 characters, below the instant title filter', () => {
    const { rerender } = render(<ChatNavigator {...baseProps({ query: 'ba' })} />);
    expect(screen.queryByRole('heading', { name: 'In messages' })).toBeNull();
    rerender(<ChatNavigator {...baseProps({ query: 'barge' })} />);
    expect(screen.getByRole('heading', { name: 'In messages' })).toBeTruthy();
    expect(screen.getByText('Barge-in stop semantics')).toBeTruthy();
  });

  it('the project name is searchable through the shared matcher', () => {
    render(<ChatNavigator {...baseProps({ query: 'butler barge' })} />);
    expect(screen.getByText('Barge-in stop semantics')).toBeTruthy();
    expect(screen.queryByText('Chat redesign plan')).toBeNull();
  });

  it('Enter in the search box opens the first visible result', () => {
    const onSelectChat = vi.fn();
    render(<ChatNavigator {...baseProps({ query: 'barge', onSelectChat })} />);
    fireEvent.keyDown(searchBox(), { key: 'Enter' });
    expect(onSelectChat).toHaveBeenCalledWith(expect.objectContaining({ key: '3' }));
  });

  it('Down moves from the box through the visible rows, Up walks back to the box', () => {
    render(<ChatNavigator {...baseProps()} />);
    fireEvent.keyDown(searchBox(), { key: 'ArrowDown' });
    expect(document.activeElement?.getAttribute('data-chat-key')).toBe('1');
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' });
    expect(document.activeElement?.getAttribute('data-chat-key')).toBe('2');
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' });
    expect(document.activeElement?.getAttribute('data-chat-key')).toBe('3');
    // The last row holds; it does not wrap.
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' });
    expect(document.activeElement?.getAttribute('data-chat-key')).toBe('3');
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowUp' });
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowUp' });
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(searchBox());
  });

  it('Enter on a row reached by arrows opens it', () => {
    const onSelectChat = vi.fn();
    render(<ChatNavigator {...baseProps({ onSelectChat })} />);
    fireEvent.keyDown(searchBox(), { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement as Element, { key: 'Enter' });
    expect(onSelectChat).toHaveBeenCalledWith(expect.objectContaining({ key: '1' }));
  });

  it('an empty result says so, naming the query', () => {
    render(<ChatNavigator {...baseProps({ query: 'zebra' })} />);
    expect(screen.getByText('No chats match "zebra"')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /archived chat/ })).toBeNull();
  });

  it('an empty result with archived matches points at the Archived view', () => {
    const onFilterChange = vi.fn();
    const withArchived: NavProject[] = [
      ...projects,
      { id: 'p3', name: 'old', kind: 'workspace', chats: [chat({ key: '9', chatId: '9', projectId: 'p3', title: 'Zebra plan', archived: true })] },
    ];
    render(<ChatNavigator {...baseProps({ projects: withArchived, query: 'zebra', onFilterChange })} />);
    fireEvent.click(screen.getByRole('button', { name: '1 archived chat matches - show archived' }));
    expect(onFilterChange).toHaveBeenCalledWith('archived');
  });

  it('project group headers are sticky while the list scrolls', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope })} />);
    const header = screen.getByRole('button', { name: 'Collapse butler' }).parentElement as HTMLElement;
    expect(header.className).toContain('sticky');
    expect(header.className).toContain('top-0');
  });
});

describe('ChatNavigator reveal a PROJECT (Ctrl+K project pick)', () => {
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  });
  afterEach(() => { Element.prototype.scrollIntoView = original; });

  it('expands a collapsed project, then scrolls its group into view', () => {
    const onToggleProject = vi.fn();
    const props = baseProps({ scope: 'workspaces' as NavScope, expandedProjectIds: new Set(['p1']), onToggleProject, revealRequest: { projectId: 'p2', nonce: 1 } });
    const { rerender } = render(<ChatNavigator {...props} />);
    expect(onToggleProject).toHaveBeenCalledWith('p2');
    rerender(<ChatNavigator {...props} expandedProjectIds={new Set(['p1', 'p2'])} />);
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0].getAttribute('data-project-id')).toBe('p2');
  });
});

describe('ChatNavigator bulk select (2026-10-06)', () => {
  const enterSelect = () => fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));
  const box = (title: string) => screen.getByRole('checkbox', { name: new RegExp(title) });

  it('has no Select button when the caller cannot delete', () => {
    render(<ChatNavigator {...baseProps()} />);
    expect(screen.queryByRole('button', { name: 'Select chats' })).toBeNull();
  });

  it('in select mode a row click toggles its checkbox instead of opening the chat, and row menus are gone', () => {
    const onSelectChat = vi.fn();
    render(<ChatNavigator {...baseProps({ onSelectChat, onMenuChat: vi.fn(), onDeleteChats: vi.fn() })} />);
    expect(screen.getByLabelText('More options for Chat redesign plan')).toBeTruthy();
    enterSelect();
    expect(screen.queryByLabelText('More options for Chat redesign plan')).toBeNull();
    fireEvent.click(box('Chat redesign plan'));
    expect(box('Chat redesign plan').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(box('Chat redesign plan'));
    expect(box('Chat redesign plan').getAttribute('aria-checked')).toBe('false');
    expect(onSelectChat).not.toHaveBeenCalled();
  });

  it('Delete N asks in place; confirming hands over exactly the checked chats and leaves select mode', () => {
    const onDeleteChats = vi.fn();
    render(<ChatNavigator {...baseProps({ onDeleteChats })} />);
    enterSelect();
    fireEvent.click(box('Chat redesign plan'));
    fireEvent.click(box('Barge-in stop semantics'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2' }));
    expect(onDeleteChats).not.toHaveBeenCalled();
    expect(screen.getByText('Delete 2 chats?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(onDeleteChats).toHaveBeenCalledTimes(1);
    expect(onDeleteChats.mock.calls[0][0].map((c: NavChat) => c.key).sort()).toEqual(['1', '3']);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('Cancel at the confirm step deletes nothing and keeps the selection', () => {
    const onDeleteChats = vi.fn();
    render(<ChatNavigator {...baseProps({ onDeleteChats })} />);
    enterSelect();
    fireEvent.click(box('Chat redesign plan'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDeleteChats).not.toHaveBeenCalled();
    expect(box('Chat redesign plan').getAttribute('aria-checked')).toBe('true');
  });

  it('Delete is disabled with nothing checked', () => {
    render(<ChatNavigator {...baseProps({ onDeleteChats: vi.fn() })} />);
    enterSelect();
    expect((screen.getByRole('button', { name: 'Delete 0' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a chat shown in the Active group AND its project is one checkbox state, swept once by Select all', () => {
    const onDeleteChats = vi.fn();
    render(<ChatNavigator {...baseProps({ onDeleteChats, openChatKeys: ['3'] })} />);
    enterSelect();
    const boxes = screen.getAllByRole('checkbox', { name: /Barge-in stop semantics/ });
    expect(boxes).toHaveLength(2);
    fireEvent.click(boxes[0]);
    expect(boxes.map((b) => b.getAttribute('aria-checked'))).toEqual(['true', 'true']);
    fireEvent.click(boxes[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(onDeleteChats.mock.calls[0][0].map((c: NavChat) => c.key).sort()).toEqual(['1', '2', '3']);
  });

  it('Select all checks only the rows on screen -- never a collapsed project\'s chats', () => {
    const onDeleteChats = vi.fn();
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, onDeleteChats, expandedProjectIds: new Set(['p1']) })} />);
    enterSelect();
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(onDeleteChats.mock.calls[0][0].map((c: NavChat) => c.key).sort()).toEqual(['1', '2']);
  });

  it('Done leaves select mode and forgets the selection', () => {
    render(<ChatNavigator {...baseProps({ onDeleteChats: vi.fn() })} />);
    enterSelect();
    fireEvent.click(box('Chat redesign plan'));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    enterSelect();
    expect(box('Chat redesign plan').getAttribute('aria-checked')).toBe('false');
  });
});

describe('ChatNavigator: duplicate titles in one project (chat UX F)', () => {
  it('suffixes each duplicate by its harness, in the project group AND the Active group', () => {
    const dup: NavProject[] = [{
      id: 'p1', name: 'exsecai', kind: 'workspace',
      chats: [
        chat({ key: 'p1/a', chatId: 'a', title: 'In one short sentence', harness: 'pi', state: 'running' }),
        chat({ key: 'p1/b', chatId: 'b', title: 'In one short sentence', harness: 'claude-code' }),
      ],
    }];
    render(<ChatNavigator {...baseProps({ projects: dup, expandedProjectIds: new Set(['p1']) })} />);
    expect(screen.getAllByText('In one short sentence - Pi').length).toBeGreaterThan(0);
    expect(screen.getAllByText('In one short sentence - Claude Code').length).toBeGreaterThan(0);
    expect(screen.queryByText('In one short sentence')).toBeNull();
  });
});

// Findability (docs/plans/2026-11-06-chat-nav-findability.md): the jump strip, the
// Quiet projects fold, the owner's project order and the row cap.
describe('ChatNavigator: jump strip', () => {
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  });
  afterEach(() => { Element.prototype.scrollIntoView = original; });

  it('counts what needs you across every project', () => {
    render(<ChatNavigator {...baseProps()} />);
    expect(screen.getByRole('button', { name: '1 running' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 unread' })).toBeTruthy();
  });

  it('a state button jumps to that row IN ITS PROJECT (never the Active copy), focuses and outlines it', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces', openChatKeys: ['2'] })} />);
    fireEvent.click(screen.getByRole('button', { name: '1 unread' }));
    expect(scrolled).toHaveLength(1);
    const row = scrolled[0] as HTMLElement;
    expect(row.getAttribute('data-chat-key')).toBe('2');
    expect(row.closest('[data-nav-place="project"]')).not.toBeNull();
    expect(document.activeElement).toBe(row);
    expect(row.className).toContain('nav-row-flash');
  });

  it('Next cycles through every row that needs you, in list order, then wraps', () => {
    render(<ChatNavigator {...baseProps()} />);
    const next = screen.getByRole('button', { name: 'Next chat that needs you' });
    fireEvent.click(next);
    fireEvent.click(next);
    fireEvent.click(next);
    expect(scrolled.map((el) => el.getAttribute('data-chat-key'))).toEqual(['1', '2', '1']);
  });

  it('Alt+Shift+ArrowDown inside the navigator is Next', () => {
    render(<ChatNavigator {...baseProps()} />);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search chats' }), { key: 'ArrowDown', altKey: true, shiftKey: true });
    expect(scrolled.map((el) => el.getAttribute('data-chat-key'))).toEqual(['1']);
  });

  it('a collapsed project still offers its unread row to the jump', () => {
    render(<ChatNavigator {...baseProps({ expandedProjectIds: new Set(['p2']) })} />);
    fireEvent.click(screen.getByRole('button', { name: '1 unread' }));
    expect(scrolled.map((el) => el.getAttribute('data-chat-key'))).toEqual(['2']);
  });
});

describe('ChatNavigator: Quiet projects fold', () => {
  const DAY = 24 * 3600 * 1000;
  const NOW = 100 * DAY;
  const aged: NavProject[] = [
    { ...projects[0], chats: projects[0].chats.map((c) => ({ ...c, updatedAt: NOW - DAY })) },
    { ...projects[1], chats: [{ ...projects[1].chats[0], projectId: 'p2', updatedAt: NOW - 30 * DAY }] },
  ];

  it('folds a project with no chat in 7 days into one line with its count', () => {
    const onToggleQuietOpen = vi.fn();
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, projects: aged, now: NOW, onToggleQuietOpen })} />);
    expect(document.querySelector('[data-project-id="p2"]')).toBeNull();
    const fold = screen.getByRole('button', { name: /Quiet projects/ });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(fold.textContent).toContain('1');
    fireEvent.click(fold);
    expect(onToggleQuietOpen).toHaveBeenCalled();
  });

  it('open, it lists the quiet projects after the others', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, projects: aged, now: NOW, onToggleQuietOpen: vi.fn(), quietOpen: true })} />);
    const ids = [...document.querySelectorAll('[data-project-id]')].map((el) => el.getAttribute('data-project-id'));
    expect(ids).toEqual(['p1', 'p2']);
  });

  it('a search or a filter never folds anything away', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, projects: aged, now: NOW, onToggleQuietOpen: vi.fn(), query: 'barge' })} />);
    expect(document.querySelector('[data-project-id="p2"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /Quiet projects/ })).toBeNull();
  });

  it('the chat on screen keeps its project out of the fold', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, projects: aged, now: NOW, onToggleQuietOpen: vi.fn(), selectedChatKey: '3' })} />);
    expect(document.querySelector('[data-project-id="p2"]')).not.toBeNull();
  });
});

describe('ChatNavigator: the owner project order', () => {
  it('draws projects in the saved order', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, projectOrder: ['p2', 'p1'] })} />);
    const ids = [...document.querySelectorAll('[data-project-id]')].map((el) => el.getAttribute('data-project-id'));
    expect(ids).toEqual(['p2', 'p1']);
  });

  it('Alt+ArrowDown on a project arrow writes the whole new order', () => {
    const onReorderProjects = vi.fn();
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, onReorderProjects })} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Collapse exsecai' }), { key: 'ArrowDown', altKey: true });
    expect(onReorderProjects).toHaveBeenCalledWith(['p2', 'p1']);
  });
});

describe('ChatNavigator: Show N more', () => {
  it('a long expanded project shows its newest 5 and a Show more button wired to onToggleShowAll', () => {
    const many: NavProject = { id: 'p9', name: 'big', kind: 'workspace', chats: Array.from({ length: 7 }, (_, i) => chat({ key: `b${i}`, chatId: `b${i}`, projectId: 'p9', title: `Big ${i}` })) };
    const onToggleShowAll = vi.fn();
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, projects: [many], expandedProjectIds: new Set(['p9']), onToggleShowAll })} />);
    expect(screen.getAllByRole('button', { name: /Big [0-9]/ })).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(onToggleShowAll).toHaveBeenCalledWith('p9');
  });
});

// Review findings H1, H2 and M4 (2026-11-06).
describe('ChatNavigator: review fixes', () => {
  const DAY = 24 * 3600 * 1000;
  const NOW = 100 * DAY;

  it('a reorder among the projects on screen keeps a folded quiet project in its saved slot (H1)', () => {
    const quiet: NavProject = { id: 'q', name: 'quiet', kind: 'workspace', chats: [chat({ key: 'qq', chatId: 'qq', projectId: 'q', updatedAt: NOW - 30 * DAY })] };
    const fresh = projects.map((p) => ({ ...p, chats: p.chats.map((c) => ({ ...c, projectId: p.id, updatedAt: NOW })) }));
    const onReorderProjects = vi.fn();
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, projects: [fresh[0], quiet, fresh[1]], now: NOW, projectOrder: ['p1', 'q', 'p2'], onToggleQuietOpen: vi.fn(), onReorderProjects })} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Collapse exsecai' }), { key: 'ArrowDown', altKey: true });
    expect(onReorderProjects).toHaveBeenCalledWith(['p2', 'q', 'p1']);
  });

  it('a search lists every hit of an expanded project: no 5-row cap while narrowed (H2)', () => {
    const many: NavProject = { id: 'p9', name: 'big', kind: 'workspace', chats: Array.from({ length: 8 }, (_, i) => chat({ key: `b${i}`, chatId: `b${i}`, projectId: 'p9', title: `Tax ${i}` })) };
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, projects: [many], expandedProjectIds: new Set(['p9']), onToggleShowAll: vi.fn(), query: 'tax' })} />);
    expect(screen.getAllByRole('button', { name: /Tax [0-9]/ })).toHaveLength(8);
    expect(screen.queryByRole('button', { name: /Show [0-9]+ more/ })).toBeNull();
  });

  it('the strip counts only what the filter and search leave on screen, so every count can be jumped to (M4)', () => {
    render(<ChatNavigator {...baseProps({ scope: 'workspaces' as NavScope, query: 'redesign' })} />);
    expect(screen.getByRole('button', { name: '1 running' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /unread/ })).toBeNull();
  });
});

// Walk findings (2026-11-06): Alt+Shift+Down is ONLY the jump -- the search box and
// the row list must not also treat it as a plain ArrowDown; and a second jump to
// the same row keeps its fresh outline (a stale timer must not clear it).
describe('ChatNavigator: jump keyboard and outline', () => {
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => { Element.prototype.scrollIntoView = function () {}; });
  afterEach(() => { Element.prototype.scrollIntoView = original; vi.useRealTimers(); });

  it('Alt+Shift+ArrowDown on a row jumps to the NEXT attention row, not the row below', () => {
    // An idle row sits between the two that need you, so "next attention row" and
    // "the row below" differ.
    const mixed: NavProject = { ...projects[0], chats: [
      chat({ key: '1', chatId: '1', title: 'Running one', state: 'running' }),
      chat({ key: 'x', chatId: 'x', title: 'Idle between' }),
      chat({ key: '2', chatId: '2', title: 'Unread one', state: 'unread' }),
    ] };
    render(<ChatNavigator {...baseProps({ projects: [mixed] })} />);
    const next = screen.getByRole('button', { name: 'Next chat that needs you' });
    fireEvent.click(next); // lands on '1'
    const row1 = document.activeElement as HTMLElement;
    expect(row1.getAttribute('data-chat-key')).toBe('1');
    fireEvent.keyDown(row1, { key: 'ArrowDown', altKey: true, shiftKey: true });
    expect((document.activeElement as HTMLElement).getAttribute('data-chat-key')).toBe('2');
  });

  it('a jump back to the same row keeps its outline past the first jump timer', () => {
    vi.useFakeTimers();
    render(<ChatNavigator {...baseProps({ projects: [projects[0]] })} />);
    const unread = screen.getByRole('button', { name: '1 unread' });
    fireEvent.click(unread);
    const row = document.activeElement as HTMLElement;
    vi.advanceTimersByTime(1000);
    fireEvent.click(unread); // same single unread row again
    vi.advanceTimersByTime(500); // the FIRST timer would fire now
    expect(row.classList.contains('nav-row-flash')).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(row.classList.contains('nav-row-flash')).toBe(false);
  });
});

describe('ChatNavigator: ROOMS group', () => {
  const designer: NavProject = {
    id: 'designer', name: 'Designer', kind: 'agent',
    chats: [chat({ key: 'general/d1', chatId: 'd1', projectId: 'general', title: 'Logo ideas', agent: 'designer', updatedAt: 1 })],
  };
  const rooms = [
    { slug: 'budget', title: 'Is the budget safe?', owner: 'money', participants: ['money'], mode: 'normal' as const, status: 'open' as const, opened: '2026-11-18' },
    { slug: 'old', title: 'Old debate', owner: 'money', participants: ['money'], mode: 'deliberate' as const, status: 'closed' as const, opened: '2026-11-01' },
  ];
  const withRooms = (over: Partial<React.ComponentProps<typeof ChatNavigator>> = {}) => baseProps({ scope: 'rooms' as NavScope,
    projects: [designer, ...projects],
    expandedProjectIds: new Set(['designer', 'p1', 'p2']),
    rooms, onSelectRoom: vi.fn(), onNewRoom: vi.fn(),
    ...over,
  });

  // Changed with the scope tabs: the rooms are the whole Rooms tab, not a group between the agents and the projects.
  it('the Rooms tab shows the rooms and nothing else; closed rooms are folded', () => {
    render(<ChatNavigator {...withRooms()} />);
    const section = screen.getByTestId('rooms-section');
    expect(screen.queryByTestId('agents-section')).toBeNull();
    expect(document.querySelector('[data-project-id="p1"]')).toBeNull();
    expect(within(section).getByText('Is the budget safe?')).toBeTruthy();
    expect(within(section).queryByText('Old debate')).toBeNull();
  });

  it('picking a room and the New room button call their handlers', () => {
    const onSelectRoom = vi.fn();
    const onNewRoom = vi.fn();
    render(<ChatNavigator {...withRooms({ onSelectRoom, onNewRoom })} />);
    fireEvent.click(screen.getByRole('button', { name: /Is the budget safe?/ }));
    expect(onSelectRoom).toHaveBeenCalledWith('budget');
    fireEvent.click(screen.getByRole('button', { name: 'New room' }));
    expect(onNewRoom).toHaveBeenCalledTimes(1);
  });

  // Changed with the scope tabs: a chat state chip no longer hides the rooms (it applies to the Chats
  // tab only); without the room handlers there is no Rooms tab.
  it('has no Rooms tab without the room handlers', () => {
    render(<ChatNavigator {...baseProps()} />);
    expect(screen.queryByRole('tab', { name: /Rooms/ })).toBeNull();
    expect(screen.queryByTestId('rooms-section')).toBeNull();
  });

  it('a chat filter does not hide the rooms', () => {
    render(<ChatNavigator {...withRooms({ filter: 'running' })} />);
    expect(screen.getByTestId('rooms-section')).toBeTruthy();
  });

  it('a search narrows the rooms by title', () => {
    render(<ChatNavigator {...withRooms({ query: 'zzz' })} />);
    expect(screen.queryByText('Is the budget safe?')).toBeNull();
    expect(screen.getByText('No open rooms')).toBeTruthy();
  });
});
