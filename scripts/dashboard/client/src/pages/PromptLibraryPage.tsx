import { useState, useMemo, useCallback, useRef } from 'react';
import { useKeyboardNav } from '../hooks/useKeyboardNav';
import {
  Plus, Search, ArrowDownUp, SlidersHorizontal, X, PanelLeftClose, PanelLeftOpen, Check,
} from 'lucide-react';
import { usePrompts, useCreatePrompt, useUpdatePrompt, useDeletePrompt, useSchedulePrompt, useUnschedulePrompt, useMarkPromptUsed, useTogglePromptSchedule } from '../hooks/usePrompts';
import { useChatTrigger } from '../hooks/useChatTrigger';
import { useToast } from '../hooks/useToast';
import { showChatNotice } from '../lib/chat-notice';
import { useConfirm } from '../contexts/confirm-context-value';
import { useIsMobile } from '../hooks/useIsMobile';
import PageSkeleton from '../components/PageSkeleton';
import PromptEditorModal from '../components/PromptEditorModal';
import PromptRunsDrawer from '../components/PromptRunsDrawer';
import VariableFillForm from '../components/VariableFillForm';
import { useRunPrompt } from '../hooks/useRunPrompt';
import PromptCard from '../components/prompts/PromptCard';
import type { PromptRunTarget } from '../lib/prompt-run-target';
import { DropdownMenu } from '../components/DropdownMenu';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { Icon } from '../components/ui/Icon';
import { Input } from '../components/ui/Field';
import BottomSheet from '../components/ui/BottomSheet';
import type { Prompt } from '../lib/types';
import { writeClipboardText } from '../lib/clipboard';

type SortOption = 'recently-used' | 'newest' | 'oldest' | 'alpha' | 'recently-updated';

const SORT_LABELS: Record<SortOption, string> = {
  'recently-used': 'Recently used',
  'newest': 'Newest first',
  'oldest': 'Oldest first',
  'alpha': 'Alphabetical',
  'recently-updated': 'Recently updated',
};

const SORT_STORAGE_KEY = 'prompt-sort';
const SIDEBAR_KEY = 'prompt-sidebar-collapsed';
const PINNED_KEY = 'prompt-library-pinned';

/** A filter pill: 24px with a mouse, 44px on a finger, square hit layer for WebKit. */
const PILL =
  "relative inline-flex items-center px-2.5 min-h-6 coarse:min-h-11 text-cap rounded-full border " +
  "before:absolute before:content-[''] before:-inset-px transition-press duration-100 active:scale-[0.97]";
const pillState = (on: boolean) =>
  on ? 'bg-surface-2 text-fg border-line-strong font-medium' : 'border-line text-fg-2 hover:text-fg hover:bg-surface-2';

/** One schedule-filter segment (prototype `.seg`): the selected one is a raised neutral surface. */
const SEG =
  "relative before:absolute before:content-[''] before:-inset-px inline-flex items-center justify-center h-7 coarse:min-h-11 coarse:min-w-11 px-3 " +
  'rounded-md text-cap font-medium capitalize whitespace-nowrap transition-colors active:opacity-70 ' +
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';

function loadSort(): SortOption {
  try {
    const v = localStorage.getItem(SORT_STORAGE_KEY);
    if (v && v in SORT_LABELS) return v as SortOption;
  } catch { /* ignore */ }
  return 'recently-used';
}

function loadSidebarCollapsed(): boolean {
  try {
    const v = localStorage.getItem(SIDEBAR_KEY);
    if (v !== null) return v === 'true';
  } catch { /* ignore */ }
  // Open until the user closes it (CROSS-17): collapsed by default, the folders
  // and tags cost one more click than master's always-visible sidebar.
  return false;
}

function loadPinned(): string[] {
  try {
    const v = localStorage.getItem(PINNED_KEY);
    if (v) return JSON.parse(v);
  } catch { /* ignore */ }
  return [];
}

