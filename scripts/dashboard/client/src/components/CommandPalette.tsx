import { useMemo, useState } from 'react';
import { Command, defaultFilter } from 'cmdk';
import { useNavigate } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Sun, Moon, Users, Zap, Plus, Play, MessageSquare, Folder, Gauge, Mic, MicOff, Circle, Square, Store, Keyboard, AudioLines, Briefcase } from 'lucide-react';
import { allPages, isHiddenPage } from '../lib/nav-groups';
import { useSettings } from '../hooks/useSettings';
import { useTasks } from '../hooks/useTasks';
import { useAgents } from '../hooks/useAgents';
import { useSkills } from '../hooks/useSkills';
import { useTheme } from '../hooks/useTheme';
import { useFastMode } from '../hooks/useFastMode';
import { useToast } from '../hooks/useToast';
import { useFavorites } from '../hooks/useFavorites';
import { usePrompts } from '../hooks/usePrompts';
import { useRunPrompt } from '../hooks/useRunPrompt';
import VariableFillForm from './VariableFillForm';
import { useLaunchFavorite } from '../hooks/useLaunchFavorite';
import { FAVORITE_TYPE_ICON } from '../lib/favorites-model';
import { useNow } from '../hooks/useNow';
import { chatProjectsQuery } from '../hooks/useChatProjects';
import { toNavProjects } from './chat/nav/nav-adapter';
import { HighlightedSnippet } from './chat/nav/MessageSearchResults';
import { queryWords } from '../lib/api/chat-search';
import { useChatMessageSearch } from '../hooks/useChatMessageSearch';
import { ageLabel, MANAGER_GROUP_ID, MANAGER_NAME, matchProjectName, searchChats } from './chat/nav/nav-model';
import { openChatInPanel, openProjectInPanel, openAmbient, openManagerChat, openNewChat, type NewChatTarget } from '../lib/chat-open';
import { triggerSupervisor } from '../lib/api';
import { getDisplayName, getTaskLink } from '../lib/format';
import type { RecentItem } from '../hooks/useCommandPalette';
import type { Favorite } from '../lib/types/favorite';
import type { Prompt } from '../lib/types';


/**
 * The header's Phoenix and Rec keys, as palette actions. The palette calls the
 * SAME handlers the keys call (Layout owns the wake agent and the recorder), so
 * there is one start path for each, not two.
 */
export interface PaletteTransport {
  phoenixOn: boolean;
  onPhoenix: () => void;
  recording: boolean;
  onRecord: () => void;
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  recentItems: RecentItem[];
  onAddRecent: (item: Omit<RecentItem, 'ts'>) => void;
  /** Text to start with, e.g. what was typed in /more's search (SHELL-09). */
  initialQuery?: string;
  transport?: PaletteTransport;
  /** The footer's "Keyboard shortcuts" link (SHELL-10). */
  onOpenCheatSheet?: () => void;
}

const ITEM_CLASS = 'flex items-center gap-3 px-3 py-2 coarse:min-h-11 rounded-md text-body text-fg-2 cursor-pointer active:scale-[0.97] transition-transform duration-100 data-[selected=true]:bg-accent/10 data-[selected=true]:text-fg';
const GROUP_HEADING_CLASS = '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-cap [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-fg-muted';

/** Chats shown with an empty query (most recent first) and with a query (best first). */
const RECENT_CHAT_LIMIT = 8;
const MATCHED_CHAT_LIMIT = 20;
/** Message hits added under the title hits (item K); the server already caps its answer. */
const MESSAGE_HIT_LIMIT = 10;
/** The palette shows no chat state, so the activity topic is not subscribed here. */
const NO_ACTIVITY = {};
/** cmdk sorts items WITHIN a group by score (groups keep DOM order; see the
 *  prompts note below). Its own scores are at most 1, so chats (from 3 down) and
 *  projects (from 2 down) keep the order nav-model ranked them in. */
