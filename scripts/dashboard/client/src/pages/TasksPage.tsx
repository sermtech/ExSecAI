import { useState, useRef, useEffect, useCallback } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { useKeyboardNav } from '../hooks/useKeyboardNav';
import {
  Play, Archive, Plus, ArrowUpDown, ChevronDown, Search, Check,
  Pause, X, ListTodo, Columns3, ArrowUpNarrowWide, ArrowDownWideNarrow,
  SlidersHorizontal, SquareCheck,
} from 'lucide-react';
import {
  useTasks, useRunTask, useAbortTask, useUpdateTask,
  useDeleteTask, useDeleteTaskPermanently, useMoveTask, useBrokenSchedules,
} from '../hooks/useTasks';
import { timeAgo, getDisplayName, getTaskLink } from '../lib/format';
import { useProjects } from '../hooks/useProjects';
import { useIsMobile } from '../hooks/useIsMobile';
import { useFavorites, useToggleFavorite } from '../hooks/useFavorites';
import { StatusFilterPills } from '../components/StatusFilterPills';
import { TASK_STATUS_FILTERS, OTHER_STATUS, matchesStatusFilter, statusFilterCount } from '../components/tasks/status-filter';
import { moveTargets, projectLabel, taskProjects } from '../components/tasks/projects';
import { BrokenScheduleBadge } from '../components/tasks/BrokenScheduleBadge';
import { DropdownMenu } from '../components/DropdownMenu';
import { SSEStatusDot } from '../components/SSEStatusDot';
import BottomSheet from '../components/ui/BottomSheet';
import { Button, CONTROL_BASE, VARIANT_CLASS } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { Icon } from '../components/ui/Icon';
import { Input, Select } from '../components/ui/Field';
import { TaskRow, TaskActionsMenu, TaskPrimaryAction } from '../components/tasks/TaskRow';
import { StatusMark, PriorityText } from '../components/tasks/TaskStatus';
import { ViewSwitch } from '../components/tasks/ViewSwitch';
import { archiveMessage, lastRunDate, type TaskRowHandlers } from '../components/tasks/task-actions';
import { useConfirm } from '../contexts/confirm-context-value';
import type { TaskSummary } from '../lib/types';
import { MENU_ROW } from '../components/ui/OverflowMenu';
import { TouchCheckbox } from '../components/ui/TouchCheckbox';

// --- Sort config ---

type SortKey = 'name' | 'status' | 'priority' | 'project' | 'agent' | 'role' |
  'evaluationStatus' | 'schedule' | 'lastRun' | 'createdAt' | 'updatedAt';

const sortKeyLabels: Record<SortKey, string> = {
  name: 'Name', project: 'Project', status: 'Status', priority: 'Priority',
  agent: 'Agent', role: 'Role', evaluationStatus: 'Eval', schedule: 'Schedule',
  lastRun: 'Last Run', createdAt: 'Created', updatedAt: 'Updated',
};

// Sentence case, muted, 12px (calm redesign): no uppercase tracked labels.
const TH_CLASS = 'h-9 px-2 text-left text-cap font-medium text-fg-muted select-none whitespace-nowrap';
// The sort control is a real button (TASKS-33: a clickable <th> was mouse-only
// and the Name header had no accessible name); `aria-sort` stays on the <th>.
const TH_BUTTON = 'inline-flex items-center gap-1 -mx-1 px-1 rounded min-h-7 hover:text-fg-2 transition-colors focus-visible:outline-2 focus-visible:outline-accent';

// A filter chip on the phone (prototype `.chip`): neutral, 44px on a finger.
const CHIP = `${CONTROL_BASE} ${VARIANT_CLASS.ghost} h-8 px-3 gap-1.5 text-body coarse:min-h-11 rounded-full`;

// --- Column config ---

type ColKey = 'name' | 'project' | 'priority' | 'agent' | 'schedule' | 'lastRun';

const ALL_COLUMNS: ColKey[] = ['name', 'project', 'priority', 'agent', 'schedule', 'lastRun'];

