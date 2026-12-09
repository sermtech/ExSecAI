// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, createEvent, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CommandPalette from './CommandPalette';
import type { ChatProject, ChatProjectChat } from '../lib/api/chat-projects';
import { installMatchMedia, installResizeObserver } from '../test-utils/chat-surface-fixtures';

// The palette's other groups, kept small: the point here is the Chats and
// Projects groups and how they rank against everything else.
vi.mock('../hooks/useTasks', () => ({ useTasks: () => ({ data: [] }) }));
const extra = vi.hoisted(() => ({
  agents: [] as { name: string; role: string }[],
  hidden: [] as string[],
  fast: { enabled: false, toggle: vi.fn() },
}));
vi.mock('../hooks/useAgents', () => ({
  useAgents: () => ({ data: [{ name: 'nautilus-agent', role: 'An agent whose name contains uni' }, ...extra.agents] }),
}));
vi.mock('../hooks/useSkills', () => ({ useSkills: () => ({ data: [] }) }));
vi.mock('../hooks/useSettings', () => ({ useSettings: () => ({ data: { hidden_pages: extra.hidden } }) }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useFastMode', () => ({
  useFastMode: () => ({ enabled: extra.fast.enabled, toggle: extra.fast.toggle, isPending: false }),
}));

const prompts = vi.hoisted(() => ({ list: [] as unknown[], run: vi.fn() }));
vi.mock('../hooks/usePrompts', () => ({ usePrompts: () => ({ data: prompts.list }) }));
vi.mock('../hooks/useRunPrompt', () => ({ useRunPrompt: () => prompts.run }));

const favs = vi.hoisted(() => ({ list: [] as unknown[], launch: vi.fn() }));
vi.mock('../hooks/useFavorites', () => ({ useFavorites: () => ({ data: favs.list }) }));
vi.mock('../hooks/useLaunchFavorite', () => ({ useLaunchFavorite: () => favs.launch }));

const chatOpen = vi.hoisted(() => ({ openChatInPanel: vi.fn(), openProjectInPanel: vi.fn(), openAmbient: vi.fn(), openNewChat: vi.fn(), openManagerChat: vi.fn() }));
vi.mock('../lib/chat-open', async (orig) => ({
  ...(await orig<typeof import('../lib/chat-open')>()),
  openChatInPanel: chatOpen.openChatInPanel,
  openProjectInPanel: chatOpen.openProjectInPanel,
  openAmbient: chatOpen.openAmbient,
  openNewChat: chatOpen.openNewChat,
  openManagerChat: chatOpen.openManagerChat,
}));

const NOW = Date.parse('2026-10-01T12:00:00Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
function row(id: string, title: string | null, msAgo: number, extra: Partial<ChatProjectChat> = {}): ChatProjectChat {
  return {
    id, title, backend: 'pi', updatedAt: iso(msAgo), pinned: false, archived: false,
    preview: null, parentChatId: null, model: null, agent: null, messageCount: null, costUsd: null, ...extra,
  };
}
const projects: ChatProject[] = [
  { id: 'general', name: 'General', directory: '', kind: 'general', terminals: [], chats: [
    row('g1', 'Morning', 60_000),
  ] },
  { id: 'ws-doc', name: 'doctoral-master', directory: 'E:/doc', kind: 'workspace', terminals: [], chats: [
    row('c-uni', 'UNI follow-up', 3 * 86_400_000),
    row('c-th', 'Thesis outline', 10_000),
    row('c-arch', 'UNI archived', 1_000, { archived: true }),
  ] },
  { id: 'ws-other', name: 'other', directory: 'E:/o', kind: 'workspace', terminals: [], chats: [
    row('c-o', 'Grocery list', 2 * 86_400_000),
  ] },
];
vi.mock('../lib/api/chat-projects', async (orig) => ({
  ...(await orig<typeof import('../lib/api/chat-projects')>()),
  fetchChatProjects: async () => ({ projects }),
}));

// Message search (item K): the palette asks the server for message hits from 3 characters.
const msgSearch = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../lib/api/chat-search', async (orig) => ({
  ...(await orig<typeof import('../lib/api/chat-search')>()),
  fetchChatSearch: msgSearch.fetch,
}));

const transport = { phoenixOn: false, onPhoenix: vi.fn(), recording: false, onRecord: vi.fn() };

