import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Search } from 'lucide-react';
import { searchMore, visibleNav, type MoreItem } from '../lib/nav-groups';
import { useSettings } from '../hooks/useSettings';
import { useWorkspaces } from '../hooks/useWorkspaces';
import { useWorkflows } from '../hooks/useWorkflows';
import { openChatHistory, openTerminalWindow } from '../lib/chat-open';
import { openCommandPalette } from '../lib/palette-open';
import { Icon } from '../components/ui/Icon';

/**
 * /more -- EVERY DESTINATION (calm redesign, 2026-10-27). The phone has five tabs
 * and no drawer, so this page is how it reaches the other twenty-odd pages; the
 * desktop sidebar's "More" expands to the same list (both read
 * lib/nav-groups#visibleNav, so the hidden-pages setting applies to both).
 * Grouped Work / Build / Library / Tools / System, as an iOS settings-style list:
 * full-width 48px rows, a chevron, a note where a surface is better on desktop.
 * The search filters the rows -- and also finds a page hidden in Settings, shown
 * dimmed with that reason (LIBB-32); anything else it might mean goes to the
 * command palette WITH the typed text (tasks, prompts, chats, commands).
 */
export default function MorePage() {
  const { data: settings } = useSettings();
  const { data: workspaces } = useWorkspaces();
  const { data: workflows } = useWorkflows();
  const [query, setQuery] = useState('');
  const hidden = settings?.hidden_pages;
  const searching = query.trim() !== '';

  const sections = useMemo(() => {
    if (!searching) return visibleNav(hidden ?? []).more.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, hidden: false })) }));
    return searchMore(query, hidden ?? []);
  }, [hidden, query, searching]);

  const count = (item: MoreItem) => {
    if (item.kind !== 'page') return null;
    if (item.to === '/workspaces') return workspaces ? workspaces.length : null;
    if (item.to === '/workflows') return workflows ? workflows.length : null;
    return null;
  };

  // The palette is mounted once, in Layout; it opens with this text already typed (SHELL-09).
  const openPalette = () => openCommandPalette(query.trim());

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="text-heading text-fg mb-3">More</h1>
      <label className="relative block mb-5">
        <span className="sr-only">Search pages</span>
        <Icon icon={Search} size="sm" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted pointer-events-none" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search pages and commands"
          className="w-full h-11 pl-9 pr-3 rounded-xl bg-surface-2 border border-line text-lead lg:text-body text-fg placeholder:text-fg-muted focus:outline-none focus:border-line-strong"
        />
      </label>

      {sections.map((section) => (
        <section key={section.title} className="mb-5" aria-label={section.title}>
          <h2 className="px-1 mb-1.5 text-body font-medium text-fg-muted">{section.title}</h2>
          <ul className="rounded-xl bg-surface border border-line overflow-hidden divide-y divide-line">
            {section.items.map((item) => (
              <li key={item.kind === 'action' ? item.action : item.to}>
                <MoreRow item={item} hidden={item.hidden} count={count(item)} />
              </li>
            ))}
          </ul>
        </section>
      ))}

      {searching && sections.length === 0 && (
        <p className="px-1 mb-3 text-body text-fg-muted">No matches</p>
      )}

      {searching && (
        <button
          type="button"
          onClick={openPalette}
          className="w-full flex items-center gap-3 min-h-12 px-4 rounded-xl border border-line text-left text-body text-fg-2 hover:bg-surface-2"
        >
          <Icon icon={Search} size="sm" className="text-fg-muted" />
          <span className="flex-1 min-w-0 truncate">Search tasks, prompts, chats and commands</span>
          <kbd className="font-mono text-mini text-fg-muted border border-line rounded px-1.5 hidden lg:fine:inline">Ctrl K</kbd>
        </button>
      )}
    </div>
  );
}

function MoreRow({ item, hidden, count }: { item: MoreItem; hidden: boolean; count: number | null }) {
  const inner = (
    <>
      <Icon icon={item.icon} size="sm" className="text-fg-muted" />
      <span className={`flex-1 min-w-0 truncate text-body ${hidden ? 'text-fg-muted' : 'text-fg'}`}>{item.label}</span>
      {hidden && <span className="text-xs text-fg-muted shrink-0">Hidden in Settings</span>}
      {!hidden && item.note && <span className="text-xs text-fg-muted shrink-0">{item.note}</span>}
      {count !== null && <span className="font-mono text-xs text-fg-muted tabular-nums">{count}</span>}
      <Icon icon={ChevronRight} size="sm" className="text-fg-muted" />
    </>
  );
  const cls = 'w-full flex items-center gap-3 min-h-12 px-4 text-left hover:bg-surface-2 active:bg-surface-2';
  if (item.kind === 'action') {
    const run = item.action === 'terminals' ? () => openTerminalWindow() : () => openChatHistory();
    return <button type="button" onClick={run} className={cls}>{inner}</button>;
  }
  return <Link to={item.to} data-hidden={hidden ? 'true' : undefined} className={cls}>{inner}</Link>;
}
