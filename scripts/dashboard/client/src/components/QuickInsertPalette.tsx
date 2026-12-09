import { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, Search, Zap, Users, FileText, MessageSquare } from 'lucide-react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { IconButton } from './ui/IconButton';
import type { AgentSummary, SkillSummary, TaskTemplate, Prompt } from '../lib/types';
import type { LucideIcon } from 'lucide-react';

interface QuickInsertPaletteProps {
  isOpen: boolean;
  agents: AgentSummary[];
  skills: SkillSummary[];
  templates?: TaskTemplate[];
  prompts?: Prompt[];
  onClose: () => void;
  onInsert: (type: 'agent' | 'skill', name: string) => void;
  onTemplateInsert?: (template: TaskTemplate) => void;
  onPromptInsert?: (prompt: Prompt) => void;
}

type TabKey = 'agent' | 'skill' | 'template' | 'prompt';

const ALL_TAB_CONFIG: { key: TabKey; icon: LucideIcon; label: string }[] = [
  { key: 'agent', icon: Users, label: 'Agents' },
  { key: 'skill', icon: Zap, label: 'Skills' },
  { key: 'template', icon: FileText, label: 'Templates' },
  { key: 'prompt', icon: MessageSquare, label: 'Prompts' },
];

// Type guard helpers
const getItemDescription = (item: AgentSummary | SkillSummary): string => {
  return 'role' in item ? item.role : item.instructions;
};

const getItemCategory = (item: AgentSummary | SkillSummary): string | undefined => {
  return 'category' in item ? item.category : undefined;
};

// The keyboard-selected row. `bg-surface-2` alone was LIGHTER than this
// panel's own fill on Paper (241,240,236 on 238,237,232), so Up/Down moved an
// invisible selection (TASKS-19). The strong surface plus a neutral inset
// outline reads in every theme without an accent fill (C1).
const SELECTED_ROW = 'bg-[var(--surface-strong)] text-fg ring-1 ring-inset ring-line-strong';