function setup(opts: { initialQuery?: string } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const onAddRecent = vi.fn();
  const onOpenCheatSheet = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <CommandPalette
          isOpen
          onClose={onClose}
          recentItems={[]}
          onAddRecent={onAddRecent}
          initialQuery={opts.initialQuery}
          transport={transport}
          onOpenCheatSheet={onOpenCheatSheet}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { onClose, onAddRecent, onOpenCheatSheet };
}

const input = () => screen.getByRole('combobox');
const group = (heading: string) => screen.getByRole('group', { name: heading });
const selected = () => document.querySelector('[cmdk-item][data-selected="true"]') as HTMLElement | null;
async function chatsLoaded() {
  await screen.findByRole('group', { name: 'Chats' });
}

beforeEach(() => {
  installMatchMedia(false);
  installResizeObserver();
  Element.prototype.scrollIntoView = () => {};
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  msgSearch.fetch.mockResolvedValue([]);
  favs.list = [];
  prompts.list = [];
  extra.agents = [];
  extra.hidden = [];
  extra.fast.enabled = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('CommandPalette: chats and projects (2026-10-01)', () => {
  it('an empty query lists recent chats first, newest first, each as "Project / Title" with its age', async () => {
    setup();
    await chatsLoaded();
    const items = within(group('Chats')).getAllByRole('option');
    expect(items.map((el) => el.textContent)).toEqual([
      expect.stringContaining('doctoral-master / Thesis outline'),
      expect.stringContaining('General / Morning'),
      expect.stringContaining('other / Grocery list'),
      expect.stringContaining('doctoral-master / UNI follow-up'),
    ]);
    expect(items[1].textContent).toContain('1m');
    // The Chats group comes first, so Ctrl+K then Enter returns to the last chat.
    expect(selected()?.textContent).toContain('Thesis outline');
  });

  it('never offers an archived chat', async () => {
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'uni' } });
    expect(screen.queryByText(/UNI archived/)).toBeNull();
  });

  it('"doct uni" lands on the UNI chat, above an agent that merely contains "uni"', async () => {
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'doct uni' } });
    expect(within(group('Chats')).getAllByRole('option').map((el) => el.textContent)).toEqual([
      expect.stringContaining('doctoral-master / UNI follow-up'),
    ]);
    expect(selected()?.textContent).toContain('UNI follow-up');
  });

  it('Enter on a chat opens it in the chat panel and closes the palette', async () => {
    const { onClose } = setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'doct uni' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(chatOpen.openChatInPanel).toHaveBeenCalledWith('ws-doc/c-uni');
    expect(onClose).toHaveBeenCalled();
  });

  it('arrow keys still move through the new groups', async () => {
    setup();
    await chatsLoaded();
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(selected()?.textContent).toContain('Morning');
  });

  it('a query naming a project offers the project, which opens the navigator on it', async () => {
    const { onClose } = setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'doctoral' } });
    const proj = within(group('Projects')).getByRole('option');
    expect(proj.textContent).toContain('doctoral-master');
    act(() => { fireEvent.click(proj); });
    expect(chatOpen.openProjectInPanel).toHaveBeenCalledWith('ws-doc');
    expect(onClose).toHaveBeenCalled();
  });

  it('an empty query shows no Projects group', async () => {
    setup();
    await chatsLoaded();
    expect(screen.queryByRole('group', { name: 'Projects' })).toBeNull();
  });
});

describe('CommandPalette: favorites group', () => {
  const alpha = { id: 'fav-a', type: 'page', ref: '/schedule', label: 'Alpha shortcut', order: 0, addedAt: 1, group: 'Daily' };
  const beta = { id: 'fav-b', type: 'url', ref: 'https://example.com', label: 'Beta link', order: 1, addedAt: 2 };

  it('lists every favorite under a Favorites heading', async () => {
    favs.list = [alpha, beta];
    setup();
    await chatsLoaded();
    const items = within(group('Favorites')).getAllByRole('option');
    expect(items.map((el) => el.textContent)).toEqual([
      expect.stringContaining('Alpha shortcut'),
      expect.stringContaining('Beta link'),
    ]);
    expect(items[0].textContent).toContain('Daily');
  });

  it('selecting a favorite launches it and closes the palette', async () => {
    favs.list = [alpha, beta];
    const { onClose } = setup();
    await chatsLoaded();
    act(() => { fireEvent.click(within(group('Favorites')).getByText('Beta link')); });
    expect(favs.launch).toHaveBeenCalledWith(beta);
    expect(onClose).toHaveBeenCalled();
  });

  it('typing the path or group name finds the favorite', async () => {
    favs.list = [alpha, beta];
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'schedule' } });
    expect(within(group('Favorites')).getAllByRole('option')).toHaveLength(1);
    fireEvent.change(input(), { target: { value: 'daily' } });
    expect(within(group('Favorites')).getByText('Alpha shortcut')).toBeTruthy();
  });

  it('shows no Favorites heading when there are none', async () => {
    setup();
    await chatsLoaded();
    expect(screen.queryByRole('group', { name: 'Favorites' })).toBeNull();
  });
});