const COLUMN_LABELS: Record<ColKey, string> = {
  name: 'Name', project: 'Project', priority: 'Priority',
  agent: 'Agent', schedule: 'Schedule', lastRun: 'Last run',
};

// Optional columns give way by the width of THIS page's own box, not the
// viewport (DESIGN-SYSTEM rule A3): with the chat docked, or a window 1024-1280
// wide, the page is 694-850px while every media query still sees a desktop.
// The table used to need 865px inside an `overflow-hidden` card, so Status, Run
// and the row menu were cut off (TASKS-02). Agent goes first, then Schedule,
// Project, Last run and Priority; Name, Status and the actions never go, and
// Name keeps about 24 characters at the narrowest step.
const COL_HIDE: Record<ColKey, string> = {
  name: '',
  agent: '@max-[60rem]:hidden',
  schedule: '@max-[52rem]:hidden',
  project: '@max-[44rem]:hidden',
  lastRun: '@max-[36rem]:hidden',
  priority: '@max-[30rem]:hidden',
};

// A row's own controls, in visual order: what Left/Right move between.
const ROW_CONTROLS = 'a[href], button, [role="checkbox"]';

function loadVisibleCols(): Set<ColKey> {
  try {
    const saved = localStorage.getItem('tasks.visibleCols');
    if (saved) return new Set(JSON.parse(saved) as ColKey[]);
  } catch { /* ignore */ }
  return new Set(ALL_COLUMNS);
}

// --- Main page ---

