/**
 * The Settings page's way in: a search box over every setting, then either the
 * search results or the sections grouped as in settingsIndex.ts (SETTINGS_NAV),
 * each with a one-line summary of what it is set to.
 *
 * `variant="rail"` is the desktop left column (the active section is marked);
 * `variant="list"` is the phone's grouped list, where every row pushes its
 * section. Both are links to `/settings?section=<id>`, so the browser's Back
 * walks the user out of a section the way a native settings app does. A list
 * row marks its push (`SETTINGS_LIST_STATE`) so the section's "< Settings" can
 * go BACK to the list instead of stacking a second copy of it.
 *
 * A section holding unsaved edits says "Unsaved" (a dot AND the word, never
 * colour alone) in place of its summary, in both variants.
 */
import { forwardRef } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Search } from 'lucide-react';
import { Input } from '../ui/Field';
import {
  SETTINGS_NAV, sectionLabel, type SettingsEntry, type SettingsSectionId,
} from './settingsIndex';

export const SearchBox = forwardRef<HTMLInputElement, {
  value: string;
  onChange: (v: string) => void;
  showShortcut: boolean;
}>(function SearchBox({ value, onChange, showShortcut }, ref) {
  return (
    <div className="relative">
      <Search aria-hidden="true" className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-muted pointer-events-none" />
      <Input
        ref={ref}
        type="search"
        aria-label="Search settings"
        placeholder="Search settings"
        value={value}
        onChange={e => onChange(e.target.value)}
        className="pl-8"
      />
      {showShortcut && !value && (
        <kbd aria-hidden="true" className="absolute right-2 top-1/2 -translate-y-1/2 px-1.5 rounded border border-line text-mini font-mono text-fg-muted pointer-events-none">/</kbd>
      )}
    </div>
  );
});

function sectionHref(id: SettingsSectionId): string {
  return `/settings?section=${id}`;
}

export function SearchResults({ query, results, onPick }: {
  query: string;
  results: SettingsEntry[];
  onPick: (entry: SettingsEntry) => void;
}) {
  return (
    <div className="space-y-2" aria-live="polite">
      <h2 className="text-note font-semibold text-fg">Results for &ldquo;{query.trim()}&rdquo;</h2>
      {results.length === 0 ? (
        <p className="text-xs text-fg-muted">No setting matches. Try a word like model, budget, Telegram or wake.</p>
      ) : (
        <ul className="rounded-lg border border-line bg-surface divide-y divide-line overflow-hidden">
          {results.map(r => (
            <li key={`${r.section}:${r.id}`}>
              <button
                type="button"
                onClick={() => onPick(r)}
                className="w-full text-left px-3 py-2 coarse:min-h-11 hover:bg-surface-2 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <span className="block text-body font-medium text-fg">{r.label}</span>
                <span className="block text-xs text-fg-muted">
                  {sectionLabel(r.section)}{r.voiceGroup && <> &rsaquo; {r.voiceGroup}</>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Router state a list row pushes with: "the entry before this one is the list". */
export const SETTINGS_LIST_STATE = { settingsList: true } as const;

export function SectionNav({ variant, active, summaries, unsaved }: {
  variant: 'rail' | 'list';
  active: SettingsSectionId | null;
  summaries: Partial<Record<SettingsSectionId, string>>;
  unsaved: ReadonlySet<SettingsSectionId>;
}) {
  const list = variant === 'list';
  return (
    <nav aria-label="Settings sections" className={list ? 'space-y-5' : 'space-y-3'}>
      {SETTINGS_NAV.map((group, gi) => (
        <div key={group.title ?? `standalone-${gi}`}>
          {group.title && (
            <div className={list ? 'px-1 pb-1.5 text-xs font-medium text-fg-muted' : 'px-2.5 pb-1 text-xs font-medium text-fg-muted'}>
              {group.title}
            </div>
          )}
          <ul className={list ? 'rounded-xl border border-line bg-surface divide-y divide-line overflow-hidden' : 'space-y-px'}>
            {group.sections.map(s => {
              const current = active === s.id;
              const summary = summaries[s.id];
              const dirty = unsaved.has(s.id);
              return (
                <li key={s.id}>
                  <Link
                    to={sectionHref(s.id)}
                    state={list ? SETTINGS_LIST_STATE : undefined}
                    aria-current={current ? 'page' : undefined}
                    className={list
                      ? 'flex items-center gap-3 px-4 min-h-12 hover:bg-surface-2 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent'
                      : `flex items-center gap-3 px-2.5 h-8 coarse:min-h-11 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                        current ? 'bg-surface-2 text-fg' : 'hover:bg-surface-2'
                      }`}
                  >
                    {/* The LABEL stays whole and the summary gives way (SET-10):
                        "Models and reaso..." told the user nothing. */}
                    <span className={`shrink-0 ${list ? 'text-body font-medium text-fg' : `text-body ${current ? 'font-semibold text-fg' : 'font-medium text-fg-2'}`}`}>
                      {s.label}
                    </span>
                    {dirty ? (
                      <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-fg">
                        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-warn" />
                        Unsaved
                      </span>
                    ) : summary ? (
                      <span className="flex-1 min-w-0 truncate text-right text-xs text-fg-muted">{summary}</span>
                    ) : <span className="flex-1" />}
                    {list && <ChevronRight aria-hidden="true" className="w-4 h-4 shrink-0 text-fg-muted" />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
