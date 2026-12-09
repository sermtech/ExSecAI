// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import ChatNavigator from './ChatNavigator';
import type { NavChat, NavProject } from './types';
import type { NavScope } from './scope-model';
import type { RoomSummary } from '../../../lib/types';

afterEach(() => cleanup());

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function chat(o: Partial<NavChat> & Pick<NavChat, 'key'>): NavChat {
  return { chatId: o.key, projectId: 'p1', title: 'Untitled', harness: 'pi', state: 'idle', updatedAt: NOW - HOUR, ...o };
}

const designer: NavProject = {
  id: 'designer', name: 'Designer', kind: 'agent',
  chats: [
    chat({ key: 'general/d1', projectId: 'general', title: 'Logo ideas', state: 'unread', agent: 'designer' }),
    chat({ key: 'general/d2', projectId: 'general', title: 'Poster', agent: 'designer', updatedAt: NOW - 2 * DAY }),
  ],
};
const writer: NavProject = { id: 'writer', name: 'Writer', kind: 'agent', chats: [chat({ key: 'general/w1', projectId: 'general', title: 'Essay', agent: 'writer' })] };
const alpha: NavProject = {
  id: 'p1', name: 'Alpha', kind: 'workspace',
  chats: [
    chat({ key: 'p1/1', title: 'Chat redesign plan', state: 'running' }),
    chat({ key: 'p1/2', title: 'Dedupe chat stores', state: 'unread', pinned: true, harness: 'claude-code' }),
  ],
};
const beta: NavProject = {
  id: 'p2', name: 'Beta', kind: 'workspace',
  chats: [chat({ key: 'p2/1', projectId: 'p2', title: 'Old notes', updatedAt: NOW - 30 * DAY })],
};
const projects = [designer, writer, alpha, beta];

const rooms: RoomSummary[] = [
  { slug: 'budget', title: 'Is the budget safe?', owner: 'money', participants: ['money'], mode: 'normal', status: 'open', opened: '2023-11-14' },
  { slug: 'old', title: 'Old retro', owner: 'money', participants: ['money'], mode: 'normal', status: 'closed', opened: '2023-01-01' },
];

type Props = React.ComponentProps<typeof ChatNavigator>;

/** The navigator is controlled for scope, query, filter and the sliders; this wrapper owns them, as ChatPanel does. */
function Wrapped({ initialScope = 'chats', initialFilters = true, ...over }: Partial<Props> & { initialScope?: NavScope; initialFilters?: boolean }) {
  const [scope, setScope] = useState<NavScope>(initialScope);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Props['filter']>('all');
  const [filtersOpen, setFiltersOpen] = useState(initialFilters);
  const props: Props = {
    projects, archivedCount: 0, filter, onFilterChange: setFilter, query, onQueryChange: setQuery, now: NOW,
    expandedProjectIds: new Set(['designer', 'writer', 'p1', 'p2']), onToggleProject: vi.fn(), onSelectChat: vi.fn(),
    onNewChat: vi.fn(), onNewProjectChat: vi.fn(), onNewProject: vi.fn(), onCollapse: vi.fn(), detail: 'standard',
    onOpenViewMenu: vi.fn(), openChatKeys: [], activeGroupExpanded: true, onToggleActiveGroup: vi.fn(),
    rooms, onSelectRoom: vi.fn(), onNewRoom: vi.fn(),
    scope, onScopeChange: setScope, filtersOpen, onToggleFilters: () => setFiltersOpen((v) => !v),
    ...over,
  };
  return <ChatNavigator {...props} />;
}

const tab = (name: RegExp | string) => screen.getByRole('tab', { name });
const pressed = (name: string) => screen.getAllByRole('button', { name: new RegExp(`^${name}(?![a-z])`) })[0];

