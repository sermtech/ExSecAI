import { ChevronRight, ChevronUp, ChevronDown } from 'lucide-react';
import type { RalphLoop } from '../../lib/types';
import { timeAgo } from '../../lib/format';
import { ModeBadge, AgentBadge } from './RalphBadges';
import { getProgressPct, progressText, modeLabel, EMPTY_FILTER_MESSAGE } from './ralph-ui';
import { ListRow } from '../ui/ListRow';
import { LoopActionButtons } from './LoopActionButtons';
import { buildRalphLoopContext } from '../../lib/chat-context';
import { StatusWord } from '../flow/StatusWord';
import { statusWord } from '../flow/status-word';

// Shared list/table types (single source of truth for the page + filter menu).
export type SortKey = 'name' | 'category' | 'mode' | 'agent' | 'progress' | 'lastRun' | 'status' | 'created';
export type GroupBy = 'none' | 'workflow' | 'status' | 'mode' | 'agent';
export type Density = 'comfortable' | 'compact';

/** A RalphLoop plus the workflow context for branches (flattened into one list). */
export type UnifiedLoop = RalphLoop & { _wfFolder?: string; _wfName?: string; _branchName?: string };

export interface LoopFilters {
  search: string;
  status: string;        // 'all' | 'running' | 'idle' | 'complete' | 'failed'
  mode: string;          // 'all' | 'prd' | 'evolve' | 'gan' | 'goal'
  categories: string[];  // multi-select
}

/** Display label for a group key. */
function groupLabel(groupBy: GroupBy, raw: string): string {
  if (groupBy === 'workflow') return raw === '' ? 'Standalone loops' : raw;
  if (groupBy === 'mode') return modeLabel(raw);
  if (groupBy === 'status') return statusWord(raw);
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '--';
}

function groupRawKey(loop: UnifiedLoop, groupBy: GroupBy): string {
  if (groupBy === 'workflow') return loop._wfName || '';
  if (groupBy === 'status') return loop.status;
  if (groupBy === 'mode') return loop.mode || 'prd';
  if (groupBy === 'agent') return loop.agent;
  return '';
}

/** Pin running loops to the top of a list (stable for everything else). */
function pinRunning(loops: UnifiedLoop[]): UnifiedLoop[] {
  return [...loops].sort((a, b) => (a.status === 'running' ? 0 : 1) - (b.status === 'running' ? 0 : 1));
}

// The page root is the `@container` (RalphLoopsPage). Shared by th and td so a
// column never hides its header without its cells.
const HIDE_MODE = '@max-[820px]:hidden';
const HIDE_AGENT = '@max-[1000px]:hidden';