export default function PromptLibraryPage() {
  const { data: prompts, isLoading } = usePrompts();
  const createMut = useCreatePrompt();
  const updateMut = useUpdatePrompt();
  const deleteMut = useDeletePrompt();
  const scheduleMut = useSchedulePrompt();
  const unscheduleMut = useUnschedulePrompt();
  const toggleMut = useTogglePromptSchedule();
  const markUsedMut = useMarkPromptUsed();
  const { triggerChat } = useChatTrigger();
  const runPrompt = useRunPrompt();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const isMobile = useIsMobile();

  const [search, setSearch] = useState('');
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [scheduleFilter, setScheduleFilter] = useState<'all' | 'scheduled' | 'unscheduled'>('all');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPrompt, setEditingPrompt] = useState<Prompt | null>(null);
  // The prompt whose {{variables}} are being asked for, and where its Run was aimed.
  const [fillingVarsFor, setFillingVarsFor] = useState<{ id: string; target: PromptRunTarget } | null>(null);
  const [sortBy, setSortBy] = useState<SortOption>(loadSort);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(loadSidebarCollapsed);
  const [pinnedIds, setPinnedIds] = useState<string[]>(loadPinned);
  const [runsPrompt, setRunsPrompt] = useState<Prompt | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);

  const allPrompts = useMemo(() => prompts || [], [prompts]);

  const folders = useMemo(() => {
    const set = new Set(allPrompts.map(p => p.folder));
    return [...set].sort();
  }, [allPrompts]);

  const allTags = useMemo(() => {
    const set = new Set(allPrompts.flatMap(p => p.tags));
    return [...set].sort();
  }, [allPrompts]);

  // Count prompts per folder that match current search + tag filters (for dimming)
  const folderCounts = useMemo(() => {
    let list = allPrompts;
    if (selectedTag) list = list.filter(p => p.tags.includes(selectedTag));
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(p =>
        p.title.toLowerCase().includes(q) ||
        p.text.toLowerCase().includes(q) ||
        p.tags.some(t => t.toLowerCase().includes(q))
      );
    }
    const counts: Record<string, number> = {};
    for (const p of list) {
      counts[p.folder] = (counts[p.folder] || 0) + 1;
    }
    return counts;
  }, [allPrompts, selectedTag, search]);

  const filtered = useMemo(() => {
    let list = allPrompts;
    if (selectedFolder) list = list.filter(p => p.folder === selectedFolder);
    if (selectedTag) list = list.filter(p => p.tags.includes(selectedTag));
    if (scheduleFilter === 'scheduled') list = list.filter(p => !!p.schedule);
    if (scheduleFilter === 'unscheduled') list = list.filter(p => !p.schedule);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(p =>
        p.title.toLowerCase().includes(q) ||
        p.text.toLowerCase().includes(q) ||
        p.tags.some(t => t.toLowerCase().includes(q))
      );
    }
    // Sort
    const sorted = [...list];
    switch (sortBy) {
      case 'recently-used':
        sorted.sort((a, b) => {
          if (!a.lastUsedAt && !b.lastUsedAt) return 0;
          if (!a.lastUsedAt) return 1;
          if (!b.lastUsedAt) return -1;
          return b.lastUsedAt.localeCompare(a.lastUsedAt);
        });
        break;
      case 'newest':
        sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        break;
      case 'oldest':
        sorted.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        break;
      case 'alpha':
        sorted.sort((a, b) => a.title.localeCompare(b.title));
        break;
      case 'recently-updated':
        sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        break;
    }
    // Partition: pinned first, then unpinned
    const pinnedSet = new Set(pinnedIds);
    const pinned = sorted.filter(p => pinnedSet.has(p.id));
    const unpinned = sorted.filter(p => !pinnedSet.has(p.id));
    return [...pinned, ...unpinned];
  }, [allPrompts, selectedFolder, selectedTag, scheduleFilter, search, sortBy, pinnedIds]);

  const { highlightedIndex } = useKeyboardNav({
    itemCount: filtered.length,
    searchRef,
    onSelect: (idx) => {
      const prompt = filtered[idx];
      if (prompt) { setEditingPrompt(prompt); setEditorOpen(true); }
    },
    disabled: isMobile || editorOpen,
    resetDeps: [search, selectedFolder, selectedTag, scheduleFilter, sortBy],
  });

  // useRunPrompt says where the prompt went (or why it refused), so no toast here.
  const handleSend = useCallback((prompt: Prompt, target: PromptRunTarget) => {
    if (prompt.variables.length > 0) setFillingVarsFor({ id: prompt.id, target });
    else runPrompt(prompt, undefined, target);
  }, [runPrompt]);

  const handleVarSubmit = useCallback((prompt: Prompt, values: Record<string, string>, target: PromptRunTarget) => {
    runPrompt(prompt, values, target);
    setFillingVarsFor(null);
  }, [runPrompt]);

  const handleCompose = useCallback((prompt: Prompt) => {
    triggerChat(prompt.text, { append: true });
    markUsedMut.mutate(prompt.id);
    showChatNotice('success', 'Added to chat input');
  }, [triggerChat, markUsedMut]);

  // Success is said only once the clipboard took the text. lib/clipboard decides
  // the outcome; the words are this page's, because its shared messages end with
  // "The text is in the composer", which is not true here.
  const handleCopy = useCallback(async (prompt: Prompt) => {
    const outcome = await writeClipboardText(prompt.text);
    if (outcome === 'ok') showToast('success', 'Copied to clipboard');
    else if (outcome === 'absent') showToast('error', 'Not copied: the clipboard needs the secure (https) address -- browsers hide it on plain http.');
    else showToast('error', 'Not copied: the browser refused the clipboard write.');
  }, [showToast]);

  const handleDuplicate = useCallback((prompt: Prompt) => {
    createMut.mutate(
      { title: prompt.title + ' (copy)', text: prompt.text, folder: prompt.folder, tags: prompt.tags },
      {
        onSuccess: (newPrompt) => {
          setEditingPrompt(newPrompt);
          setEditorOpen(true);
          showToast('success', 'Prompt duplicated');
        },
        onError: (err) => showToast('error', err.message),
      }
    );
  }, [createMut, showToast]);

  const handleEditorSave = useCallback((data: { title: string; text: string; folder: string; tags: string[]; schedule?: string; workspace: string; access?: 'read-only' | 'full' }) => {
    const { schedule, ...promptData } = data;
    if (editingPrompt) {
      updateMut.mutate({ id: editingPrompt.id, data: promptData }, {
        onSuccess: () => {
          // Sequence schedule changes after update completes to avoid race conditions
          if (editingPrompt.schedule && !schedule) {
            unscheduleMut.mutate(editingPrompt.id);
          } else if (schedule && schedule !== editingPrompt.schedule) {
            scheduleMut.mutate({ id: editingPrompt.id, schedule });
          }
          setEditorOpen(false); setEditingPrompt(null); showToast('success', 'Prompt updated');
        },
        onError: (err) => showToast('error', err.message),
      });
    } else {
      createMut.mutate(promptData, {
        onSuccess: (newPrompt) => {
          if (schedule) {
            scheduleMut.mutate({ id: newPrompt.id, schedule });
          }
          setEditorOpen(false); showToast('success', 'Prompt created');
        },
        onError: (err) => showToast('error', err.message),
      });
    }
  }, [editingPrompt, createMut, updateMut, scheduleMut, unscheduleMut, showToast]);

  const handleDelete = useCallback(async (prompt: Prompt) => {
    if (!await confirm({
      title: `Delete "${prompt.title}"?`,
      message: 'The prompt and its schedule are removed. This cannot be undone.',
      confirmLabel: 'Delete',
    })) return;
    deleteMut.mutate(prompt.id, {
      onSuccess: () => showToast('success', 'Prompt deleted'),
      onError: (err) => showToast('error', err.message),
    });
  }, [deleteMut, showToast, confirm]);

  const handleSortChange = useCallback((option: SortOption) => {
    setSortBy(option);
    try { localStorage.setItem(SORT_STORAGE_KEY, option); } catch { /* ignore */ }
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed(prev => {
      const next = !prev;
      try { localStorage.setItem(SIDEBAR_KEY, String(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const togglePin = useCallback((id: string) => {
    setPinnedIds(prev => {
      const next = prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id];
      try { localStorage.setItem(PINNED_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  // What the collapsed mobile filter bar reports without being opened.
  const activeFilterLabel = selectedFolder
    ? (selectedTag ? `${selectedFolder} + #${selectedTag}` : selectedFolder)
    : (selectedTag ? `#${selectedTag}` : null);

  if (isLoading) return <PageSkeleton variant="list" count={6} />;

  const clearFilters = () => { setSelectedFolder(null); setSelectedTag(null); };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-heading font-semibold text-fg">Prompts</h1>
        <Button variant="primary" icon={Plus} onClick={() => { setEditingPrompt(null); setEditorOpen(true); }}>
          New
        </Button>
      </div>

      {/* Toolbar: search, schedule segments, sort, and the folder/tag filters
          (a sidebar toggle on desktop, a sheet on a phone). Wraps; never scrolls
          the document sideways. */}
      <div className="flex flex-wrap items-center gap-2">
        {!isMobile && (
          <IconButton
            icon={sidebarCollapsed ? PanelLeftOpen : PanelLeftClose}
            label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!sidebarCollapsed}
            aria-controls="prompt-sidebar"
            onClick={toggleSidebar}
          />
        )}
        <div className="relative flex-1 min-w-48">
          {/* Overlay wrappers, not the Input: a primitive's own position is not
              safe to override (ui/AGENTS.md). */}
          <span className="absolute left-2.5 inset-y-0 z-sticky flex items-center pointer-events-none text-fg-muted">
            <Icon icon={Search} size="sm" />
          </span>
          <Input
            ref={searchRef}
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search prompts"
            aria-label="Search prompts"
            aria-keyshortcuts="/"
            className="pl-8 fine:pr-8"
          />
          <span aria-hidden="true" className="absolute right-2 inset-y-0 z-sticky hidden fine:flex items-center pointer-events-none">
            <kbd className="font-mono text-mini text-fg-muted border border-line rounded px-1">/</kbd>
          </span>
        </div>

        {/* Schedule filter: one-tap segments. */}
        <div role="group" aria-label="Schedule filter" className="inline-flex p-0.5 gap-0.5 rounded-lg bg-surface-2 border border-line">
          {(['all', 'scheduled', 'unscheduled'] as const).map(f => (
            <button
              key={f}
              type="button"
              aria-pressed={scheduleFilter === f}
              onClick={() => setScheduleFilter(f)}
              className={`${SEG} ${scheduleFilter === f ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg'}`}
            >
              {f}
            </button>
          ))}
        </div>

        {/* Sort dropdown */}
        <DropdownMenu
          title="Sort prompts"
          trigger={
            <Button variant="ghost" icon={ArrowDownUp} aria-label={`Sort: ${SORT_LABELS[sortBy]}`} title="Sort prompts" className="coarse:min-w-11">
              {SORT_LABELS[sortBy]}
            </Button>
          }
        >
          {(close) => (
            <>
              {(Object.keys(SORT_LABELS) as SortOption[]).map(option => (
                <button
                  key={option}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sortBy === option}
                  onClick={() => { handleSortChange(option); close(); }}
                  className={`flex w-full items-center gap-2 text-left px-3 min-h-8 coarse:min-h-11 text-body transition-colors hover:bg-surface-2 ${sortBy === option ? 'text-fg font-medium' : 'text-fg-2'}`}
                >
                  <span className="w-3 shrink-0">{sortBy === option && <Icon icon={Check} size="xs" />}</span>
                  {SORT_LABELS[option]}
                </button>
              ))}
            </>
          )}
        </DropdownMenu>

        {/* Phone: folder and tag filters live in a sheet. Opened inline, the
            folder + tag wall was ~15 rows of chips and filled the first screen. */}
        {isMobile && (folders.length > 0 || allTags.length > 0) && (
          <>
            <Button
              variant="ghost"
              icon={SlidersHorizontal}
              aria-haspopup="dialog"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(true)}
            >
              Filters
            </Button>
            {activeFilterLabel && (
              <button
                type="button"
                onClick={clearFilters}
                className={`${PILL} ${pillState(true)} gap-1 min-w-0 max-w-[55%]`}
                aria-label={`Clear filter ${activeFilterLabel}`}
                title="Clear filter"
              >
                <span className="truncate">{activeFilterLabel}</span>
                <Icon icon={X} size="sm" />
              </button>
            )}
          </>
        )}
      </div>

      <div className="flex items-start gap-4">
        {/* Desktop sidebar: folders (with counts; dimmed when nothing in them
            matches) and tags. Collapsed by default and persisted. Not rendered
            while collapsed, so its buttons never sit in the Tab order unseen. */}
        {!isMobile && !sidebarCollapsed && (
          <aside id="prompt-sidebar" aria-label="Folders and tags" className="w-48 shrink-0 space-y-4">
            <div>
              <h2 className="px-2 mb-1 text-cap font-medium text-fg-muted">Folders</h2>
              <div className="space-y-0.5">
                <button
                  type="button"
                  aria-pressed={!selectedFolder}
                  onClick={() => setSelectedFolder(null)}
                  className={`flex w-full items-center gap-2 px-2 h-8 rounded-md text-left text-body transition-colors ${!selectedFolder ? 'bg-surface-2 text-fg font-medium' : 'text-fg-2 hover:bg-surface-2'}`}
                >
                  <span className="flex-1 truncate">All</span>
                  <span className="font-mono tabular-nums text-cap text-fg-muted">{allPrompts.length}</span>
                </button>
                {folders.map(f => {
                  const count = folderCounts[f] || 0;
                  const totalCount = allPrompts.filter(p => p.folder === f).length;
                  const isEmpty = count === 0;
                  return (
                    <button
                      key={f}
                      type="button"
                      aria-pressed={selectedFolder === f}
                      onClick={() => setSelectedFolder(selectedFolder === f ? null : f)}
                      title={f}
                      className={`flex w-full items-center gap-2 px-2 h-8 rounded-md text-left text-body transition-colors ${isEmpty ? 'opacity-50' : ''} ${selectedFolder === f ? 'bg-surface-2 text-fg font-medium' : 'text-fg-2 hover:bg-surface-2'}`}
                    >
                      <span className="flex-1 truncate">{f}</span>
                      <span className="font-mono tabular-nums text-cap text-fg-muted">{totalCount}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {allTags.length > 0 && (
              <div>
                <h2 className="px-2 mb-1.5 text-cap font-medium text-fg-muted">Tags</h2>
                <div className="flex flex-wrap gap-1 px-1">
                  {allTags.map(tag => (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={selectedTag === tag}
                      onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
                      className={`${PILL} ${pillState(selectedTag === tag)}`}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}

        <div className="flex-1 min-w-0 space-y-3">
          {filtered.length === 0 ? (
            <div className="rounded-xl border border-line bg-surface p-8 text-center text-body text-fg-2">
              {allPrompts.length === 0 ? 'No prompts yet. Create one to get started.' : 'No prompts match your filters.'}
            </div>
          ) : (
            <div className="rounded-xl border border-line bg-surface divide-y divide-line overflow-hidden">
              {filtered.map((prompt, promptIdx) => (
                <PromptCard
                  key={prompt.id}
                  prompt={prompt}
                  navIndex={promptIdx}
                  pinned={pinnedSet.has(prompt.id)}
                  highlighted={highlightedIndex === promptIdx}
                  compact={isMobile}
                  onOpen={() => { setEditingPrompt(prompt); setEditorOpen(true); }}
                  onRun={(target) => handleSend(prompt, target)}
                  onCompose={() => handleCompose(prompt)}
                  onCopy={() => { void handleCopy(prompt); }}
                  onRuns={() => setRunsPrompt(prompt)}
                  onTogglePin={() => togglePin(prompt.id)}
                  onDuplicate={() => handleDuplicate(prompt)}
                  onDelete={() => { void handleDelete(prompt); }}
                  onSchedule={(schedule) => scheduleMut.mutate({ id: prompt.id, schedule }, { onSuccess: () => showToast('success', 'Scheduled') })}
                  onUnschedule={() => unscheduleMut.mutate(prompt.id, { onSuccess: () => showToast('success', 'Unscheduled') })}
                  onToggleSchedule={() => {
                    const newStatus = prompt.status === 'Paused' ? 'Pending' : 'Paused';
                    toggleMut.mutate({ id: prompt.id, status: newStatus }, { onSuccess: () => showToast('success', newStatus === 'Paused' ? 'Schedule paused' : 'Schedule resumed') });
                  }}
                >
                  {fillingVarsFor?.id === prompt.id && (
                    <VariableFillForm
                      variables={prompt.variables}
                      onSubmit={values => handleVarSubmit(prompt, values, fillingVarsFor.target)}
                      onCancel={() => setFillingVarsFor(null)}
                    />
                  )}
                </PromptCard>
              ))}
            </div>
          )}
          <p className="text-cap text-fg-muted">
            Run sends to the last chat target. The chevron picks Current chat, General chat, New chat or Add to composer.
            Variables open a fill form first.
          </p>
        </div>
      </div>

      {/* Phone filter sheet: All, folders, #tags. A pick applies at once and
          the sheet stays open, so a folder and a tag can be combined. The
          title and Done are the sheet's pinned `header`; only the chips
          scroll, so a long folder list can never push Done off screen
          (LIBA-01: 1,697px of chips once hid it above the viewport). */}
      {isMobile && filtersOpen && (
        <BottomSheet
          onClose={() => setFiltersOpen(false)}
          label="Filter prompts"
          header={
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-title text-fg">Filters</h2>
              <Button variant="ghost" onClick={() => setFiltersOpen(false)}>Done</Button>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={!selectedFolder && !selectedTag}
                onClick={clearFilters}
                className={`${PILL} ${pillState(!selectedFolder && !selectedTag)}`}
              >
                All
              </button>
            </div>
            {folders.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-cap font-medium text-fg-muted">Folders</h3>
                <div className="flex flex-wrap gap-2">
                  {folders.map(f => (
                    <button
                      key={`folder-${f}`}
                      type="button"
                      aria-pressed={selectedFolder === f}
                      onClick={() => setSelectedFolder(selectedFolder === f ? null : f)}
                      className={`${PILL} ${pillState(selectedFolder === f)}`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {allTags.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-cap font-medium text-fg-muted">Tags</h3>
                <div className="flex flex-wrap gap-2">
                  {allTags.map(tag => (
                    <button
                      key={`tag-${tag}`}
                      type="button"
                      aria-pressed={selectedTag === tag}
                      onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
                      className={`${PILL} ${pillState(selectedTag === tag)}`}
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </BottomSheet>
      )}

      {/* Editor modal */}
      <PromptEditorModal
        isOpen={editorOpen}
        prompt={editingPrompt}
        folders={folders}
        onSave={handleEditorSave}
        onClose={() => { setEditorOpen(false); setEditingPrompt(null); }}
      />

      {/* Runs drawer -- keyed by prompt id so each open remounts fresh state */}
      {runsPrompt && (
        <PromptRunsDrawer
          key={runsPrompt.id}
          prompt={runsPrompt}
          open={!!runsPrompt}
          onClose={() => setRunsPrompt(null)}
        />
      )}
    </div>
  );
}