export default function QuickInsertPalette({
  isOpen,
  agents,
  skills,
  templates = [],
  prompts = [],
  onClose,
  onInsert,
  onTemplateInsert,
  onPromptInsert,
}: QuickInsertPaletteProps) {
  // Only show tabs that have data (memoized for stable reference in keyboard effect)
  const TAB_CONFIG = useMemo(() => ALL_TAB_CONFIG.filter(t => {
    if (t.key === 'prompt') return prompts.length > 0;
    if (t.key === 'template') return templates.length > 0;
    return true;
  }), [prompts.length, templates.length]);

  const [tab, setTab] = useState<TabKey>('agent');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  /*
   * The trap here is about the two things this palette never did: move focus in
   * and hand it BACK to the composer on close. Tab was already safe -- the
   * keyboard effect below swallows it to cycle the tab strip -- so the wrapping
   * half of the trap is redundant, and harmless.
   */
  useFocusTrap(dialogRef, isOpen);

  // Unified filtering -- each tab filters by its own fields
  const getFilteredItems = (): (AgentSummary | SkillSummary | TaskTemplate | Prompt)[] => {
    const query = search.toLowerCase();
    if (tab === 'agent') {
      return agents.filter(a =>
        a.name.toLowerCase().includes(query) || a.role.toLowerCase().includes(query)
      );
    }
    if (tab === 'skill') {
      return skills.filter(s =>
        s.name.toLowerCase().includes(query) || s.instructions.toLowerCase().includes(query)
      );
    }
    if (tab === 'prompt') {
      return prompts.filter(p =>
        p.title.toLowerCase().includes(query) || p.tags.join(' ').toLowerCase().includes(query)
      );
    }
    return templates.filter(t =>
      t.title.toLowerCase().includes(query) || t.description.toLowerCase().includes(query)
    );
  };

  const filtered = getFilteredItems();

  // Reset selection only when search/tab changes
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setSelected(0);
  }, [search, tab]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Clamp selection if filtered list shrinks
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (selected >= filtered.length && filtered.length > 0) {
      setSelected(filtered.length - 1);
    }
  }, [filtered.length, selected]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Keyboard navigation
  useEffect(() => {
    if (!isOpen) return;

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelected((s) => Math.min(s + 1, filtered.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelected((s) => Math.max(s - 1, 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (filtered[selected]) {
          if (tab === 'template') {
            onTemplateInsert?.(filtered[selected] as TaskTemplate);
          } else if (tab === 'prompt') {
            onPromptInsert?.(filtered[selected] as Prompt);
          } else {
            onInsert(tab, (filtered[selected] as AgentSummary).name);
          }
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const currentIdx = TAB_CONFIG.findIndex(t => t.key === tab);
        setTab(TAB_CONFIG[(currentIdx + 1) % TAB_CONFIG.length].key);
      } else if (e.key === 'Escape') {
        onClose();
      }
    };

    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, filtered, selected, tab, onInsert, onTemplateInsert, onPromptInsert, onClose]);

  /*
   * This replaces the search field's `autoFocus`, and has to. `autoFocus` is
   * applied during the commit, before any effect, so the trap above -- which
   * moves focus to the first focusable element, the header's close button --
   * would land after it and win. Declared LAST because effects fire in
   * declaration order, which is what puts the caret back in the search box.
   */
  useEffect(() => {
    if (!isOpen) return;
    searchRef.current?.focus();
  }, [isOpen]);

  if (!isOpen) return null;

  const searchPlaceholder = tab === 'template' ? 'templates' : `${tab}s`;

  return createPortal(
    <div className="fixed inset-0 z-max flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-scrim backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-insert-title"
        className="relative w-full max-w-2xl [background:linear-gradient(var(--bg-tertiary),var(--bg-tertiary)),var(--bg-primary)] border border-line rounded-lg shadow-lg overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-line flex items-center justify-between bg-surface-2">
          <h2 id="quick-insert-title" className="text-note font-semibold">Quick Insert</h2>
          <div className="flex items-center gap-2">
            <span className="text-xs text-fg-muted font-mono">Esc</span>
            <IconButton icon={X} label="Close quick insert" size="sm" onClick={onClose} />
          </div>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-line">
          {TAB_CONFIG.map(({ key, icon: Icon, label }) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`flex-1 px-4 py-2 coarse:min-h-11 text-body font-medium transition-colors active:scale-[0.97] flex items-center justify-center gap-2 ${
                tab === key
                  ? 'bg-surface-2 text-fg border-b-2 border-fg'
                  : 'text-fg-2 hover:bg-surface-2'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="p-3 border-b border-line">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-fg-muted" />
            <input
              type="text"
              ref={searchRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${searchPlaceholder}...`}
              className="w-full h-9 coarse:min-h-11 pl-9 pr-3 bg-[var(--bg-input)] border border-line rounded-md text-body coarse:text-lead placeholder:text-fg-muted focus:border-[var(--border-focus)] focus:outline-none"
            />
          </div>
        </div>

        {/* Items List */}
        <div className="max-h-96 overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-fg-muted text-body">
              No {searchPlaceholder} found
            </div>
          ) : tab === 'prompt' ? (
            // Prompts rendering
            (filtered as Prompt[]).map((p, i) => (
              <button
                key={p.id}
                onClick={() => onPromptInsert?.(p)}
                onMouseEnter={() => setSelected(i)}
                className={`w-full px-4 py-3 border-b border-line text-left transition-colors active:scale-[0.97] ${
                  i === selected
                    ? SELECTED_ROW
                    : 'hover:bg-surface-2'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="w-3.5 h-3.5 text-fg-2" />
                    <span className="text-sm font-medium">{p.title}</span>
                  </div>
                  {p.folder && (
                    <span className="text-xs px-1.5 py-0.5 rounded bg-surface-2 text-fg-muted">
                      {p.folder}
                    </span>
                  )}
                </div>
                <p className="text-xs text-fg-muted line-clamp-2 ml-5">
                  {p.tags.join(', ')}
                </p>
              </button>
            ))
          ) : tab === 'template' ? (
            // Templates rendering with category grouping
            <div>
              {(['Personal', 'Work', 'Content', 'Masters'] as const).map((category) => {
                const categoryTemplates = (filtered as TaskTemplate[]).filter(t => t.category === category);
                if (categoryTemplates.length === 0) return null;

                return (
                  <div key={category}>
                    <div className="sticky top-0 px-4 py-2 bg-surface-2 border-b border-line text-cap font-medium text-fg-muted">
                      {category}
                    </div>
                    {categoryTemplates.map((template) => {
                      const globalIdx = filtered.indexOf(template);
                      return (
                        <button
                          key={template.id}
                          onClick={() => onTemplateInsert?.(template)}
                          onMouseEnter={() => setSelected(globalIdx)}
                          className={`w-full px-4 py-3 border-b border-line text-left transition-colors active:scale-[0.97] ${
                            globalIdx === selected
                              ? SELECTED_ROW
                              : 'hover:bg-surface-2'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1">
                            <div className="flex items-center gap-2">
                              <FileText className="w-3.5 h-3.5 text-fg-2" />
                              <span className="text-sm font-medium">{template.title}</span>
                            </div>
                            {template.pattern && (
                              <span className="text-cap text-fg-muted">
                                {template.pattern}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-fg-muted line-clamp-2 ml-5">
                            {template.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ) : (
            // Agents/Skills rendering
            (filtered as (AgentSummary | SkillSummary)[]).map((item, i) => {
              const desc = getItemDescription(item);
              const category = getItemCategory(item);

              return (
                <button
                  key={item.name}
                  onClick={() => onInsert(tab as 'agent' | 'skill', item.name)}
                  onMouseEnter={() => setSelected(i)}
                  className={`w-full px-4 py-3 border-b border-line text-left transition-colors active:scale-[0.97] ${
                    i === selected
                      ? SELECTED_ROW
                      : 'hover:bg-surface-2'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-2">
                      {tab === 'agent' ? (
                        <Users className="w-3.5 h-3.5 text-fg-2" />
                      ) : (
                        <Zap className="w-3.5 h-3.5 text-fg-muted" />
                      )}
                      <span className="text-sm font-medium">{item.name}</span>
                    </div>
                    {category && (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-surface-2 text-fg-muted">
                        {category}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-fg-muted line-clamp-2 ml-5">
                    {desc.split('\n')[0]}
                  </p>
                </button>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2 border-t border-line bg-surface-2 flex items-center justify-center gap-4 text-xs text-fg-muted font-mono">
          <span>Up/Down Navigate</span>
          <span>Enter Insert</span>
          <span>Tab Switch</span>
          <span>Esc Close</span>
        </div>
      </div>
    </div>,
    document.body
  );
}