export function LoopListView({
  loops, sortKey, sortAsc, onSort, groupBy = 'none', density = 'comfortable',
  collapsedGroups, onToggleGroup, onSelect, onStart, onStop, onDuplicate,
}: {
  loops: UnifiedLoop[];
  sortKey: SortKey;
  sortAsc: boolean;
  onSort: (key: SortKey) => void;
  groupBy?: GroupBy;
  density?: Density;
  collapsedGroups?: Set<string>;
  onToggleGroup?: (key: string) => void;
  onSelect: (id: string) => void;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  onDuplicate: (loop: RalphLoop) => void;
}) {
  const compact = density === 'compact';

  // Sortable header columns (status / created / category sort via the control-bar dropdown).
  // Name takes what is left, so the optional columns go first as the PAGE'S
  // container narrows (BUILD-01: at a 1024 window Name was 12px wide): Agent /
  // model below 1000px, Mode below 820px, and below 640px the phone list.
  const columns: { key: SortKey; label: string; className: string }[] = [
    { key: 'name', label: 'Name', className: 'text-left' },
    { key: 'mode', label: 'Mode', className: `text-left w-[110px] ${HIDE_MODE}` },
    { key: 'agent', label: 'Agent / model', className: `text-left w-[190px] ${HIDE_AGENT}` },
    { key: 'progress', label: 'Progress', className: 'text-left w-[160px]' },
    { key: 'lastRun', label: 'Last run', className: 'text-left w-[90px]' },
  ];

  if (loops.length === 0) {
    return (
      <div className="rounded-xl border border-line bg-surface-2 p-8 text-center text-fg-muted text-body">
        {EMPTY_FILTER_MESSAGE}
      </div>
    );
  }

  const tdPad = compact ? 'py-1 px-2.5' : 'py-2 px-2.5';

  const renderRow = (loop: UnifiedLoop) => {
    const running = loop.status === 'running';
    const mode = loop.mode || 'prd';
    const pct = getProgressPct(loop);
    const sub = loop._wfName || loop.category || '';
    return (
      <tr
        key={loop.id}
        onClick={() => onSelect(loop.id)}
        className="group cursor-pointer transition-colors hover:bg-[var(--nav-hover-bg)] [&>td]:border-b [&>td]:border-line last:[&>td]:border-b-0"
      >
        {/* Name + status icon + subtitle (status word, workflow or category) */}
        <td className={tdPad}>
          <button
            type="button"
            aria-label={`Open ${loop.name}`}
            onClick={e => { e.stopPropagation(); onSelect(loop.id); }}
            className="flex items-center gap-2.5 min-w-0 w-full min-h-6 text-left rounded-sm focus-visible:outline-2 focus-visible:outline-accent"
          >
            <StatusWord status={loop.status} iconOnly />
            <span className="min-w-0">
              <span className="block text-body font-medium text-fg truncate max-w-[520px]" title={loop.name}>{loop.name}</span>
              {!compact && (
                <span className="block text-cap text-fg-muted truncate max-w-[520px]">
                  {statusWord(loop.status)}{sub && ` · ${sub}`}
                </span>
              )}
            </span>
          </button>
        </td>

        {/* Mode (or the branch's name for workflow branches) */}
        <td className={`${tdPad} ${HIDE_MODE}`}>
          {loop._branchName ? (
            <span title={loop._branchName} className="inline-block max-w-full truncate align-middle px-1.5 py-0.5 rounded-full text-mini font-medium bg-surface-2 text-fg-2">
              {loop._branchName}
            </span>
          ) : (
            <ModeBadge mode={mode} />
          )}
        </td>

        {/* Agent / Model */}
        <td className={`${tdPad} ${HIDE_AGENT}`}>
          <div className="flex items-center gap-1.5 min-w-0">
            <AgentBadge agent={loop.agent} />
            <span className="font-mono text-mini text-fg-muted truncate max-w-[120px]" title={loop.model || 'default'}>{loop.model || 'default'}</span>
          </div>
        </td>

        {/* Progress */}
        <td className={tdPad}>
          <div className="flex items-center gap-2 min-w-[140px]">
            <div className="flex-1 h-1 bg-surface-2 rounded-sm overflow-hidden">
              <div className="h-full rounded-sm bg-fg-2" style={{ width: `${pct}%` }} />
            </div>
            <span className="font-mono text-mini text-fg-muted tabular-nums whitespace-nowrap">
              {progressText(loop) ?? '--'}{running && ` it${loop.currentIteration ?? '?'}`}
            </span>
          </div>
        </td>

        {/* Last run */}
        <td className={tdPad}>
          <span className="font-mono text-cap text-fg-muted tabular-nums whitespace-nowrap">
            {loop.lastRunAt ? timeAgo(loop.lastRunAt) : 'never'}
          </span>
        </td>

        {/* Actions: revealed on row hover or focus with a MOUSE; always shown on a
            touch screen, where there is no hover (Rule H4). */}
        <td className={tdPad} onClick={e => e.stopPropagation()}>
          <LoopActionButtons
            name={loop.name}
            status={loop.status}
            onStart={() => onStart(loop.id)}
            onStop={() => onStop(loop.id)}
            onDuplicate={() => onDuplicate(loop)}
            chatContext={buildRalphLoopContext(loop)}
            iconOnly
            className="justify-end fine:opacity-0 fine:group-hover:opacity-100 fine:group-focus-within:opacity-100 transition-opacity"
          />
        </td>
      </tr>
    );
  };

  const renderPhoneRow = (loop: UnifiedLoop) => {
    const mode = loop.mode || 'prd';
    const progress = progressText(loop);
    const sub = loop._wfName || loop.category || '';
    return (
      <ListRow
        key={loop.id}
        title={loop.name}
        onClick={() => onSelect(loop.id)}
        leading={<StatusWord status={loop.status} iconOnly />}
        subtitle={
          <span className="block min-w-0 truncate">
            {loop._branchName ? 'Workflow branch' : modeLabel(mode)} · {statusWord(loop.status)}
            {progress && <> · <span className="font-mono tabular-nums">{progress}</span></>}
            {' · '}<span className="font-mono">{loop.lastRunAt ? timeAgo(loop.lastRunAt) : 'never run'}</span>
            {sub && ` · ${sub}`}
          </span>
        }
        primary={
          <LoopActionButtons
            name={loop.name}
            status={loop.status}
            onStart={() => onStart(loop.id)}
            onStop={() => onStop(loop.id)}
            onDuplicate={() => onDuplicate(loop)}
            chatContext={buildRalphLoopContext(loop)}
            iconOnly
          />
        }
      />
    );
  };

  // A group's collapse toggle: the same control in the table and the phone list.
  const groupHeader = (rawKey: string, members: UnifiedLoop[], open: boolean, avg: number) => (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => onToggleGroup?.(rawKey)}
      className="flex items-center gap-2.5 w-full min-h-7 coarse:min-h-11 text-left active:opacity-70"
    >
      <ChevronRight className={`w-3.5 h-3.5 text-fg-muted transition-transform ${open ? 'rotate-90' : ''}`} />
      <span className="text-body font-semibold text-fg truncate">{groupLabel(groupBy, rawKey)}</span>
      <span className="font-mono text-cap text-fg-muted tabular-nums">{members.length}</span>
      <span className="ml-auto w-[90px] h-1 bg-surface-2 rounded-sm overflow-hidden" title={`${avg}% average progress`}>
        <span className="block h-full bg-fg-2" style={{ width: `${avg}%` }} />
      </span>
    </button>
  );

  // Build body: flat (running-pinned) or grouped (running-pinned within group).
  let body: React.ReactNode;
  let phoneBody: React.ReactNode;
  if (groupBy === 'none') {
    body = pinRunning(loops).map(renderRow);
    phoneBody = pinRunning(loops).map(renderPhoneRow);
  } else {
    const groups = new Map<string, UnifiedLoop[]>();
    for (const loop of loops) {
      const k = groupRawKey(loop, groupBy);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(loop);
    }
    const rows: React.ReactNode[] = [];
    const phoneRows: React.ReactNode[] = [];
    for (const [rawKey, members] of groups) {
      const open = !collapsedGroups?.has(rawKey);
      const avg = Math.round(members.reduce((s, l) => s + getProgressPct(l), 0) / members.length);
      rows.push(
        <tr key={`grp-${rawKey}`}>
          <td colSpan={6} className="py-1.5 px-2.5 bg-[var(--surface-wash)] border-b border-line">{groupHeader(rawKey, members, open, avg)}</td>
        </tr>,
      );
      phoneRows.push(
        <div key={`grp-${rawKey}`} className="px-3 py-1 bg-[var(--surface-wash)] border-t border-line first:border-t-0">{groupHeader(rawKey, members, open, avg)}</div>,
      );
      if (open) for (const loop of pinRunning(members)) { rows.push(renderRow(loop)); phoneRows.push(renderPhoneRow(loop)); }
    }
    body = rows;
    phoneBody = phoneRows;
  }

  // No overflow-hidden on the wrapper: it would become the sticky scroll
  // container and push the sticky <thead> down by its top offset (overlapping
  // the first row). Letting the document scroll the header keeps it pinned.
  // Below a 640px CONTAINER the phone list (the table's columns cannot fit, so
  // every column after Name and every action sat off-screen past the shell's
  // clip); from 640px the table. Container, not viewport: a docked chat panel
  // narrows the page without changing the window (DESIGN-SYSTEM rule A3).
  return (
    <>
    <div className="@min-[640px]:hidden border border-line rounded-xl bg-surface-2 overflow-hidden">{phoneBody}</div>
    <div className="hidden @min-[640px]:block border border-line rounded-xl bg-surface-2">
      <table className="w-full table-fixed border-separate border-spacing-0">
        <thead>
          <tr>
            {columns.map(col => (
              <th
                key={col.key}
                onClick={() => onSort(col.key)}
                aria-sort={sortKey === col.key ? (sortAsc ? 'ascending' : 'descending') : undefined}
                className={`sticky top-12 z-sticky bg-surface-2 border-b border-line ${col.className} text-cap font-normal py-2 px-2.5 cursor-pointer select-none whitespace-nowrap transition-colors active:opacity-70 first:rounded-tl-xl ${
                  sortKey === col.key ? 'text-fg' : 'text-fg-muted hover:text-fg-2'
                }`}
              >
                <span className="inline-flex items-center gap-1 align-middle">
                  {col.label}
                  {sortKey === col.key && (sortAsc ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />)}
                </span>
              </th>
            ))}
            <th className="sticky top-12 z-sticky bg-surface-2 border-b border-line w-[88px] coarse:w-[120px] rounded-tr-xl"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>{body}</tbody>
      </table>
    </div>
    </>
  );
}