describe('CommandPalette: prompts group (2026-10-17)', () => {
  const prompt = (id: string, title: string, lastUsedAt: string | undefined, variables: string[] = [], tags: string[] = []) => ({
    id, title, text: `${title} text`, folder: 'Work', tags, variables, lastUsedAt,
    createdAt: iso(10 * 86_400_000), updatedAt: iso(10 * 86_400_000),
  });
  const standup = prompt('p-standup', 'Daily standup', iso(60_000));
  const reply = prompt('p-reply', 'Reply to sender', iso(120_000), ['who', 'tone']);
  const old = Array.from({ length: 8 }, (_, i) => prompt(`p-old${i}`, `Old recipe ${i}`, iso((i + 5) * 86_400_000)));
  const never = prompt('p-never', 'Quarterly nautical review', undefined, [], ['finance']);

  it('an empty query lists the most recently used prompts right under Chats, and Enter still opens the last chat', async () => {
    prompts.list = [never, ...old, reply, standup];
    setup();
    await chatsLoaded();
    const groups = [...document.querySelectorAll('[cmdk-group-heading]')].map((h) => h.textContent);
    expect(groups.indexOf('Prompts')).toBe(groups.indexOf('Chats') + 1);
    const items = within(group('Prompts')).getAllByRole('option').map((el) => el.textContent);
    expect(items[0]).toContain('Daily standup');
    expect(items[1]).toContain('Reply to sender');
    expect(items).toHaveLength(6);
    expect(selected()?.textContent).toContain('Thesis outline');
  });

  it('a query finds ANY prompt, by title or tag, and ranks it above pages, tasks and agents', async () => {
    prompts.list = [never, ...old, reply, standup];
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'nautical' } });
    expect(within(group('Prompts')).getByText('Quarterly nautical review')).toBeTruthy();
    // "uni" agent exists too (nautilus-agent); the prompt wins once no chat matches.
    expect(selected()?.textContent).toContain('Quarterly nautical review');
    fireEvent.change(input(), { target: { value: 'finance' } });
    expect(within(group('Prompts')).getByText('Quarterly nautical review')).toBeTruthy();
  });

  it('a matching prompt sits above the Favorites group even when the favorite matches better', async () => {
    // "wkdg" is an exact favorite label (cmdk ~0.89) but only a fuzzy hit on the
    // prompt title (~0.03). cmdk does not re-sort groups, so the prompt leads by position.
    prompts.list = [prompt('p-wd', 'Weekly digest', undefined)];
    favs.list = [{ id: 'fav-wd', type: 'page', ref: '/analytics', label: 'WKDG', order: 0, addedAt: 1 }];
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'wkdg' } });
    expect(within(group('Favorites')).getByText('WKDG')).toBeTruthy();
    expect(selected()?.textContent).toContain('Weekly digest');
  });

  it('a query never matches a prompt through its id', async () => {
    prompts.list = [prompt('deadbeef-1234', 'Weekly digest', undefined)];
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'deadbeef' } });
    expect(screen.queryByRole('group', { name: 'Prompts' })).toBeNull();
  });

  it('Enter on a prompt without variables runs it in chat and closes the palette', async () => {
    prompts.list = [standup];
    const { onClose } = setup();
    await chatsLoaded();
    act(() => { fireEvent.click(within(group('Prompts')).getByText('Daily standup')); });
    expect(prompts.run).toHaveBeenCalledWith(standup);
    expect(onClose).toHaveBeenCalled();
  });

  it('a prompt with {{variables}} asks for them first, then runs with the values', async () => {
    prompts.list = [reply];
    const { onClose } = setup();
    await chatsLoaded();
    act(() => { fireEvent.click(within(group('Prompts')).getByText('Reply to sender')); });
    expect(prompts.run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('who'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText('tone'), { target: { value: 'warm' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(prompts.run).toHaveBeenCalledWith(reply, { who: 'Ana', tone: 'warm' });
    expect(onClose).toHaveBeenCalled();
  });

  it('Enter inside the fill form submits the form, not a palette item', async () => {
    prompts.list = [reply];
    setup();
    await chatsLoaded();
    act(() => { fireEvent.click(within(group('Prompts')).getByText('Reply to sender')); });
    const who = screen.getByLabelText('who');
    // cmdk's root calls preventDefault on Enter, which would cancel the form's native submit.
    const enter = createEvent.keyDown(who, { key: 'Enter' });
    fireEvent(who, enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(chatOpen.openChatInPanel).not.toHaveBeenCalled();
  });

  it('Escape in the fill form goes back to the list instead of closing the palette', async () => {
    prompts.list = [reply];
    const { onClose } = setup();
    await chatsLoaded();
    act(() => { fireEvent.click(within(group('Prompts')).getByText('Reply to sender')); });
    fireEvent.keyDown(screen.getByLabelText('who'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('who')).toBeNull();
    expect(group('Prompts')).toBeTruthy();
  });

  it('a PINNED prompt with variables opens the same fill form instead of launching blind', async () => {
    prompts.list = [reply];
    favs.list = [{ id: 'fav-r', type: 'prompt', ref: 'p-reply', label: 'Reply pin', order: 0, addedAt: 1 }];
    setup();
    await chatsLoaded();
    act(() => { fireEvent.click(within(group('Favorites')).getByText('Reply pin')); });
    expect(favs.launch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('who')).toBeTruthy();
  });

  it('shows no Prompts heading when there are none', async () => {
    setup();
    await chatsLoaded();
    expect(screen.queryByRole('group', { name: 'Prompts' })).toBeNull();
  });
});

describe('CommandPalette: calm fixes (2026-10-27)', () => {
  it('opens with the query it was handed, e.g. from /more (SHELL-09)', async () => {
    setup({ initialQuery: 'task' });
    expect(((await screen.findByRole('combobox')) as HTMLInputElement).value).toBe('task');
  });

  it('toggles fast mode (SHELL-10)', async () => {
    const { onClose } = setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'fast mode' } });
    fireEvent.click(screen.getByRole('option', { name: /Turn fast mode on/ }));
    expect(extra.fast.toggle).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('starts Phoenix and a recording through the header keys\' own handlers (SHELL-10)', async () => {
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'phoenix' } });
    fireEvent.click(screen.getByRole('option', { name: /Hey Phoenix/ }));
    expect(transport.onPhoenix).toHaveBeenCalledTimes(1);
    cleanup();
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'recording' } });
    fireEvent.click(screen.getByRole('option', { name: /Start recording/ }));
    expect(transport.onRecord).toHaveBeenCalledTimes(1);
  });

  it('opens the skills marketplace (SHELL-10)', async () => {
    const { onAddRecent } = setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'marketplace' } });
    fireEvent.click(screen.getByRole('option', { name: /Skills marketplace/ }));
    expect(onAddRecent).toHaveBeenCalledWith(expect.objectContaining({ id: '/skills?tab=marketplace' }));
  });

  it('opens ambient mode through the chat panel intent (SHELL-10)', async () => {
    chatOpen.openAmbient.mockClear();
    const { onClose } = setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'ambient' } });
    fireEvent.click(screen.getByRole('option', { name: /Ambient mode/ }));
    expect(chatOpen.openAmbient).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('opens the General Manager chat through the chat panel intent', async () => {
    chatOpen.openManagerChat.mockClear();
    const { onClose } = setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'general manager' } });
    fireEvent.click(screen.getByRole('option', { name: /Chief/ }));
    expect(chatOpen.openManagerChat).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  // Item I: new chats from the palette, on a harness and in a project.
  describe('new chat actions (item I)', () => {
    const optionNames = () => within(group('Actions')).getAllByRole('option').map((o) => o.textContent);

    it('an empty query lists only the two General ones, not one per project', async () => {
      setup();
      await chatsLoaded();
      const names = optionNames();
      expect(names).toContain('New chat (Pi)');
      expect(names).toContain('New chat (Claude Code)');
      expect(names.some((n) => /chat in /.test(n ?? ''))).toBe(false);
    });

    it('New chat (Claude Code) starts a General chat on that harness and closes the palette', async () => {
      const { onClose } = setup();
      await chatsLoaded();
      fireEvent.click(screen.getByRole('option', { name: 'New chat (Claude Code)' }));
      expect(chatOpen.openNewChat).toHaveBeenCalledWith(undefined, { harness: 'claude-code' });
      expect(onClose).toHaveBeenCalled();
    });

    it('typing "new chat" lists a Pi and a Claude Code entry per workspace project', async () => {
      setup();
      await chatsLoaded();
      fireEvent.change(input(), { target: { value: 'new chat' } });
      const names = optionNames();
      expect(names).toContain('New Pi chat in doctoral-master');
      expect(names).toContain('New Claude Code chat in other');
    });

    it('is searchable by project name and harness, and opens the chat there', async () => {
      setup();
      await chatsLoaded();
      fireEvent.change(input(), { target: { value: 'claude doctoral' } });
      fireEvent.click(screen.getByRole('option', { name: 'New Claude Code chat in doctoral-master' }));
      expect(chatOpen.openNewChat).toHaveBeenCalledWith(undefined, { project: 'ws-doc', harness: 'claude-code' });
    });
  });

  it('the footer opens the keyboard shortcuts sheet (SHELL-10)', async () => {
    const { onOpenCheatSheet, onClose } = setup();
    await chatsLoaded();
    fireEvent.click(screen.getByRole('button', { name: /Keyboard shortcuts/ }));
    expect(onOpenCheatSheet).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('a page or action whose NAME matches outranks things that only mention it (SHELL-11)', async () => {
    extra.agents = [{ name: 'helper', role: 'Can switch to another agent' }];
    prompts.list = [{ id: 'p-v', title: 'Voice memo recap', text: '', folder: '', tags: [], variables: [], createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z' }];
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'voice' } });
    expect(selected()?.textContent).toContain('Voice diagnostics');
    fireEvent.change(input(), { target: { value: 'switch to' } });
    expect(selected()?.textContent).toMatch(/Switch to (Light|Dark)/);
  });

  it('a search finds a page hidden in Settings, dimmed and labelled (LIBB-32)', async () => {
    extra.hidden = ['/memory'];
    setup();
    await chatsLoaded();
    expect(within(group('Pages')).queryByText('Memory')).toBeNull();
    fireEvent.change(input(), { target: { value: 'memory' } });
    const row = within(group('Pages')).getByText('Memory').closest('[cmdk-item]') as HTMLElement;
    expect(row.textContent).toContain('Hidden in Settings');
  });
});