describe('scope tabs', () => {
  it('shows Chats / Agents / Rooms / Workspaces as tabs with their counts, one selected', () => {
    render(<Wrapped />);
    const list = screen.getByRole('tablist', { name: 'Scope' });
    const tabs = within(list).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent?.replace(/\d+/, ''))).toEqual(['Chats', 'Agents', 'Rooms', 'Workspaces']);
    expect(tab(/Chats/).textContent).toContain('6');
    expect(tab(/Agents/).textContent).toContain('2');
    expect(tab(/Rooms/).textContent).toContain('2');
    expect(tab(/Workspaces/).textContent).toContain('2');
    expect(tabs.filter((t) => t.getAttribute('aria-selected') === 'true')).toHaveLength(1);
    expect(tab(/Chats/).getAttribute('aria-selected')).toBe('true');
  });

  it('a tab click asks for that scope and the panel below is its tabpanel', () => {
    const onScopeChange = vi.fn();
    render(<Wrapped onScopeChange={onScopeChange} />);
    fireEvent.click(tab(/Agents/));
    expect(onScopeChange).toHaveBeenCalledWith('agents');
    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe(tab(/Chats/).id);
  });

  it('Chats shows the Active group and the chat rows, with no project bands, agents section or rooms', () => {
    render(<Wrapped />);
    expect(screen.getByRole('group', { name: 'Active chats' })).toBeTruthy();
    expect(screen.getAllByText('Logo ideas').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Old notes')).toHaveLength(1);
    expect(document.querySelector('[data-testid="project-band"]')).toBeNull();
    expect(screen.queryByTestId('agents-section')).toBeNull();
    expect(screen.queryByTestId('rooms-section')).toBeNull();
  });

  it('Agents lists Chief as a group with ALL its chats, the active one included (the Chats tab alone pins it in the Chief row)', () => {
    const chief: NavProject = {
      id: 'general-manager', name: 'Chief', kind: 'agent',
      chats: [
        chat({ key: 'general/gm-old', projectId: 'general', title: 'Older fleet check', agent: 'general-manager', updatedAt: NOW - 3 * HOUR }),
        chat({ key: 'general/gm-new', projectId: 'general', title: 'Morning brief', agent: 'general-manager', updatedAt: NOW - HOUR }),
      ],
    };
    render(<Wrapped initialScope="agents" projects={[chief, ...projects]} expandedProjectIds={new Set(['general-manager'])} onAskManager={vi.fn()} />);
    const group = document.querySelector('[data-project-id="general-manager"]') as HTMLElement;
    expect(within(screen.getByTestId('agents-section')).getByText('Chief')).toBeTruthy();
    expect(within(group).getByText('Morning brief')).toBeTruthy();
    expect(within(group).getByText('Older fleet check')).toBeTruthy();
    expect(screen.queryByTestId('manager-row')).toBeNull();
  });

  it('Agents shows the agent groups only', () => {
    render(<Wrapped initialScope="agents" />);
    const section = screen.getByTestId('agents-section');
    expect(within(section).getByText('Designer')).toBeTruthy();
    expect(within(section).getByText('Writer')).toBeTruthy();
    expect(screen.queryByText('Alpha')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Active chats' })).toBeNull();
    expect(screen.queryByTestId('rooms-section')).toBeNull();
  });

  it('Rooms shows the rooms group only', () => {
    render(<Wrapped initialScope="rooms" />);
    expect(within(screen.getByTestId('rooms-section')).getByText('Is the budget safe?')).toBeTruthy();
    expect(screen.queryByTestId('agents-section')).toBeNull();
    expect(screen.queryByText('Alpha')).toBeNull();
  });

  it('Workspaces shows the workspace groups and the Quiet projects fold, not agents', () => {
    render(<Wrapped initialScope="workspaces" onToggleQuietOpen={vi.fn()} />);
    expect(document.querySelector('[data-project-id="p1"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Quiet projects/ })).toBeTruthy();
    expect(screen.queryByTestId('agents-section')).toBeNull();
    expect(screen.queryByTestId('rooms-section')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Active chats' })).toBeNull();
  });

  it('arrow keys move the selection between tabs (roving tabindex), Home and End jump', () => {
    render(<Wrapped />);
    expect(tab(/Chats/).getAttribute('tabindex')).toBe('0');
    expect(tab(/Agents/).getAttribute('tabindex')).toBe('-1');
    fireEvent.keyDown(tab(/Chats/), { key: 'ArrowRight' });
    expect(tab(/Agents/).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tab(/Agents/), { key: 'End' });
    expect(tab(/Workspaces/).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tab(/Workspaces/), { key: 'ArrowRight' });
    expect(tab(/Chats/).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tab(/Chats/), { key: 'ArrowLeft' });
    expect(tab(/Workspaces/).getAttribute('aria-selected')).toBe('true');
  });

  it('every tab is a 44px target on a coarse pointer', () => {
    render(<Wrapped />);
    for (const t of screen.getAllByRole('tab')) expect(t.className).toContain('coarse:min-h-11');
  });
});

describe('one search box per tab', () => {
  it.each([
    ['chats', 'Search chats'],
    ['agents', 'Search agents'],
    ['rooms', 'Search rooms'],
    ['workspaces', 'Search workspaces'],
  ] as const)('%s has the placeholder %s', (scope, text) => {
    render(<Wrapped initialScope={scope} />);
    expect(screen.getByRole('textbox', { name: text }).getAttribute('placeholder')).toBe(text);
  });

  it('the Rooms tab search narrows rooms by title', () => {
    render(<Wrapped initialScope="rooms" />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'budget' } });
    expect(screen.getByText('Is the budget safe?')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'zzz' } });
    expect(screen.queryByText('Is the budget safe?')).toBeNull();
  });

  it('the Agents tab search narrows agents by name, even one with no chats', () => {
    const lonely: NavProject = { id: 'lonely', name: 'Lonely agent', kind: 'agent', chats: [] };
    render(<Wrapped initialScope="agents" projects={[...projects, lonely]} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'lonely' } });
    const section = screen.getByTestId('agents-section');
    expect(within(section).getByText('Lonely agent')).toBeTruthy();
    expect(within(section).queryByText('Designer')).toBeNull();
  });

  it('each tab remembers its own search text', () => {
    render(<Wrapped />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'redesign' } });
    fireEvent.click(tab(/Rooms/));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'retro' } });
    fireEvent.click(tab(/Chats/));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('redesign');
    fireEvent.click(tab(/Rooms/));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('retro');
  });

  it('the full-text "In messages" section stays on the Chats tab only', () => {
    const { unmount } = render(<Wrapped initialScope="rooms" />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'budget' } });
    expect(screen.queryByRole('heading', { name: 'In messages' })).toBeNull();
    unmount();
    render(<Wrapped initialScope="chats" />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'redesign' } });
    expect(screen.getByRole('heading', { name: 'In messages' })).toBeTruthy();
  });
});