export default function TasksPage() {
  const [searchParams] = useSearchParams();
  const isMobile = useIsMobile();
  const [filter, setFilter] = useState(searchParams.get('status') || 'All');
  const [projectFilter, setProjectFilter] = useState(searchParams.get('project') || 'All');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>(() =>
    (localStorage.getItem('tasks.sortKey') as SortKey) || 'name'
  );
  const [sortAsc, setSortAsc] = useState(() => localStorage.getItem('tasks.sortAsc') !== 'false');
  const searchRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Phone only: the table's checkboxes do not exist there, so selection is a
  // mode entered from the "Select" chip (calm redesign, closes the B-010 gap).
  const [selecting, setSelecting] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [visibleCols, setVisibleCols] = useState<Set<ColKey>>(loadVisibleCols);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);

  const toggleCol = useCallback((col: ColKey) => {
    setVisibleCols(prev => {
      const next = new Set(prev);
      if (next.has(col)) next.delete(col); else next.add(col);
      localStorage.setItem('tasks.visibleCols', JSON.stringify([...next]));
      return next;
    });
  }, []);

  // Clear selection on filter/search/project changes
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => { setSelected(new Set()); }, [filter, projectFilter, searchQuery]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Ctrl+F / Cmd+F keyboard shortcut to focus search
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const { data: tasks, isLoading, sseConnected, sseLastUpdate } = useTasks();
  const { data: projects } = useProjects();
  const runMutation = useRunTask();
  const abortMutation = useAbortTask();
  const updateMutation = useUpdateTask();
  const deleteMutation = useDeleteTask();
  const deletePermanentlyMutation = useDeleteTaskPermanently();
  const moveMutation = useMoveTask();
  const confirm = useConfirm();
  const { data: favorites } = useFavorites();
  const toggleFavorite = useToggleFavorite();

  const allProjects = projects ?? [];
  const projectNames = ['All', ...taskProjects(allProjects)];
  const brokenSchedules = useBrokenSchedules();

  const listable = (tasks ?? []).filter(t => t.type !== 'prompt');
  const counts = tasks
    ? listable.reduce((acc, t) => { acc[t.status] = (acc[t.status] || 0) + 1; return acc; }, {} as Record<string, number>)
    : undefined;

  const filtered = listable
    .filter(t => matchesStatusFilter(t.status, filter))
    .filter(t => projectFilter === 'All' || t.project === projectFilter)
    .filter(t => {
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      return (t.name + ' ' + (t.title ?? '') + ' ' + (t.snippet ?? '')).toLowerCase().includes(q);
    });

  const sorted = [...filtered].sort((a, b) => {
    const av = (a as unknown as Record<string, unknown>)[sortKey] ?? '';
    const bv = (b as unknown as Record<string, unknown>)[sortKey] ?? '';
    if ((av === '' || av == null) && (bv === '' || bv == null)) return 0;
    if (av === '' || av == null) return 1;
    if (bv === '' || bv == null) return -1;
    const cmp = String(av).localeCompare(String(bv));
    return sortAsc ? cmp : -cmp;
  });

  const toggleSelected = (name: string, on: boolean) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (on) next.add(name); else next.delete(name);
      return next;
    });
  };

  const { highlightedIndex, setHighlightedIndex } = useKeyboardNav({
    itemCount: sorted.length,
    searchRef,
    onSelect: (idx) => {
      const task = sorted[idx];
      if (task) navigate(getTaskLink(task.name));
    },
    actions: {
      x: (idx) => {
        const task = sorted[idx];
        if (task) toggleSelected(task.name, !selected.has(task.name));
      },
      r: (idx) => {
        const task = sorted[idx];
        if (task) runMutation.mutate(task.name);
      },
    },
    disabled: isMobile || selected.size > 0,
    resetDeps: [filter, projectFilter, searchQuery, sortKey, sortAsc],
  });

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      const next = !sortAsc;
      setSortAsc(next);
      localStorage.setItem('tasks.sortAsc', String(next));
    } else {
      setSortKey(key);
      setSortAsc(true);
      localStorage.setItem('tasks.sortKey', key);
      localStorage.setItem('tasks.sortAsc', 'true');
    }
  };

  const toggleSortDir = () => {
    const next = !sortAsc;
    setSortAsc(next);
    localStorage.setItem('tasks.sortAsc', String(next));
  };

  const favoriteOf = (task: TaskSummary) =>
    (favorites ?? []).find(f => f.type === 'task' && f.ref === task.name);
  const moveTargetsOf = (task: TaskSummary) => moveTargets(allProjects, task.project);

  const makeHandlers = (task: TaskSummary): TaskRowHandlers => ({
    onOpen: () => navigate(getTaskLink(task.name)),
    onToggleFavorite: () => toggleFavorite(
      { type: 'task', ref: task.name, label: task.title || getDisplayName(task.name) },
      favoriteOf(task),
    ),
    onRun: () => runMutation.mutate(task.name),
    onAbort: async () => {
      if (await confirm({
        title: `Stop ${task.name}?`,
        message: 'The running agent session is aborted where it stands.',
        confirmLabel: 'Stop',
      })) abortMutation.mutate(task.name);
    },
    onReset: () => updateMutation.mutate({ name: task.name, data: { status: 'Pending' } }),
    onArchive: async () => {
      if (await confirm({
        title: `Archive "${getDisplayName(task.name)}"?`,
        message: archiveMessage(1),
        confirmLabel: 'Archive',
      })) deleteMutation.mutate(task.name);
    },
    onDeletePermanently: async () => {
      if (await confirm({
        title: `Permanently delete "${getDisplayName(task.name)}"?`,
        message: 'This removes the task file from TASKS/ and cannot be undone.',
        confirmLabel: 'Delete',
      })) deletePermanentlyMutation.mutate(task.name);
    },
    onMove: (targetProject: string) => moveMutation.mutate({ name: task.name, targetProject }),
  });

  const clearSelection = () => setSelected(new Set());
  const endSelecting = () => { setSelecting(false); clearSelection(); };

  const sortMenu = (
    <div className="flex items-center gap-1">
      <DropdownMenu
        title="Sort by"
        trigger={
          <Button variant="ghost" icon={ArrowUpDown} iconEnd={ChevronDown} aria-label={`Sort by ${sortKeyLabels[sortKey]}`}>
            {sortKeyLabels[sortKey]}
          </Button>
        }
      >
        {close => (Object.keys(sortKeyLabels) as SortKey[]).map(key => (
          <button
            key={key}
            type="button"
            role="menuitemradio"
            aria-checked={sortKey === key}
            onClick={() => { toggleSort(key); close(); }}
            className={`${MENU_ROW} justify-between ${sortKey === key ? 'text-fg font-medium' : 'text-fg-2'}`}
          >
            <span>{sortKeyLabels[key]}</span>
            {sortKey === key && <Icon icon={Check} />}
          </button>
        ))}
      </DropdownMenu>
      <IconButton
        icon={sortAsc ? ArrowUpNarrowWide : ArrowDownWideNarrow}
        label={sortAsc ? 'Ascending -- switch to descending' : 'Descending -- switch to ascending'}
        onClick={toggleSortDir}
      />
    </div>
  );

  const searchBox = (
    <div className="relative min-w-0">
      <Icon icon={Search} size="xs" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-muted pointer-events-none" />
      <Input
        ref={searchRef}
        type="text"
        aria-label="Search tasks"
        placeholder="Search tasks"
        value={searchQuery}
        onChange={e => setSearchQuery(e.target.value)}
        className="pl-7 md:pr-14 md:w-56"
      />
      {!isMobile && (
        <kbd className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none font-mono text-mini text-fg-muted border border-line rounded px-1">Ctrl F</kbd>
      )}
    </div>
  );

  const statusLabel = filter;
  const statusCount = counts ? statusFilterCount(counts, filter) : 0;
  const allSelected = sorted.length > 0 && sorted.every(t => selected.has(t.name));

  // CROSS-09: the table is ONE tab stop. Exactly one row is tabbable (the
  // highlighted one, else the first); a row's own controls are reachable with
  // Right/Left from it, never with Tab, so the page is not ~350 stops long.
  // Applied to the DOM because the controls are primitives (Link, IconButton,
  // OverflowMenu's trigger) that do not take a tabIndex; React never sets
  // tabindex on them, so it does not undo this.
  const rovingIdx = highlightedIndex >= 0 && highlightedIndex < sorted.length ? highlightedIndex : 0;
  useEffect(() => {
    tbodyRef.current?.querySelectorAll<HTMLElement>(ROW_CONTROLS).forEach(el => { el.tabIndex = -1; });
  });
  // j/k move the highlight from the page-level handler; when the caret is
  // already on a row, it follows, so the row you act on is the row you see.
  useEffect(() => {
    const tbody = tbodyRef.current;
    if (!tbody || highlightedIndex < 0) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLTableRowElement) || !tbody.contains(active)) return;
    const row = tbody.querySelector<HTMLElement>(`tr[data-nav-index="${highlightedIndex}"]`);
    if (row && row !== active) row.focus();
  }, [highlightedIndex]);

  return (
    <>
    {/* `@container` on this page's own box (rule A3), and NOT on an ancestor of
        the fixed bulk bar below: container-type would make it the bar's
        containing block. */}
    <div className="@container space-y-4">
      {/* Header: large title, one accent action (New task). */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-heading font-semibold">Tasks</h1>
          <SSEStatusDot connected={sseConnected} lastUpdate={sseLastUpdate} />
        </div>
        <div className="flex items-center gap-2">
          {!isMobile && <ViewSwitch current="list" />}
          {/* A link that looks like Button primary md: same base and variant, so
              it cannot drift from the primitive (Button renders a <button>). */}
          <Link
            to="/tasks/new"
            className={`${CONTROL_BASE} ${isMobile ? VARIANT_CLASS.ghost : VARIANT_CLASS.primary} h-8 px-3 gap-1.5 text-body coarse:min-h-11 coarse:text-note`}
          >
            <Icon icon={Plus} /> {isMobile ? 'New' : 'New task'}
          </Link>
        </div>
      </div>

      {isMobile ? (
        <div className="space-y-3">
          <ViewSwitch current="list" full />
          {searchBox}
          {/* Chips WRAP: nothing on this page scrolls the document sideways. */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              aria-label={`Filter and sort: ${statusLabel}${projectFilter !== 'All' ? `, ${projectLabel(projectFilter)}` : ''}, by ${sortKeyLabels[sortKey]}`}
              className={CHIP}
            >
              <Icon icon={SlidersHorizontal} size="sm" />
              {statusLabel} <span className="font-mono tabular-nums text-fg-muted">{statusCount}</span>
              {projectFilter !== 'All' && <span className="text-fg-muted">· {projectLabel(projectFilter)}</span>}
            </button>
            <button
              type="button"
              aria-pressed={selecting}
              onClick={() => (selecting ? endSelecting() : setSelecting(true))}
              className={`${CHIP} ${selecting ? 'bg-surface-2 text-fg' : ''}`}
            >
              <Icon icon={selecting ? Check : SquareCheck} size="sm" />
              {selecting ? 'Done' : 'Select'}
            </button>
            {selecting && sorted.length > 0 && (
              <button
                type="button"
                onClick={() => (allSelected ? clearSelection() : setSelected(new Set(sorted.map(t => t.name))))}
                className={CHIP}
              >
                {allSelected ? 'Select none' : 'Select all'}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 justify-between">
          <StatusFilterPills active={filter} onChange={setFilter} counts={counts} className="min-w-0" />
          {/* gap-2 keeps touch targets 8px apart (Rule S1). */}
          <div className="flex flex-wrap items-center gap-2 max-w-full">
            {searchBox}
            {/* The wrapper sets the width: Select carries w-full, and a caller
                className cannot override a primitive's size (ui/AGENTS.md). */}
            {projectNames.length > 2 && (
              <div className="min-w-0 max-w-full">
                <Select aria-label="Filter by project" value={projectFilter} onChange={e => setProjectFilter(e.target.value)}>
                  {projectNames.map(p => (
                    <option key={p} value={p}>{p === 'All' ? 'All projects' : projectLabel(p)}</option>
                  ))}
                </Select>
              </div>
            )}
            {sortMenu}
            <DropdownMenu
              title="Columns"
              trigger={<IconButton icon={Columns3} label="Choose columns" />}
            >
              {() => (
                <div className="px-1 py-1">
                  <div className="px-3 py-1 text-cap font-medium text-fg-muted">Columns</div>
                  {ALL_COLUMNS.map(col => (
                    <label key={col} className="flex items-center gap-2 px-3 min-h-8 coarse:min-h-11 text-body text-fg-2 hover:bg-surface-2 cursor-pointer rounded">
                      <TouchCheckbox
                        checked={visibleCols.has(col)}
                        disabled={col === 'name'}
                        onChange={() => { if (col !== 'name') toggleCol(col); }}
                      />
                      {COLUMN_LABELS[col]}
                    </label>
                  ))}
                </div>
              )}
            </DropdownMenu>
          </div>
        </div>
      )}

      {/* Task list - mobile or desktop */}
      {isMobile ? (
        // No per-page room for the chat FAB: the shell's content column
        // reserves it for every page (Layout.tsx, design Rule A2).
        // While the floating bulk bar shows, the list ends with room for it, so
        // the last row can still be reached and tapped (TASKS-09).
        <div className={selected.size > 0 ? 'pb-20' : undefined}>
          {isLoading && (
            <div className="space-y-1">
              {Array.from({ length: 5 }).map((_, i) => <div key={i} className="skeleton h-14 w-full rounded-lg" />)}
            </div>
          )}
          {sorted.length > 0 && (
            <div className="rounded-xl border border-line bg-surface overflow-hidden">
              {sorted.map(task => (
                <TaskRow
                  key={task.name}
                  task={task}
                  favorited={!!favoriteOf(task)}
                  moveTargets={moveTargetsOf(task)}
                  handlers={makeHandlers(task)}
                  selecting={selecting}
                  selected={selected.has(task.name)}
                  onSelectedChange={on => toggleSelected(task.name, on)}
                  brokenSchedule={brokenSchedules.get(task.name)}
                />
              ))}
            </div>
          )}
          {!isLoading && sorted.length === 0 && (
            <div className="px-4 py-8 text-center text-fg-muted">No tasks found</div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-line bg-surface overflow-hidden">
            {(() => {
              const dynColSpan = 3 + visibleCols.size; // checkbox + status + visible cols + actions
              const sortMap: Record<ColKey, SortKey> = {
                name: 'name', project: 'project', priority: 'priority',
                agent: 'agent', schedule: 'schedule', lastRun: 'lastRun',
              };
              const sortArrow = (key: SortKey) => sortKey === key
                ? <Icon icon={sortAsc ? ArrowUpNarrowWide : ArrowDownWideNarrow} size="xs" />
                : null;

              // Row keys (CROSS-09). On the row: Up/Down move between rows,
              // Enter opens, Right steps into the row's controls. On a control:
              // Left/Right move between them, Escape (or Left from the first)
              // returns to the row, and Enter/Space stay the control's own.
              // Handled keys stop here so the page-level j/k handler does not
              // move the highlight a second time.
              const handleRowKeyDown = (e: React.KeyboardEvent<HTMLTableRowElement>, link: string) => {
                const row = e.currentTarget;
                const done = () => { e.preventDefault(); e.stopPropagation(); };
                const focusRow = (r: Element | null) => { if (r instanceof HTMLElement && r.dataset.navIndex !== undefined) r.focus(); };
                const controls = [...row.querySelectorAll<HTMLElement>(ROW_CONTROLS)];
                if (e.target === row) {
                  if (e.key === 'Enter') { done(); navigate(link); return; }
                  if (e.key === 'ArrowDown') { done(); focusRow(row.nextElementSibling); return; }
                  if (e.key === 'ArrowUp') { done(); focusRow(row.previousElementSibling); return; }
                  if (e.key === 'ArrowRight' && controls.length > 0) { done(); controls[0].focus(); }
                  return;
                }
                const i = controls.indexOf(e.target as HTMLElement);
                if (i < 0) return;
                if (e.key === 'ArrowRight') { done(); controls[Math.min(i + 1, controls.length - 1)].focus(); return; }
                if (e.key === 'ArrowLeft') { done(); (i === 0 ? row : controls[i - 1]).focus(); return; }
                if (e.key === 'Escape') { done(); row.focus(); return; }
                if (e.key === 'ArrowDown') { done(); focusRow(row.nextElementSibling); return; }
                if (e.key === 'ArrowUp') { done(); focusRow(row.previousElementSibling); }
              };

              const cols = ALL_COLUMNS.filter(c => visibleCols.has(c));

              return (
              <table className="w-full text-body">
              <thead className="sticky top-0 z-sticky">
                <tr className="border-b border-line bg-surface">
                  <th className="h-9 pl-3 pr-1 w-8">
                    <TouchCheckbox
                      aria-label="Select all tasks"
                      checked={sorted.length > 0 && selected.size === sorted.length}
                      onChange={on => {
                        if (on) setSelected(new Set(sorted.map(t => t.name)));
                        else clearSelection();
                      }}
                    />
                  </th>
                  {cols.map(col => (
                    <th key={col} className={`${TH_CLASS} ${COL_HIDE[col]}`}
                      aria-sort={sortKey === sortMap[col] ? (sortAsc ? 'ascending' : 'descending') : undefined}>
                      <button type="button" onClick={() => toggleSort(sortMap[col])} className={TH_BUTTON}>
                        {COLUMN_LABELS[col]} {sortArrow(sortMap[col])}
                      </button>
                    </th>
                  ))}
                  <th className={TH_CLASS}
                    aria-sort={sortKey === 'status' ? (sortAsc ? 'ascending' : 'descending') : undefined}>
                    <button type="button" onClick={() => toggleSort('status')} className={TH_BUTTON}>
                      Status {sortArrow('status')}
                    </button>
                  </th>
                  <th className="h-9 px-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody ref={tbodyRef} className="divide-y divide-line">
                {isLoading && Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={dynColSpan} className="px-3 py-2"><div className="skeleton h-4 w-full" /></td>
                  </tr>
                ))}
                {sorted.map((task, rowIdx) => {
                  const taskName = task.title || getDisplayName(task.name);
                  const link = getTaskLink(task.name);
                  const handlers = makeHandlers(task);
                  const lastRun = lastRunDate(task.lastRun);
                  const fullDate = lastRun ? lastRun.toLocaleString() : '';
                  const isHighlighted = highlightedIndex === rowIdx;
                  const isSelected = selected.has(task.name);
                  const broken = brokenSchedules.get(task.name);
                  return (
                    <tr
                      key={task.name}
                      tabIndex={rowIdx === rovingIdx ? 0 : -1}
                      data-nav-index={rowIdx}
                      onFocus={e => { if (e.target === e.currentTarget && highlightedIndex !== rowIdx) setHighlightedIndex(rowIdx); }}
                      onKeyDown={e => handleRowKeyDown(e, link)}
                      className={`h-[42px] focus:outline-none focus:bg-surface-2 transition-colors ${isSelected ? 'bg-accent/10' : 'hover:bg-surface-2'}${isHighlighted ? ' ring-1 ring-inset ring-accent' : ''}`}
                    >
                      <td className="pl-3 pr-1">
                        <TouchCheckbox
                          aria-label={`Select ${taskName}`}
                          checked={isSelected}
                          onChange={on => toggleSelected(task.name, on)}
                        />
                      </td>
                      {cols.map(col => {
                        switch (col) {
                          // Name - always visible. max-w-0 + w-full makes this the
                          // column that GIVES: without it a long name sized the
                          // column to its full text and pushed Last run and the
                          // actions past the table's clip at 1440.
                          case 'name': return (
                            <td key={col} className="px-2 max-w-0 w-full">
                              <span className="flex items-center gap-2 min-w-0">
                                <Link to={link} className="block truncate font-medium text-fg hover:underline underline-offset-2" title={taskName}>
                                  {taskName}
                                </Link>
                                {broken && <BrokenScheduleBadge parseError={broken} className="shrink-0" />}
                              </span>
                            </td>
                          );
                          case 'project': return (
                            <td key={col} className={`px-2 whitespace-nowrap text-cap text-fg-muted ${COL_HIDE.project}`}>{task.project ? projectLabel(task.project) : '--'}</td>
                          );
                          case 'priority': return (
                            <td key={col} className={`px-2 whitespace-nowrap ${COL_HIDE.priority}`}><PriorityText priority={task.priority} /></td>
                          );
                          case 'agent': return (
                            <td key={col} className={`px-2 whitespace-nowrap font-mono text-cap text-fg-muted ${COL_HIDE.agent}`}>{task.agent || '--'}</td>
                          );
                          case 'schedule': return (
                            <td key={col} className={`px-2 font-mono text-cap text-fg-muted truncate max-w-[140px] ${COL_HIDE.schedule}`} title={task.schedule || undefined}>
                              {task.schedule || '--'}
                            </td>
                          );
                          case 'lastRun': return (
                            <td key={col} className={`px-2 font-mono tabular-nums text-cap text-fg-muted whitespace-nowrap ${COL_HIDE.lastRun}`} title={fullDate}>
                              {lastRun ? timeAgo(task.lastRun) : '--'}
                            </td>
                          );
                          default: return null;
                        }
                      })}
                      <td className="px-2 whitespace-nowrap align-middle"><StatusMark status={task.status} className="align-middle" /></td>
                      {/* Actions: Run/Stop as a quiet icon, the rest behind "..."
                          (Rule H4: they used to appear only on hover). */}
                      <td className="px-2">
                        <div className="flex items-center justify-end gap-1">
                          <TaskPrimaryAction task={task} name={taskName} handlers={handlers} compact />
                          <TaskActionsMenu
                            task={task}
                            name={taskName}
                            favorited={!!favoriteOf(task)}
                            moveTargets={moveTargetsOf(task)}
                            handlers={handlers}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!isLoading && sorted.length === 0 && (
                  <tr>
                    <td colSpan={dynColSpan} className="px-4 py-12 text-center">
                      <Icon icon={ListTodo} size="lg" className="text-fg-muted mx-auto mb-2" />
                      <p className="text-fg-2 text-body">No tasks found</p>
                      <p className="text-fg-muted text-cap mt-1">Try adjusting your filters</p>
                    </td>
                  </tr>
                )}
              </tbody>
              </table>
              );
            })()}
        </div>
      )}

    </div>

      {/* Phone: status, project and sort in ONE sheet (calm redesign). */}
      {isMobile && sheetOpen && (
        <BottomSheet label="Filter and sort tasks" onClose={() => setSheetOpen(false)}>
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-title">Filter and sort</h2>
              <Button variant="ghost" onClick={() => setSheetOpen(false)}>Close</Button>
            </div>
            <div role="radiogroup" aria-label="Status" className="rounded-xl border border-line bg-surface divide-y divide-line">
              {TASK_STATUS_FILTERS.map(s => {
                const n = counts ? statusFilterCount(counts, s) : 0;
                if (s === OTHER_STATUS && n === 0 && filter !== s) return null;
                return (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={filter === s}
                    onClick={() => { setFilter(s); setSheetOpen(false); }}
                    className="w-full flex items-center justify-between gap-2 px-4 min-h-12 text-left text-note active:bg-surface-2"
                  >
                    <span className={filter === s ? 'text-fg font-medium' : 'text-fg-2'}>{s}</span>
                    <span className="flex items-center gap-2">
                      <span className="font-mono tabular-nums text-cap text-fg-muted">{n}</span>
                      {filter === s && <Icon icon={Check} size="sm" className="text-fg" />}
                    </span>
                  </button>
                );
              })}
            </div>
            {projectNames.length > 2 && (
              <Select aria-label="Filter by project" value={projectFilter} onChange={e => setProjectFilter(e.target.value)}>
                {projectNames.map(p => (
                  <option key={p} value={p}>{p === 'All' ? 'All projects' : projectLabel(p)}</option>
                ))}
              </Select>
            )}
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <Select aria-label="Sort by" value={sortKey} onChange={e => toggleSort(e.target.value as SortKey)}>
                  {(Object.keys(sortKeyLabels) as SortKey[]).map(k => <option key={k} value={k}>Sort by {sortKeyLabels[k]}</option>)}
                </Select>
              </div>
              <IconButton
                icon={sortAsc ? ArrowUpNarrowWide : ArrowDownWideNarrow}
                label={sortAsc ? 'Ascending -- switch to descending' : 'Descending -- switch to ascending'}
                onClick={toggleSortDir}
              />
            </div>
          </div>
        </BottomSheet>
      )}

      {/* Floating bulk action bar (prototype `.bulk`): neutral, above the tab bar on a phone. */}
      {selected.size > 0 && (
        <div
          role="toolbar"
          aria-label="Bulk actions"
          className={`fixed z-dropdown bottom-6 max-lg:bottom-[calc(5.5rem+env(safe-area-inset-bottom))] flex items-center gap-1 pl-4 max-lg:pl-3 pr-1.5 max-lg:pr-1 py-1.5 rounded-xl bg-surface-2 border border-line-strong shadow-lg ${
            isMobile ? 'left-2 right-2 justify-between' : 'left-1/2 -translate-x-1/2'
          }`}
        >
          <span className="text-body font-medium text-fg mr-2 whitespace-nowrap">{selected.size} selected</span>
          <Button
            variant="ghost"
            icon={isMobile ? undefined : Play}
            onClick={() => { selected.forEach(name => runMutation.mutate(name)); endSelecting(); }}
          >
            Run
          </Button>
          <Button
            variant="ghost"
            icon={isMobile ? undefined : Pause}
            onClick={() => { selected.forEach(name => updateMutation.mutate({ name, data: { status: 'Paused' } })); endSelecting(); }}
          >
            Pause
          </Button>
          <Button
            variant="ghost"
            icon={isMobile ? undefined : Archive}
            onClick={() => { void (async () => {
              if (await confirm({
                title: `Archive ${selected.size} task(s)?`,
                message: archiveMessage(selected.size),
                confirmLabel: 'Archive',
              })) { selected.forEach(name => deleteMutation.mutate(name)); endSelecting(); }
            })(); }}
          >
            Archive
          </Button>
          {/* On a phone the Done chip ends selection; an X here did not fit at 375. */}
          {!isMobile && <IconButton icon={X} label="Clear selection" onClick={clearSelection} />}
        </div>
      )}
    </>
  );
}