const CHAT_SCORE = 3;
const PROJECT_SCORE = 2;
const RANK_STEP = 0.001;
/** Saved prompts shown with an empty query (most recently used first); while
 *  searching, ALL prompts are candidates. Their rank against other groups comes
 *  from DOM position alone (right after Projects): measured on this cmdk, its
 *  group reorder looks groups up by id but finds them by heading, so groups are
 *  never re-sorted -- only items within a group are. */
const RECENT_PROMPT_LIMIT = 6;
const PromptIcon = FAVORITE_TYPE_ICON.prompt;

/** Most recently used first; never-used prompts after, newest edit first. */
function byRecentUse(a: Prompt, b: Prompt) {
  return (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || b.updatedAt.localeCompare(a.updatedAt);
}

/** Every word of the query appears in the label (case-insensitive). */
function labelMatches(label: string, query: string): boolean {
  const l = label.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => l.includes(w));
}

const HARNESS_CHOICES: { harness: NonNullable<NewChatTarget['harness']>; label: string; keywords: string[] }[] = [
  { harness: 'pi', label: 'Pi', keywords: ['pi'] },
  { harness: 'claude-code', label: 'Claude Code', keywords: ['claude', 'claude code'] },
];

/** A palette action: one row in the Actions group. */
interface PaletteAction {
  id: string;
  label: string;
  icon: typeof Plus;
  keywords: string[];
  run: () => void;
}

// Status color dot for tasks: the status tokens StatusBadge uses.
function statusDot(status: string) {
  const colors: Record<string, string> = {
    'Pending': 'bg-warn',
    'In Progress': 'bg-info',
    'Completed': 'bg-ok',
    'Failed': 'bg-err',
  };
  return colors[status] || 'bg-[var(--status-neutral)]';
}