describe('Needs me', () => {
  it('is on every tab and shows how many things need you on that tab', () => {
    render(<Wrapped />);
    expect(pressed('Needs me').textContent).toContain('2');
    fireEvent.click(tab(/Agents/));
    expect(pressed('Needs me').textContent).toContain('1');
    fireEvent.click(tab(/Rooms/));
    expect(pressed('Needs me').textContent).toContain('0');
    fireEvent.click(tab(/Workspaces/));
    expect(pressed('Needs me').textContent).toContain('1');
  });

  it('on Chats keeps only chats with unread, in the Active group and the list', () => {
    render(<Wrapped />);
    fireEvent.click(pressed('Needs me'));
    expect(pressed('Needs me').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByText('Logo ideas').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Dedupe chat stores').length).toBeGreaterThan(0);
    expect(screen.queryByText('Poster')).toBeNull();
    expect(screen.queryByText('Chat redesign plan')).toBeNull();
  });

  it('on Agents keeps agents with a chat that needs you, and only that chat', () => {
    render(<Wrapped initialScope="agents" />);
    fireEvent.click(pressed('Needs me'));
    const section = screen.getByTestId('agents-section');
    expect(within(section).getByText('Designer')).toBeTruthy();
    expect(within(section).queryByText('Writer')).toBeNull();
  });

  it('on Rooms shows no room, and says so', () => {
    render(<Wrapped initialScope="rooms" />);
    fireEvent.click(pressed('Needs me'));
    expect(screen.queryByText('Is the budget safe?')).toBeNull();
  });

  it('stays on when you change tab', () => {
    render(<Wrapped />);
    fireEvent.click(pressed('Needs me'));
    fireEvent.click(tab(/Workspaces/));
    expect(pressed('Needs me').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-project-id="p2"]')).toBeNull();
  });
});

describe('state chips per tab', () => {
  const stateLabels = () => ['Running', 'Pinned', 'Archived', 'Paused', 'Open', 'Closed', 'Quiet 7d', 'Private', 'Hidden']
    .filter((l) => screen.queryAllByRole('button', { name: new RegExp(`^${l}`) }).some((b) => !b.closest('[data-testid="scope-recency"]') && !b.title));

  it.each([
    ['chats', ['Running', 'Pinned', 'Archived']],
    ['agents', ['Running', 'Paused']],
    ['rooms', ['Archived', 'Open', 'Closed']],
    ['workspaces', ['Quiet 7d', 'Private', 'Hidden']],
  ] as const)('%s has %j', (scope, labels) => {
    render(<Wrapped initialScope={scope} initialFilters={false} />);
    expect(stateLabels()).toEqual(labels);
  });

  it('Chats: Running keeps the existing filter wiring (onFilterChange), and Archived too', () => {
    const onFilterChange = vi.fn();
    render(<Wrapped onFilterChange={onFilterChange} />);
    fireEvent.click(pressed('Running'));
    expect(onFilterChange).toHaveBeenLastCalledWith('running');
    fireEvent.click(pressed('Pinned'));
    expect(onFilterChange).toHaveBeenLastCalledWith('pinned');
    fireEvent.click(pressed('Archived'));
    expect(onFilterChange).toHaveBeenLastCalledWith('archived');
  });

  it('Chats: a pressed state chip filters the list', () => {
    render(<Wrapped />);
    fireEvent.click(pressed('Pinned'));
    expect(screen.getAllByText('Dedupe chat stores').length).toBeGreaterThan(0);
    expect(screen.queryByText('Chat redesign plan')).toBeNull();
  });

  it('Agents: Paused keeps the agents the wake state calls paused', () => {
    render(<Wrapped initialScope="agents" pausedAgentIds={new Set(['writer'])} />);
    fireEvent.click(pressed('Paused'));
    const section = screen.getByTestId('agents-section');
    expect(within(section).getByText('Writer')).toBeTruthy();
    expect(within(section).queryByText('Designer')).toBeNull();
  });

  it('Rooms: Closed shows the closed rooms without a second click', () => {
    render(<Wrapped initialScope="rooms" />);
    fireEvent.click(pressed('Closed'));
    expect(screen.getByText('Old retro')).toBeTruthy();
    expect(screen.queryByText('Is the budget safe?')).toBeNull();
    fireEvent.click(pressed('Open'));
    expect(screen.getByText('Is the budget safe?')).toBeTruthy();
    expect(screen.queryByText('Old retro')).toBeNull();
  });

  it('Workspaces: Quiet 7d lists the quiet workspaces, Private the private ones', () => {
    render(<Wrapped initialScope="workspaces" initialFilters={false} privateProjectIds={new Set(['p1'])} />);
    fireEvent.click(pressed('Quiet 7d'));
    expect(document.querySelector('[data-project-id="p2"]')).toBeTruthy();
    expect(document.querySelector('[data-project-id="p1"]')).toBeNull();
    fireEvent.click(pressed('Private'));
    expect(document.querySelector('[data-project-id="p1"]')).toBeTruthy();
    expect(document.querySelector('[data-project-id="p2"]')).toBeNull();
  });

  it('Workspaces: a hidden workspace is listed only under the Hidden chip, and is not counted on the tab', () => {
    render(<Wrapped initialScope="workspaces" initialFilters={false} hiddenProjectIds={new Set(['p2'])} quietOpen onToggleQuietOpen={vi.fn()} />);
    expect(document.querySelector('[data-project-id="p1"]')).toBeTruthy();
    expect(document.querySelector('[data-project-id="p2"]')).toBeNull();
    expect(tab(/Workspaces/).textContent).toContain('1');
    fireEvent.click(pressed('Hidden'));
    expect(document.querySelector('[data-project-id="p2"]')).toBeTruthy();
    expect(document.querySelector('[data-project-id="p1"]')).toBeNull();
  });

  it('Workspaces: hiding is a workspace flag -- the Agents tab and the Chats tab still list everything', () => {
    render(<Wrapped initialScope="agents" hiddenProjectIds={new Set(['p2', 'designer'])} />);
    expect(within(screen.getByTestId('agents-section')).getByText('Designer')).toBeTruthy();
    cleanup();
    render(<Wrapped initialScope="chats" hiddenProjectIds={new Set(['p2'])} />);
    expect(screen.getAllByText('Old notes').length).toBeGreaterThan(0);
  });

  it('Workspaces: a pinned workspace is listed first', () => {
    const ids = () => [...document.querySelectorAll('[data-project-id]')].map((el) => el.getAttribute('data-project-id'));
    render(<Wrapped initialScope="workspaces" quietOpen onToggleQuietOpen={vi.fn()} />);
    const before = ids();
    expect(before.indexOf('p1')).toBeLessThan(before.indexOf('p2'));
    cleanup();
    render(<Wrapped initialScope="workspaces" pinnedProjectIds={new Set(['p2'])} quietOpen onToggleQuietOpen={vi.fn()} />);
    const after = ids();
    expect(after.indexOf('p2')).toBeLessThan(after.indexOf('p1'));
  });

  it('Rooms: an archived room is listed only under the Archived chip', () => {
    const withArchived: RoomSummary[] = [...rooms, { slug: 'gone', title: 'Shelved plan', owner: 'money', participants: ['money'], mode: 'normal', status: 'closed', opened: '2023-02-01', archived: true }];
    render(<Wrapped initialScope="rooms" initialFilters={false} rooms={withArchived} />);
    fireEvent.click(pressed('Closed'));
    expect(screen.getByText('Old retro')).toBeTruthy();
    expect(screen.queryByText('Shelved plan')).toBeNull();
    fireEvent.click(pressed('Archived'));
    expect(screen.getByText('Shelved plan')).toBeTruthy();
    expect(screen.queryByText('Old retro')).toBeNull();
    expect(screen.queryByText('Is the budget safe?')).toBeNull();
  });

  it('switching tab clears the state chip', () => {
    render(<Wrapped initialScope="agents" />);
    fireEvent.click(pressed('Running'));
    fireEvent.click(tab(/Chats/));
    expect(pressed('Running').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('Harness and Recency chips behind the sliders button', () => {
  it('are shown when the sliders are open (desktop default) and hidden when closed (phone default)', () => {
    const { unmount } = render(<Wrapped initialFilters />);
    expect(screen.getByRole('group', { name: 'Harness' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Recency' })).toBeTruthy();
    for (const l of ['Pi', 'Claude Code', 'Terminal', 'Today', 'This week']) expect(pressed(l)).toBeTruthy();
    unmount();
    render(<Wrapped initialFilters={false} />);
    expect(screen.queryByRole('group', { name: 'Harness' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Recency' })).toBeNull();
  });

  it('the sliders button toggles them and says what it does', () => {
    const onToggleFilters = vi.fn();
    render(<Wrapped initialFilters={false} onToggleFilters={onToggleFilters} />);
    const button = screen.getByRole('button', { name: 'Show harness and recency filters' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(onToggleFilters).toHaveBeenCalledTimes(1);
  });

  it('the button is a 44px target on a coarse pointer', () => {
    render(<Wrapped initialFilters={false} />);
    expect(screen.getByRole('button', { name: /harness and recency filters/ }).className).toContain('touch-compact');
  });

  it('a closed sliders button still counts the chips that are active', () => {
    render(<Wrapped />);
    fireEvent.click(pressed('Pi'));
    fireEvent.click(screen.getByRole('button', { name: 'Hide harness and recency filters' }));
    expect(screen.getByRole('button', { name: /Show harness and recency filters/ }).textContent).toContain('1');
  });

  it('Harness filters chats; Agents and Rooms have no harness row', () => {
    render(<Wrapped />);
    fireEvent.click(pressed('Claude Code'));
    expect(screen.getAllByText('Dedupe chat stores').length).toBeGreaterThan(0);
    expect(screen.queryByText('Chat redesign plan')).toBeNull();
    fireEvent.click(tab(/Agents/));
    expect(screen.queryByRole('group', { name: 'Harness' })).toBeNull();
    fireEvent.click(tab(/Rooms/));
    expect(screen.queryByRole('group', { name: 'Harness' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Recency' })).toBeTruthy();
  });

  it('Recency Quiet 7d keeps the old chats; Rooms has no Quiet chip', () => {
    render(<Wrapped />);
    fireEvent.click(pressed('Quiet 7d'));
    expect(screen.getAllByText('Old notes').length).toBeGreaterThan(0);
    expect(screen.queryByText('Chat redesign plan')).toBeNull();
    fireEvent.click(tab(/Rooms/));
    expect(within(screen.getByRole('group', { name: 'Recency' })).queryByRole('button', { name: /Quiet 7d/ })).toBeNull();
  });
});

describe('what stayed', () => {
  it('the footer Archived toggle still shows archived chats (and moves to Chats)', () => {
    const onFilterChange = vi.fn();
    render(<Wrapped initialScope="workspaces" archivedCount={3} onFilterChange={onFilterChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Archived\s*3/ }));
    expect(onFilterChange).toHaveBeenLastCalledWith('archived');
    expect(tab(/Chats/).getAttribute('aria-selected')).toBe('true');
  });

  it('the Chats-tab list groups rows under Today / This week / Earlier', () => {
    render(<Wrapped />);
    const list = screen.getByRole('tabpanel');
    expect(within(list).getByRole('heading', { name: 'Today' })).toBeTruthy();
    expect(within(list).getByRole('heading', { name: 'This week' })).toBeTruthy();
    expect(within(list).getByRole('heading', { name: 'Earlier' })).toBeTruthy();
  });
});

describe('Ctrl+K project reveal', () => {
  it('asks for the tab that holds the project: Agents for an agent, Workspaces for a workspace', () => {
    const onScopeChange = vi.fn();
    const { unmount } = render(<Wrapped onScopeChange={onScopeChange} revealRequest={{ projectId: 'designer', nonce: 1 }} />);
    expect(onScopeChange).toHaveBeenLastCalledWith('agents');
    unmount();
    render(<Wrapped onScopeChange={onScopeChange} revealRequest={{ projectId: 'p2', nonce: 1 }} />);
    expect(onScopeChange).toHaveBeenLastCalledWith('workspaces');
  });
});

describe('"..." menu buttons', () => {
  it('an Agent group band and a Workspace group band each carry one, and it reports that group and its button', () => {
    const onMenuProject = vi.fn();
    const { unmount } = render(<Wrapped initialScope="agents" onMenuProject={onMenuProject} />);
    const button = screen.getByRole('button', { name: 'Actions for Designer' });
    expect(screen.getByRole('button', { name: 'Actions for Writer' })).toBeTruthy();
    fireEvent.click(button);
    expect(onMenuProject).toHaveBeenCalledWith(expect.objectContaining({ id: 'designer', kind: 'agent' }), button);
    unmount();
    render(<Wrapped initialScope="workspaces" onMenuProject={onMenuProject} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Alpha' }));
    expect(onMenuProject).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'p1', kind: 'workspace' }), expect.any(HTMLElement));
  });

  it('a General group (Chief, General) never gets one, and without a handler no band has one', () => {
    const general: NavProject = { id: 'general', name: 'General', kind: 'general', chats: [chat({ key: 'general/g1', projectId: 'general', title: 'Hi' })] };
    render(<Wrapped initialScope="workspaces" projects={[general, alpha]} onMenuProject={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Actions for General' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Actions for Alpha' })).toBeTruthy();
    cleanup();
    render(<Wrapped initialScope="workspaces" />);
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
  });

  it('a Room row carries one, beside (not inside) the row button', () => {
    const onMenuRoom = vi.fn();
    render(<Wrapped initialScope="rooms" onMenuRoom={onMenuRoom} />);
    const button = screen.getByRole('button', { name: 'Actions for Is the budget safe?' });
    expect(button.closest('button:not([aria-label^="Actions for"])')).toBeNull();
    fireEvent.click(button);
    expect(onMenuRoom).toHaveBeenCalledWith(expect.objectContaining({ slug: 'budget' }), button);
  });

  it('on a finger the buttons are 44px (the touch classes are on them)', () => {
    render(<Wrapped initialScope="agents" onMenuProject={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Actions for Designer' }).className).toContain('coarse:min-h-11');
  });

  it('Rooms: trashed rooms sit in a Recently deleted fold with Restore', () => {
    const onRestoreRoom = vi.fn();
    render(<Wrapped initialScope="rooms" trashedRooms={[{ name: 'gone__2026-11-18_101500', slug: 'gone', title: 'Gone' }]} onRestoreRoom={onRestoreRoom} />);
    fireEvent.click(screen.getByRole('button', { name: /Recently deleted/ }));
    fireEvent.click(screen.getByRole('button', { name: /Restore gone__2026-11-18_101500/ }));
    expect(onRestoreRoom).toHaveBeenCalledWith('gone__2026-11-18_101500');
  });

  it('Needs me says what it counts, and shows the slot line (tasks and threads) on every tab only while it is ON', () => {
    render(<Wrapped needsYouLine={<p>10 tasks and threads need you</p>} />);
    expect(pressed('Needs me').getAttribute('title')).toBe('Unread chats and agent questions');
    expect(screen.queryByText(/need you/)).toBeNull();
    for (const t of [/Chats/, /Agents/, /Rooms/, /Workspaces/]) {
      fireEvent.click(tab(t));
      if (pressed('Needs me').getAttribute('aria-pressed') === 'false') fireEvent.click(pressed('Needs me'));
      expect(screen.getByText('10 tasks and threads need you')).toBeTruthy();
    }
    fireEvent.click(pressed('Needs me'));
    expect(screen.queryByText(/need you/)).toBeNull();
  });
});

describe('the agent bands\' wake buttons', () => {
  it('read each agent\'s state from agentWakes; an agent not in it has none; a click reports slug and state', () => {
    const onAgentWake = vi.fn();
    render(<Wrapped initialScope="agents" agentWakes={new Map([['designer', 'paused' as const]])} onAgentWake={onAgentWake} />);
    const states = screen.getAllByTestId('agent-wake').map((b) => [b.closest('[data-project-id]')!.getAttribute('data-project-id'), b.getAttribute('data-wake')]);
    expect(states).toEqual([['designer', 'paused'], ['writer', 'none']]);
    fireEvent.click(screen.getByRole('button', { name: 'Play wake-ups of Designer' }));
    expect(onAgentWake).toHaveBeenCalledWith('designer', 'paused');
  });

  it('no wake button on any band while the wake list has not loaded', () => {
    render(<Wrapped initialScope="agents" onAgentWake={vi.fn()} />);
    expect(screen.queryByTestId('agent-wake')).toBeNull();
  });
});