describe('CommandPalette: message hits in the Chats group (item K, 2026-10-29)', () => {
  const msgHit = (chatKey: string, projectName: string, title: string | null, snippet: string, archived = false) => ({
    chatKey, projectId: chatKey.split('/')[0], projectName, chatId: chatKey.split('/')[1], title,
    harness: 'pi', snippet, matchedAt: '2026-10-01T10:00:00.000Z', archived,
  });

  it('adds message hits after the title hits, deduped, and Enter opens one through openChatInPanel', async () => {
    msgSearch.fetch.mockResolvedValue([
      msgHit('ws-doc/c-uni', 'doctoral-master', 'UNI follow-up', 'already a title hit'),
      msgHit('ws-other/c-o', 'other', 'Grocery list', 'buy the zucchini soon'),
    ]);
    const { onClose } = setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'uni' } });
    const hitRow = await screen.findByText(/buy the zucchini soon/);
    const items = within(group('Chats')).getAllByRole('option');
    expect(items.map((el) => el.textContent)).toEqual([
      expect.stringContaining('doctoral-master / UNI follow-up'),
      expect.stringContaining('other / Grocery list'),
    ]);
    expect(items[0].textContent).not.toContain('already a title hit');
    expect(msgSearch.fetch.mock.calls[0][0]).toBe('uni');
    fireEvent.click(hitRow);
    expect(chatOpen.openChatInPanel).toHaveBeenCalledWith('ws-other/c-o');
    expect(onClose).toHaveBeenCalled();
  });

  it('a message hit shows with no title hits at all, and flags an archived chat', async () => {
    msgSearch.fetch.mockResolvedValue([msgHit('ws-other/c-x', 'other', null, 'the zucchini plan', true)]);
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'zucchini' } });
    const row = (await screen.findByText('zucchini', { selector: 'mark' })).closest('[cmdk-item]') as HTMLElement;
    expect(row.textContent).toContain('other / Untitled chat');
    expect(row.textContent).toContain('archived');
  });

  it('sends nothing for a query under 3 characters', async () => {
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'na' } });
    await new Promise((r) => setTimeout(r, 320));
    expect(msgSearch.fetch).not.toHaveBeenCalled();
  });

  it('a failed message search is shown, not folded into "No results found."', async () => {
    msgSearch.fetch.mockRejectedValue(new Error('500: Failed to search chats'));
    setup();
    await chatsLoaded();
    fireEvent.change(input(), { target: { value: 'zzzqqq' } });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Failed to search chats');
  });
});