export default function CommandPalette({
  isOpen, onClose, recentItems, onAddRecent, initialQuery, transport, onOpenCheatSheet,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const { data: tasks } = useTasks(undefined, isOpen);
  const { data: agents } = useAgents(isOpen);
  const { data: skills } = useSkills(isOpen);
  const { isDark, toggle: toggleTheme } = useTheme();
  const fast = useFastMode();
  const { showToast } = useToast();
  const { data: settings } = useSettings();
  // The navigator's own list (same query, same cache entry) through the same adapter.
  const { data: chatData } = useQuery({ ...chatProjectsQuery, enabled: isOpen });
  const { data: favorites } = useFavorites();
  const launchFavorite = useLaunchFavorite();
  const { data: prompts } = usePrompts(isOpen);
  const runPrompt = useRunPrompt();
  const [search, setSearch] = useState('');
  // A prompt with {{variables}} whose values are being asked for, in place of the list.
  const [filling, setFilling] = useState<Prompt | null>(null);
  // Each OPENING starts from the query it was handed (state adjusted during
  // render, React's pattern for "reset when a prop changes"), so /more's text
  // carries over and Ctrl+K still opens empty.
  const [openedWith, setOpenedWith] = useState(false);
  if (isOpen !== openedWith) {
    setOpenedWith(isOpen);
    if (isOpen) setSearch(initialQuery ?? '');
  }

  const navProjects = useMemo(() => toNavProjects(chatData?.projects ?? [], NO_ACTIVITY), [chatData]);
  // The navigator's matcher (nav-model#matchChat) does the matching and ranking;
  // cmdk only keeps that order, through the scores below.
  const searching = search.trim() !== '';
  const chatHits = searchChats(navProjects, search, searching ? MATCHED_CHAT_LIMIT : RECENT_CHAT_LIMIT);
  // The General Manager group is not a project: the "General Manager" action opens it.
  const projectHits = searching ? navProjects.filter((p) => p.id !== MANAGER_GROUP_ID && matchProjectName(search, p.name)) : [];
  const ownScores = new Map<string, number>();
  chatHits.forEach((h, i) => ownScores.set(`chat:${h.chat.key}`, CHAT_SCORE - i * RANK_STEP));
  // Full-text message hits (from 3 characters) join the Chats group UNDER the title hits;
  // a chat the title match already lists is not listed twice.
  const messageSearch = useChatMessageSearch(search, isOpen);
  const titleKeys = new Set(chatHits.map((h) => h.chat.key));
  const navChatsByKey = new Map(navProjects.flatMap((p) => p.chats).map((c) => [c.key, c]));
  const messageHits = messageSearch.status === 'ready'
    ? messageSearch.results.filter((r) => !titleKeys.has(r.chatKey)).slice(0, MESSAGE_HIT_LIMIT)
    : [];
  messageHits.forEach((r, i) => ownScores.set(`chat:${r.chatKey}`, CHAT_SCORE - (chatHits.length + i) * RANK_STEP));
  projectHits.forEach((p, i) => ownScores.set(`project:${p.id}`, PROJECT_SCORE - i * RANK_STEP));
  const sortedPrompts = useMemo(() => [...(prompts ?? [])].sort(byRecentUse), [prompts]);
  const promptHits = searching ? sortedPrompts : sortedPrompts.slice(0, RECENT_PROMPT_LIMIT);
  // Scored on title + keywords, not on the `prompt:<uuid>` value, whose hex would fuzzy-match.
  const promptByValue = new Map(promptHits.map((pr) => [`prompt:${pr.id}`, pr]));
  const filter = (value: string, query: string, keywords?: string[]) => {
    const own = ownScores.get(value);
    if (own !== undefined) return own;
    const pr = promptByValue.get(value);
    if (pr) return defaultFilter(pr.title, query, keywords);
    return defaultFilter(value, query, keywords);
  };
  const now = useNow(60_000);

  if (!isOpen) return null;

  // Hidden pages are omitted from the palette too (protected pages always stay)
  // -- until the owner searches: then a hidden page that matches is shown
  // dimmed with the reason, rather than vanishing without a hint (LIBB-32).
  const hiddenList = settings?.hidden_pages ?? [];
  const listedPages = allPages.filter(p => searching || !isHiddenPage(p.to, hiddenList));

  // The palette stays mounted while closed, so the query is cleared on every close.
  const close = () => {
    setSearch('');
    setFilling(null);
    onClose();
  };

  const selectPrompt = (prompt: Prompt) => {
    if (prompt.variables.length > 0) setFilling(prompt);
    else runAction(() => runPrompt(prompt));
  };

  // A pinned prompt with variables gets the same fill form; useLaunchFavorite
  // has nowhere to ask, so it would only drop the raw text in the composer.
  const selectFavorite = (fav: Favorite) => {
    const pinned = fav.type === 'prompt' ? prompts?.find((pr) => pr.id === fav.ref) : undefined;
    if (pinned && pinned.variables.length > 0) setFilling(pinned);
    else runAction(() => launchFavorite(fav));
  };

  const goTo = (path: string, label: string, type: RecentItem['type'] = 'page') => {
    onAddRecent({ type, id: path, label });
    navigate(path);
    close();
  };

  const runAction = (action: () => void) => {
    action();
    close();
  };

  /* SHELL-10: the actions the coverage table promises. Fast mode is the island's
     own switch; Phoenix and Rec are the header keys' own handlers; Ambient mode
     is an intent the chat panel honours (its opener is the panel's own state). */
  const actions: PaletteAction[] = [
    { id: 'new-task', label: 'New task', icon: Plus, keywords: ['create'], run: () => goTo('/tasks/new', 'New task') },
    { id: 'run-supervisor', label: 'Run supervisor now', icon: Play, keywords: ['run now', 'trigger'], run: () => runAction(() => {
      triggerSupervisor().then(
        () => showToast('success', 'Supervisor run started'),
        () => showToast('error', 'Failed to trigger supervisor run'),
      );
    }) },
    {
      id: 'theme', label: isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode', icon: isDark ? Sun : Moon,
      keywords: ['theme', 'dark', 'light'], run: () => runAction(toggleTheme),
    },
    {
      id: 'fast', label: fast.enabled ? 'Turn fast mode off' : 'Turn fast mode on', icon: Gauge,
      keywords: ['brief', 'focused', 'answers'], run: () => runAction(fast.toggle),
    },
    ...(transport ? [
      {
        id: 'phoenix', label: transport.phoenixOn ? 'Stop listening for "Hey Phoenix"' : 'Listen for "Hey Phoenix" on this device',
        icon: transport.phoenixOn ? MicOff : Mic, keywords: ['wake word', 'voice', 'microphone'],
        run: () => runAction(transport.onPhoenix),
      },
      {
        id: 'rec', label: transport.recording ? 'Stop recording' : 'Start recording on this device',
        icon: transport.recording ? Square : Circle, keywords: ['rec', 'capture', 'record'],
        run: () => runAction(transport.onRecord),
      },
    ] : []),
    // New chats (item I). The two General ones are always listed; a row per workspace
    // project and harness is added only once EVERY typed word names it, so an empty
    // query shows two rows and an unrelated query shows none of them.
    ...HARNESS_CHOICES.map(({ harness, label, keywords }) => ({
      id: `new-chat-${harness}`, label: `New chat (${label})`, icon: MessageSquare,
      keywords: ['new chat', 'create', ...keywords], run: () => runAction(() => openNewChat(undefined, { harness })),
    })),
    ...(searching ? navProjects.filter((p) => p.kind === 'workspace').flatMap((p) => HARNESS_CHOICES.map(({ harness, label, keywords }) => ({
      id: `new-chat-${harness}-${p.id}`, label: `New ${label} chat in ${p.name}`, icon: MessageSquare,
      keywords: ['new chat', ...keywords, p.name],
      run: () => runAction(() => openNewChat(undefined, { project: p.id, harness })),
    }))).filter((a) => {
      const hay = `${a.label} ${a.keywords.join(' ')}`.toLowerCase();
      return search.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
    }) : []),
    { id: 'manager', label: MANAGER_NAME, icon: Briefcase, keywords: ['general manager', 'fleet', 'ask manager'], run: () => runAction(openManagerChat) },
    { id: 'ambient', label: 'Ambient mode', icon: AudioLines, keywords: ['hands-free', 'voice', 'orb'], run: () => runAction(openAmbient) },
    { id: 'marketplace', label: 'Skills marketplace', icon: Store, keywords: ['install', 'registry'], run: () => goTo('/skills?tab=marketplace', 'Skills marketplace') },
  ];

  /*
   * SHELL-11: a page or an action whose NAME matches the query outranks rows that
   * only mention it. cmdk sorts items inside a group but never re-orders groups
   * (see the prompts note above), so the order is decided here: while searching,
   * the Pages and Actions groups move to the top when one of their labels holds
   * every word typed. "voice" now lands on Voice diagnostics, and "switch to" on
   * the theme switch instead of an agent whose description says "switch to".
   */
  const pageHit = searching && listedPages.some((p) => labelMatches(p.label, search));
  const actionHit = searching && actions.some((a) => labelMatches(a.label, search));

  const pagesGroup = (
    <Command.Group heading="Pages" className={GROUP_HEADING_CLASS}>
      {listedPages.map(page => {
        const hidden = isHiddenPage(page.to, hiddenList);
        return (
          <Command.Item
            key={page.to}
            value={`page ${page.label}`}
            onSelect={() => goTo(page.to, page.label)}
            className={`${ITEM_CLASS} ${hidden ? 'opacity-60' : ''}`}
          >
            <page.icon className="w-4 h-4 text-fg-muted" />
            <span>{page.label}</span>
            {hidden && <span className="ml-auto shrink-0 text-mini text-fg-muted">Hidden in Settings</span>}
          </Command.Item>
        );
      })}
    </Command.Group>
  );
  const actionsGroup = (
    <Command.Group heading="Actions" className={GROUP_HEADING_CLASS}>
      {actions.map((a) => (
        <Command.Item
          key={a.id}
          value={`action ${a.label}`}
          keywords={a.keywords}
          onSelect={a.run}
          className={ITEM_CLASS}
        >
          <a.icon className="w-4 h-4 text-fg-muted" />
          <span>{a.label}</span>
        </Command.Item>
      ))}
    </Command.Group>
  );

  return createPortal(
    <Command.Dialog
      // cmdk selects its first item when it mounts. On a cold cache the chat list
      // lands after that, and Enter would open a PAGE instead of the last chat --
      // so the dialog remounts once when the list arrives (search is controlled
      // and survives it).
      key={chatData ? 'chats' : 'no-chats'}
      open={isOpen}
      // Escape while filling variables steps back to the list instead of closing.
      onOpenChange={open => { if (open) return; if (filling) setFilling(null); else close(); }}
      label="Command palette"
      filter={filter}
      className="fixed inset-0 z-max"
    >
      {/* Backdrop */}
      <div className="fixed inset-0 bg-scrim" onClick={close} />

      {/* Panel: a centred card from sm up; on a phone the whole screen (below the
          Dynamic Island), so the list has room above the keyboard (SHELL-09). */}
      <div className="fixed top-[20%] left-1/2 -translate-x-1/2 w-full max-w-xl mx-auto z-sticky max-sm:inset-0 max-sm:translate-x-0 max-sm:max-w-none max-sm:pt-[env(safe-area-inset-top)] max-sm:[background:var(--bg-primary)]">
        <div className="[background:linear-gradient(var(--bg-secondary),var(--bg-secondary)),var(--bg-primary)] border border-line rounded-xl shadow-2xl overflow-hidden max-sm:h-full max-sm:flex max-sm:flex-col max-sm:rounded-none max-sm:border-0 max-sm:shadow-none">
          {filling ? (
            // Keys stay inside the form: cmdk's root would otherwise take Enter
            // (selecting a hidden item) and the arrow keys.
            <div className="p-3" onKeyDown={(e) => e.stopPropagation()}>
              <div className="flex items-center gap-2 text-body text-fg">
                <PromptIcon className="w-4 h-4 shrink-0 text-fg-muted" />
                <span className="truncate">{filling.title}</span>
              </div>
              <VariableFillForm
                variables={filling.variables}
                onSubmit={(values) => runAction(() => runPrompt(filling, values))}
                onCancel={() => setFilling(null)}
              />
            </div>
          ) : (<>
            <div className="flex items-center border-b border-line">
              <Command.Input
                value={search}
                onValueChange={setSearch}
                placeholder="Search chats, prompts, projects, pages, tasks, agents, skills..."
                className="flex-1 min-w-0 px-4 py-3 text-sm coarse:text-lead bg-transparent text-fg placeholder:text-fg-muted focus:outline-none"
                autoFocus
              />
              {/* Full screen on a phone covers the backdrop, so it needs its own way out. */}
              <button type="button" onClick={close} className="sm:hidden shrink-0 min-h-11 px-4 text-body text-fg-2">
                Cancel
              </button>
            </div>

            <Command.List className="max-h-[360px] overflow-y-auto p-2 max-sm:max-h-none max-sm:flex-1 max-sm:min-h-0">
              <Command.Empty className="py-6 text-center text-body text-[var(--text-tertiary)]">
                No results found.
              </Command.Empty>

              {pageHit && pagesGroup}
              {actionHit && actionsGroup}

              {/* Chats: the navigator's list and matcher. Empty query = most recently
                  used first, so Ctrl+K then Enter returns to the last chat. */}
              {(chatHits.length > 0 || messageHits.length > 0) && (
                <Command.Group heading="Chats" className={GROUP_HEADING_CLASS}>
                  {chatHits.map(({ chat, projectName }) => (
                    <Command.Item
                      key={chat.key}
                      value={`chat:${chat.key}`}
                      onSelect={() => runAction(() => openChatInPanel(chat.key))}
                      className={ITEM_CLASS}
                    >
                      <MessageSquare className="w-4 h-4 shrink-0 text-fg-muted" />
                      <span className="truncate">
                        <span className="text-fg-muted">{projectName} / </span>
                        {chat.title}
                      </span>
                      <span className="ml-auto shrink-0 font-mono text-mini text-fg-muted">{ageLabel(chat.updatedAt, now)}</span>
                    </Command.Item>
                  ))}
                  {messageHits.map((r) => (
                    <Command.Item
                      key={`message:${r.chatKey}`}
                      value={`chat:${r.chatKey}`}
                      onSelect={() => runAction(() => openChatInPanel(r.chatKey))}
                      className={ITEM_CLASS}
                    >
                      <MessageSquare className="w-4 h-4 shrink-0 text-fg-muted" />
                      <span className="min-w-0 flex flex-col">
                        <span className="truncate">
                          <span className="text-fg-muted">{r.projectName} / </span>
                          {navChatsByKey.get(r.chatKey)?.title ?? r.title ?? 'Untitled chat'}
                          {r.archived && <span className="ml-1.5 text-mini text-fg-muted">archived</span>}
                        </span>
                        <span className="truncate text-mini text-fg-muted">
                          <HighlightedSnippet text={r.snippet} words={queryWords(search)} />
                        </span>
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {messageSearch.status === 'error' && (
                <p role="alert" className="px-3 py-2 text-cap text-err">Message search failed: {messageSearch.message}</p>
              )}
              {messageSearch.status === 'loading' && (
                <p role="status" className="px-3 py-1 text-mini text-fg-muted">Searching messages...</p>
              )}

              {/* Projects: only while searching -- twelve folders on an empty query bury the pages. */}
              {projectHits.length > 0 && (
                <Command.Group heading="Projects" className={GROUP_HEADING_CLASS}>
                  {projectHits.map((project) => (
                    <Command.Item
                      key={project.id}
                      value={`project:${project.id}`}
                      onSelect={() => runAction(() => openProjectInPanel(project.id))}
                      className={ITEM_CLASS}
                    >
                      <Folder className="w-4 h-4 shrink-0 text-fg-muted" />
                      <span className="truncate">{project.name}</span>
                      <span className="ml-auto shrink-0 text-mini text-fg-muted">
                        {project.chats.filter((c) => !c.archived && c.harness !== 'terminal').length} chats
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {/* Prompts: the saved prompt library. Empty query = most recently used;
                  a query searches all of them (title, folder, tags). */}
              {promptHits.length > 0 && (
                <Command.Group heading="Prompts" className={GROUP_HEADING_CLASS}>
                  {promptHits.map((pr) => (
                    <Command.Item
                      key={pr.id}
                      value={`prompt:${pr.id}`}
                      keywords={[pr.folder, ...pr.tags]}
                      onSelect={() => selectPrompt(pr)}
                      className={ITEM_CLASS}
                    >
                      <PromptIcon className="w-4 h-4 shrink-0 text-fg-muted" />
                      <span className="truncate">{pr.title}</span>
                      <span className="ml-auto shrink-0 text-mini text-fg-muted">
                        {pr.variables.length > 0 ? `${pr.variables.length} to fill` : pr.folder}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {/* Favorites: every pinned shortcut, so search-first access has no count limit. */}
              {favorites && favorites.length > 0 && (
                <Command.Group heading="Favorites" className={GROUP_HEADING_CLASS}>
                  {favorites.map((fav) => {
                    const Icon = FAVORITE_TYPE_ICON[fav.type];
                    return (
                      <Command.Item
                        key={fav.id}
                        value={`favorite:${fav.id}`}
                        keywords={[fav.label, fav.ref, fav.group ?? '', fav.type]}
                        onSelect={() => selectFavorite(fav)}
                        className={ITEM_CLASS}
                      >
                        <Icon className="w-4 h-4 shrink-0 text-fg-muted" />
                        <span className="truncate">{fav.label}</span>
                        {fav.group && (
                          <span className="ml-auto shrink-0 text-mini text-fg-muted">{fav.group}</span>
                        )}
                      </Command.Item>
                    );
                  })}
                </Command.Group>
              )}

              {/* Recent */}
              {recentItems.length > 0 && (
                <Command.Group heading="Recent" className={GROUP_HEADING_CLASS}>
                  {recentItems.map(item => (
                    <Command.Item
                      key={`recent-${item.type}-${item.id}`}
                      value={`recent ${item.label}`}
                      onSelect={() => goTo(item.id, item.label, item.type)}
                      className={ITEM_CLASS}
                    >
                      <span className="text-fg-muted">{item.label}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {/* Pages: first while searching when a page NAME matches (see pageHit). */}
              {!pageHit && pagesGroup}

              {/* Tasks */}
              {tasks && tasks.length > 0 && (
                <Command.Group heading="Tasks" className={GROUP_HEADING_CLASS}>
                  {tasks.filter(t => t.type !== 'prompt').slice(0, 20).map(task => (
                    <Command.Item
                      key={task.name}
                      value={`task ${task.title || getDisplayName(task.name)} ${task.status}`}
                      onSelect={() => goTo(getTaskLink(task.name), task.title || getDisplayName(task.name), 'task')}
                      className={ITEM_CLASS}
                    >
                      <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(task.status)}`} />
                      <span className="truncate">{task.title || getDisplayName(task.name)}</span>
                      <span className="ml-auto text-mini text-fg-muted">{task.status}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {/* Agents */}
              {agents && agents.length > 0 && (
                <Command.Group heading="Agents" className={GROUP_HEADING_CLASS}>
                  {agents.map(agent => (
                    <Command.Item
                      key={agent.name}
                      value={`agent ${agent.name}`}
                      keywords={[agent.role]}
                      onSelect={() => goTo('/agents', agent.name, 'agent')}
                      className={ITEM_CLASS}
                    >
                      <Users className="w-4 h-4 text-fg-muted" />
                      <span>{agent.name}</span>
                      <span className="ml-auto text-mini text-fg-muted truncate max-w-[200px]">{agent.role}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {/* Skills */}
              {skills && skills.length > 0 && (
                <Command.Group heading="Skills" className={GROUP_HEADING_CLASS}>
                  {skills.map(skill => (
                    <Command.Item
                      key={skill.name}
                      value={`skill ${skill.name}`}
                      onSelect={() => goTo('/skills', skill.name, 'skill')}
                      className={ITEM_CLASS}
                    >
                      <Zap className="w-4 h-4 text-fg-muted" />
                      <span>{skill.name}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {/* Actions */}
              {!actionHit && actionsGroup}
            </Command.List>
          </>)}

          {/* Footer */}
          <div className="flex items-center justify-between gap-3 px-4 py-2 border-t border-line text-mini text-fg-muted">
            {/* Key hints mean nothing on a touch screen (SHELL-09). */}
            <div className="hidden fine:flex items-center gap-3">
              <span><kbd className="px-1 py-0.5 rounded bg-[var(--surface-strong)] text-micro font-mono">Up/Down</kbd> navigate</span>
              <span><kbd className="px-1 py-0.5 rounded bg-[var(--surface-strong)] text-micro font-mono">Enter</kbd> select</span>
              <span><kbd className="px-1 py-0.5 rounded bg-[var(--surface-strong)] text-micro font-mono">Esc</kbd> close</span>
            </div>
            {onOpenCheatSheet && (
              <button
                type="button"
                onClick={() => runAction(onOpenCheatSheet)}
                className="ml-auto hidden fine:inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:text-fg-2 hover:bg-surface-2"
              >
                <Keyboard className="w-3.5 h-3.5" />
                Keyboard shortcuts
                <kbd className="hidden fine:inline px-1 py-0.5 rounded bg-[var(--surface-strong)] text-micro font-mono">?</kbd>
              </button>
            )}
          </div>
        </div>
      </div>
    </Command.Dialog>,
    document.body,
  );
}
