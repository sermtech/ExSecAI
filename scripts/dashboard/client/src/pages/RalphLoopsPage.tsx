import { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { Repeat, Plus, ArrowLeft, Pencil, Play, Square, Trash2, Save, FileText, Terminal as TermIcon, CheckCircle, FolderOpen, Files, RotateCcw, Compass, Copy, Search, LayoutGrid, Columns3, Table, Rows3, Rows2, ArrowUp, ArrowDown, ArrowDownUp, Target, type LucideIcon } from 'lucide-react';
import { isEditableElement } from '../hooks/useHotkey';
import { useIsMobile } from '../hooks/useIsMobile';
import { usePageTitle } from '../hooks/usePageTitle';
import BottomSheet from '../components/ui/BottomSheet';
import ModelPicker from '../components/ModelPicker';
import ClaudeCodeModelInput from '../components/ClaudeCodeModelInput';
import { useModels } from '../hooks/useModels';
import {
  useRalphLoop, useRalphLoopOutput, useRalphLoopProgress,
  useUpdateRalphLoop, useDeleteRalphLoop, useStartRalphLoop,
  useStopRalphLoop, useResetRalphLoop, useRalphLoopsGrouped,
  useRalphLoopLiveState,
} from '../hooks/useRalphLoops';
import type { RalphLoop } from '../lib/types';
import { useLogStream } from '../hooks/useLogStream';
import { ActivityCardStream } from '../components/logs/ActivityCardStream';
import { EvolveTab } from '../components/ralph/EvolveTab';
import { GanTab } from '../components/ralph/GanTab';
import { PrdTab } from '../components/ralph/PrdTab';
import { GoalTab } from '../components/ralph/GoalTab';
import { SteeringTab } from '../components/ralph/SteeringTab';
import { RalphFilesTab } from '../components/ralph/RalphFilesTab';
import { StatusBadge, ModeBadge, AgentBadge } from '../components/ralph/RalphBadges';
import { getProgressPct, detailTabsFor, SORT_OPTIONS, GROUP_OPTIONS, type DetailTab } from '../components/ralph/ralph-ui';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { OverflowMenu } from '../components/ui/OverflowMenu';
import { Field, Input, Select } from '../components/ui/Field';
import { NewLoopFlow } from '../components/ralph/NewLoopFlow';
import { DuplicateLoopModal } from '../components/ralph/DuplicateLoopModal';
import { ChatWithThis } from '../components/ChatWithThis';
import { SSEStatusDot } from '../components/SSEStatusDot';
import { StatusCount } from '../components/flow/StatusWord';
import { buildRalphLoopContext, buildRalphLoopsPageContext } from '../lib/chat-context';
import { LoopGridView } from '../components/ralph/LoopGridView';
import { LoopListView, type SortKey, type GroupBy, type Density, type UnifiedLoop, type LoopFilters } from '../components/ralph/LoopListView';
import { LoopFilterMenu } from '../components/ralph/LoopFilterMenu';
import { LoopModeChips } from '../components/ralph/LoopModeChips';
import { useConfirm } from '../contexts/confirm-context-value';

const TAB_META: Record<DetailTab, { icon: LucideIcon; label: string }> = {
  prd: { icon: FileText, label: 'PRD' },
  evolve: { icon: Repeat, label: 'Evolve' },
  gan: { icon: Columns3, label: 'GAN' },
  goal: { icon: Target, label: 'Goal' },
  steering: { icon: Compass, label: 'Steering' },
  progress: { icon: CheckCircle, label: 'Progress' },
  output: { icon: TermIcon, label: 'Output' },
  files: { icon: Files, label: 'Files' },
};

const ALL_TABS = Object.keys(TAB_META) as DetailTab[];
const MODE_TABS: DetailTab[] = ['prd', 'evolve', 'gan', 'goal'];

/** One label + value pair of the configuration card. */
function ConfigItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-cap text-fg-muted mb-0.5">{label}</div>
      <div className="text-body text-fg min-w-0">{children}</div>
    </div>
  );
}

function LoopDetailView({ loopId, onBack }: { loopId: string; onBack: () => void }) {
  const { data: loop } = useRalphLoop(loopId);
  const isRunning = loop?.status === 'running';
  // Single SSE subscription feeds loop/evolve/progress caches for this detail view.
  useRalphLoopLiveState(loopId, true);
  const { data: outputData } = useRalphLoopOutput(loopId, true);
  const { data: progressData } = useRalphLoopProgress(loopId, true);
  const { models } = useModels();

  const isEvolve = loop?.mode === 'evolve';
  const isGan = loop?.mode === 'gan';
  const isGoal = loop?.mode === 'goal';

  const sseUrl = isRunning ? `/api/ralph-loops/${encodeURIComponent(loopId)}/output/stream` : null;
  const { lines: sseLines, connected: sseConnected } = useLogStream(sseUrl);

  const mergedOutputLines = useMemo(() => {
    if (sseConnected && sseLines.length > 0) return sseLines;
    return outputData?.lines || [];
  }, [sseConnected, sseLines, outputData?.lines]);

  const traceUrl = isRunning
    ? `/api/ralph-loops/${encodeURIComponent(loopId)}/trace/stream`
    : null;

  const tabKeys = detailTabsFor(loop?.mode);
  const ownTab = tabKeys[0];
  const [chosenTab, setTab] = useState<DetailTab>(() => {
    try {
      const saved = localStorage.getItem('ralphLoops.tab');
      if (saved && (ALL_TABS as string[]).includes(saved)) return saved as DetailTab;
    } catch { /* ignore */ }
    return 'prd';
  });
  // A mode-specific tab that does not belong to this loop's mode shows the
  // mode's own tab instead. Derived at render rather than corrected by an
  // effect, which used to render the wrong tab once and then set state.
  const tab: DetailTab = loop && MODE_TABS.includes(chosenTab) && chosenTab !== ownTab ? ownTab : chosenTab;
  useEffect(() => {
    try { localStorage.setItem('ralphLoops.tab', tab); } catch { /* ignore */ }
  }, [tab]);

  const [editingConfig, setEditingConfig] = useState(false);
  const [configDraft, setConfigDraft] = useState<{ agent: RalphLoop['agent']; model: string | null; maxIterations: number; directory: string; stuckThreshold: number; category: string; runtime: 'pi' | 'claude-code' }>({ agent: 'pi', model: null, maxIterations: 10, directory: '', stuckThreshold: 3, category: '', runtime: 'pi' });

  const startMut = useStartRalphLoop();
  const stopMut = useStopRalphLoop();
  const resetMut = useResetRalphLoop();
  const deleteMut = useDeleteRalphLoop();
  const updateMut = useUpdateRalphLoop();
  const confirm = useConfirm();
  const [showDuplicate, setShowDuplicate] = useState(false);
  usePageTitle(loop?.name);

  if (!loop) {
    return <div className="rounded-xl border border-line bg-surface-2 p-8 text-center text-fg-muted">Loading...</div>;
  }

  const handleStartEditConfig = () => {
    setConfigDraft({
      agent: loop.agent,
      model: loop.model || null,
      maxIterations: loop.maxIterations,
      directory: loop.directory,
      stuckThreshold: loop.stuckThreshold || 3,
      category: loop.category || '',
      runtime: loop.runtime || (loop.agent === 'claude' ? 'claude-code' : 'pi'),
    });
    setEditingConfig(true);
  };

  const handleSaveConfig = () => {
    const { runtime, ...rest } = configDraft;
    const data = isGan
      ? { ...rest, category: rest.category || null, runtime }
      : { ...rest, category: rest.category || null };
    updateMut.mutate({ id: loopId, data }, {
      onSuccess: () => setEditingConfig(false),
    });
  };

  const handleDelete = async () => {
    if (await confirm({
      title: 'Delete this loop?',
      message: 'Config and log files will be removed. PRD/evolve files in the target directory will be kept.',
      confirmLabel: 'Delete',
    })) {
      deleteMut.mutate(loopId, { onSuccess: () => onBack() });
    }
  };

  const hasStuckThreshold = isEvolve || isGoal;
  const taskFileLabel = isEvolve ? 'Evolve file' : isGoal ? 'Goal file' : 'PRD file';
  const taskFile = isEvolve ? (loop.evolveFile || 'evolve.md') : isGoal ? (loop.goalFile || 'goal.md') : loop.prdFile;

  return (
    <div className="space-y-5">
      {/* Header. Below lg it is two rows -- back + name, then the actions wrapping
          under it -- because one row held 5 actions beside a name that had
          already shrunk to zero width (the badges drew over Start). */}
      <div className="space-y-3">
        <div className="flex items-start gap-2 min-w-0">
          <IconButton icon={ArrowLeft} label="Back to all loops" variant="ghost" onClick={onBack} className="shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
              <h1 className="text-heading font-semibold text-fg truncate min-w-0" title={loop.name}>{loop.name}</h1>
              <ModeBadge mode={loop.mode || 'prd'} />
              <StatusBadge status={loop.status} />
              {loop.category && <span className="text-cap text-fg-muted">{loop.category}</span>}
            </div>
            <div className="font-mono text-cap text-fg-muted truncate mt-0.5" title={loop.directory}>{loop.directory}</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {isRunning ? (
            <Button size="sm" variant="secondary" icon={Square} onClick={() => stopMut.mutate(loopId)} disabled={stopMut.isPending}>Stop</Button>
          ) : (
            <Button size="sm" variant="primary" icon={Play} onClick={() => startMut.mutate(loopId)} disabled={startMut.isPending}>Start</Button>
          )}
          {!isRunning && (
            <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => resetMut.mutate(loopId)} disabled={resetMut.isPending}>Reset</Button>
          )}
          {!isRunning && (
            <Button size="sm" variant="ghost" icon={Copy} onClick={() => setShowDuplicate(true)}>Duplicate</Button>
          )}
          <ChatWithThis context={buildRalphLoopContext(loop)} />
          <OverflowMenu
            label={loop.name}
            actions={[{ label: 'Delete loop', icon: Trash2, danger: true, disabled: deleteMut.isPending, onSelect: () => { void handleDelete(); } }]}
          />
        </div>
      </div>

      {/* Config section */}
      <section aria-label="Configuration" className="rounded-xl border border-line bg-surface-2 p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-body font-semibold text-fg">Configuration</h2>
          {!editingConfig ? (
            <Button size="sm" variant="ghost" icon={Pencil} onClick={handleStartEditConfig} disabled={isRunning} aria-label="Edit configuration">
              Edit
            </Button>
          ) : (
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditingConfig(false)}>Cancel</Button>
              {/* Secondary: Start holds this view's one accent fill (BUILD-16). */}
              <Button size="sm" variant="secondary" icon={Save} onClick={handleSaveConfig} loading={updateMut.isPending}>Save</Button>
            </div>
          )}
        </div>

        {!editingConfig ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3">
            <ConfigItem label="Agent"><AgentBadge agent={loop.agent} /></ConfigItem>
            <ConfigItem label="Model">
              <span className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="font-mono text-cap break-all">{loop.model || 'Global default'}</span>
                {loop.model && !isRunning && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => updateMut.mutate({ id: loopId, data: { model: null } })}
                    title="Remove per-loop model override and use global default"
                    aria-label="Clear the per-loop model override"
                  >
                    clear
                  </Button>
                )}
              </span>
              {loop.effectiveModel && (
                <span className="block text-mini text-fg-muted mt-0.5">Effective: <span className="font-mono">{loop.effectiveModel}</span></span>
              )}
            </ConfigItem>
            <ConfigItem label="Max iterations"><span className="font-mono tabular-nums">{loop.maxIterations}</span></ConfigItem>
            {hasStuckThreshold && (
              <ConfigItem label="Stuck threshold"><span className="font-mono tabular-nums">{loop.stuckThreshold || 3}</span></ConfigItem>
            )}
            <ConfigItem label={taskFileLabel}><span className="block font-mono text-cap truncate" title={taskFile}>{taskFile}</span></ConfigItem>
            <ConfigItem label="Category">{loop.category || '--'}</ConfigItem>
            <ConfigItem label="Created"><span className="font-mono tabular-nums">{new Date(loop.createdAt).toLocaleDateString()}</span></ConfigItem>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {!isGan && (
              <Field label="Agent">
                <Select
                  value={configDraft.agent}
                  onChange={e => setConfigDraft(d => ({ ...d, agent: e.target.value as RalphLoop['agent'] }))}
                >
                  <option value="pi">Pi</option>
                  <option value="claude">Claude</option>
                  <option value="generic">Generic CLI</option>
                </Select>
              </Field>
            )}
            {isGan && (
              <div>
                <div className="text-cap text-fg-muted mb-0.5" id="loop-engine-label">Engine</div>
                <div role="group" aria-labelledby="loop-engine-label" className="flex gap-1.5">
                  {([
                    { k: 'pi', label: 'Pi SDK' },
                    { k: 'claude-code', label: 'Claude Code' },
                  ] as const).map(opt => (
                    <Button
                      key={opt.k}
                      size="sm"
                      variant="secondary"
                      pressed={configDraft.runtime === opt.k}
                      className="flex-1"
                      onClick={() => setConfigDraft(d => ({
                        ...d,
                        runtime: opt.k,
                        agent: opt.k === 'claude-code' ? 'claude' : 'pi',
                        model: null,
                      }))}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {configDraft.agent === 'pi' && (
              <div>
                <label className="text-cap text-fg-muted mb-0.5 block">Model</label>
                <ModelPicker
                  value={configDraft.model}
                  onChange={spec => setConfigDraft(d => ({ ...d, model: spec }))}
                  models={models}
                  placeholder="Global default"
                  compact
                />
              </div>
            )}
            {configDraft.agent === 'claude' && (
              <div className="col-span-2 sm:col-span-2">
                <label className="text-cap text-fg-muted mb-0.5 block">Model (Claude Code)</label>
                <ClaudeCodeModelInput
                  value={configDraft.model}
                  onChange={spec => setConfigDraft(d => ({ ...d, model: spec }))}
                  compact
                />
              </div>
            )}
            <Field label="Max iterations">
              <Input
                type="number"
                value={configDraft.maxIterations}
                onChange={e => setConfigDraft(d => ({ ...d, maxIterations: parseInt(e.target.value) || 10 }))}
                min={1}
                max={200}
                className="font-mono tabular-nums"
              />
            </Field>
            {hasStuckThreshold && (
              <Field label="Stuck threshold">
                <Input
                  type="number"
                  value={configDraft.stuckThreshold}
                  onChange={e => setConfigDraft(d => ({ ...d, stuckThreshold: parseInt(e.target.value) || 3 }))}
                  min={1}
                  max={20}
                  className="font-mono tabular-nums"
                />
              </Field>
            )}
            <Field label="Category">
              <Input
                value={configDraft.category}
                onChange={e => setConfigDraft(d => ({ ...d, category: e.target.value }))}
                placeholder="e.g. Lectures, Business, Trading"
              />
            </Field>
            <Field label="Directory" className="col-span-2 sm:col-span-1">
              <Input
                value={configDraft.directory}
                onChange={e => setConfigDraft(d => ({ ...d, directory: e.target.value }))}
                className="font-mono"
              />
            </Field>
          </div>
        )}
      </section>

      {/* Tabs */}
      {/* Five tabs at 375px only fit without their icons, so the icons hide below
          sm and the row wraps rather than scrolling past the shell's clip. */}
      <div role="tablist" className="flex flex-wrap items-center gap-x-1 sm:gap-x-5 border-b border-line">
        {tabKeys.map(key => {
          const t = TAB_META[key];
          return (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`-mb-px px-2 sm:px-0 h-9 coarse:h-11 text-body border-b-2 transition-colors flex items-center gap-1.5 shrink-0 whitespace-nowrap active:opacity-70 ${
                tab === key
                  ? 'border-fg text-fg font-medium'
                  : 'border-transparent text-fg-muted hover:text-fg-2'
              }`}
            >
              <t.icon className="w-3.5 h-3.5 max-sm:hidden" aria-hidden="true" /> {t.label}
              {key === 'output' && sseConnected && (
                // The page's one pulse: output is streaming right now.
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-ok animate-pulse" title="Live streaming" />
              )}
            </button>
          );
        })}
      </div>

      {/* Tab content */}
      {tab === 'evolve' && isEvolve && <EvolveTab loopId={loopId} />}
      {tab === 'gan' && isGan && <GanTab loopId={loopId} />}
      {tab === 'goal' && isGoal && <GoalTab loop={loop} />}
      {tab === 'prd' && !isEvolve && !isGan && !isGoal && <PrdTab loopId={loopId} />}
      {tab === 'steering' && <SteeringTab loopId={loopId} />}

      {tab === 'progress' && (
        <div className="rounded-xl border border-line bg-surface-2 p-4 max-h-[500px] overflow-y-auto">
          {progressData?.content ? (
            <pre className="text-body text-fg-2 whitespace-pre-wrap font-mono leading-relaxed">{progressData.content}</pre>
          ) : (
            <div className="text-center text-fg-muted text-body py-4">
              No progress file yet. It will appear after the loop runs.
            </div>
          )}
        </div>
      )}

      {tab === 'output' && (
        <div className="rounded-xl border border-line bg-surface-2 max-h-[500px] overflow-y-auto">
          <ActivityCardStream
            taskName=""
            jsonlUrl={traceUrl}
            isRunning={isRunning}
            fallbackLines={mergedOutputLines}
          />
        </div>
      )}

      {tab === 'files' && (
        <div className="rounded-xl border border-line bg-surface-2 h-[500px]">
          <RalphFilesTab loopId={loopId} directory={loop.directory} />
        </div>
      )}

      {showDuplicate && (
        <DuplicateLoopModal loop={loop} onClose={() => setShowDuplicate(false)} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// View / library constants
// ---------------------------------------------------------------------------
type ViewMode = 'table' | 'cards';

/** Old persisted values -> new two-view model. */
function migrateViewMode(raw: string | null): ViewMode {
  return raw === 'cards' || raw === 'grid' ? 'cards' : 'table';
}

const STATUS_SEGMENTS: { key: string; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'running', label: 'Running' },
  { key: 'idle', label: 'Idle' },
  { key: 'failed', label: 'Failed' },
  { key: 'complete', label: 'Complete' },
];

// A labelled native select in the toolbar: the label is a muted word, the value
// the control (sentence case, no tracked micro-label).
const TOOL_SELECT = 'self-stretch coarse:min-h-11 pr-1 bg-transparent text-cap coarse:text-lead font-medium text-fg outline-none cursor-pointer';

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------
export default function RalphLoopsPage() {
  const { data: grouped, isLoading, sseConnected, sseLastUpdate } = useRalphLoopsGrouped();
  const { id: selectedId } = useParams<{ id?: string }>();
  const navigate = useNavigate();

  const selectLoop = (id: string) => navigate(`/ralph-loops/${id}`);
  const deselectLoop = () => navigate('/ralph-loops');

  const [showNewFlow, setShowNewFlow] = useState(false);
  const isPhone = useIsMobile();
  const [viewSheetOpen, setViewSheetOpen] = useState(false);
  const [duplicatingLoop, setDuplicatingLoop] = useState<RalphLoop | null>(null);

  const startMut = useStartRalphLoop();
  const stopMut = useStopRalphLoop();

  // Persisted library preferences (sort/dir/group/density/view/status stick
  // across views + reloads -- the headline requirement).
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try { return migrateViewMode(localStorage.getItem('ralphLoops.viewMode')); } catch { return 'table'; }
  });
  const [sortKey, setSortKey] = useState<SortKey>(() => {
    try { return (localStorage.getItem('ralphLoops.sortKey') as SortKey) || 'lastRun'; } catch { return 'lastRun'; }
  });
  const [sortAsc, setSortAsc] = useState(() => {
    try { return localStorage.getItem('ralphLoops.sortAsc') === 'true'; } catch { return false; }
  });
  const [groupBy, setGroupBy] = useState<GroupBy>(() => {
    try { return (localStorage.getItem('ralphLoops.groupBy') as GroupBy) || 'none'; } catch { return 'none'; }
  });
  const [density, setDensity] = useState<Density>(() => {
    try { return (localStorage.getItem('ralphLoops.density') as Density) || 'comfortable'; } catch { return 'comfortable'; }
  });
  const [filters, setFilters] = useState<LoopFilters>(() => {
    let status = 'all';
    try { status = localStorage.getItem('ralphLoops.statusFilter') || 'all'; } catch { /* ignore */ }
    return { search: '', status, mode: 'all', categories: [] };
  });
  // Collapsed group keys (empty = all open). Reset when the group axis changes.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  useEffect(() => { try { localStorage.setItem('ralphLoops.viewMode', viewMode); } catch { /* ignore */ } }, [viewMode]);
  useEffect(() => { try { localStorage.setItem('ralphLoops.sortKey', sortKey); } catch { /* ignore */ } }, [sortKey]);
  useEffect(() => { try { localStorage.setItem('ralphLoops.sortAsc', String(sortAsc)); } catch { /* ignore */ } }, [sortAsc]);
  useEffect(() => { try { localStorage.setItem('ralphLoops.groupBy', groupBy); } catch { /* ignore */ } }, [groupBy]);
  useEffect(() => { try { localStorage.setItem('ralphLoops.density', density); } catch { /* ignore */ } }, [density]);
  useEffect(() => { try { localStorage.setItem('ralphLoops.statusFilter', filters.status); } catch { /* ignore */ } }, [filters.status]);

  const workflows = useMemo(() => grouped?.workflows || [], [grouped?.workflows]);
  const allStandaloneLoops = useMemo(() => grouped?.standalone || [], [grouped?.standalone]);

  // Hide legacy `mode: 'mission'` loops (from Phase 2 collapse) from the
  // standalone list -- the Mission tab content was removed and the page
  // has no faithful way to render them. They remain on disk under
  // CONFIG/ralph-loops/*.json; migrate via plan/docs if you need them back.
  // All visible count derivations (header, sidebar pills, "All Loops (N)",
  // chat context, views) must use `standaloneLoops` (post-mission filter),
  // not `allStandaloneLoops`.
  const standaloneLoops = useMemo(
    () => allStandaloneLoops.filter(loop => (loop.mode as string) !== 'mission'),
    [allStandaloneLoops],
  );

  // Unified list: standalone loops + flattened workflow branches (each branch
  // tagged with its workflow folder/name). This single list powers the pills,
  // the table, and the cards -- one entry point for all loops.
  const unifiedLoops = useMemo<UnifiedLoop[]>(() => {
    const out: UnifiedLoop[] = standaloneLoops.map(l => ({ ...l }));
    for (const wf of workflows) {
      for (const phase of wf.phases) {
        for (const br of phase.branches) {
          if ((br.mode as string) === 'mission') continue;
          out.push({ ...br, _wfFolder: wf.folder, _wfName: wf.name, _branchName: br.branchName });
        }
      }
    }
    return out;
  }, [standaloneLoops, workflows]);

  const hasAnyLoops = unifiedLoops.length > 0;

  // Status counts (over the full unified list) drive the segments.
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: unifiedLoops.length, running: 0, idle: 0, complete: 0, failed: 0 };
    for (const l of unifiedLoops) if (c[l.status] != null) c[l.status]++;
    return c;
  }, [unifiedLoops]);

  // Apply user-driven filters (search/status/mode/category) on the unified list.
  const filteredLoops = useMemo(() => {
    return unifiedLoops.filter(loop => {
      if (filters.search) {
        const q = filters.search.toLowerCase();
        const hay = `${loop.name} ${loop.directory} ${loop._wfName || ''} ${loop.model || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filters.status !== 'all' && loop.status !== filters.status) return false;
      if (filters.mode !== 'all' && (loop.mode || 'prd') !== filters.mode) return false;
      if (filters.categories.length > 0) {
        const cat = loop.category || 'Uncategorized';
        if (!filters.categories.includes(cat)) return false;
      }
      return true;
    });
  }, [unifiedLoops, filters]);

  const sortedLoops = useMemo(() => {
    return [...filteredLoops].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'name': cmp = a.name.localeCompare(b.name); break;
        case 'category': cmp = (a.category || '').localeCompare(b.category || ''); break;
        case 'mode': cmp = (a.mode || 'prd').localeCompare(b.mode || 'prd'); break;
        case 'agent': cmp = a.agent.localeCompare(b.agent); break;
        case 'progress': cmp = getProgressPct(a) - getProgressPct(b); break;
        case 'status': cmp = a.status.localeCompare(b.status); break;
        case 'created': cmp = new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime(); break;
        case 'lastRun': {
          const at = a.lastRunAt ? new Date(a.lastRunAt).getTime() : 0;
          const bt = b.lastRunAt ? new Date(b.lastRunAt).getTime() : 0;
          cmp = at - bt;
          break;
        }
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [filteredLoops, sortKey, sortAsc]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc(prev => !prev);
    else { setSortKey(key); setSortAsc(key === 'name'); }  // name reads best A->Z; others newest/highest first
  };
  const toggleGroup = (key: string) => setCollapsedGroups(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const clearFilters = () => setFilters({ search: '', status: 'all', mode: 'all', categories: [] });
  const hasActiveFilters = filters.status !== 'all' || filters.search !== '' || filters.mode !== 'all' || filters.categories.length > 0;

  // Keyboard shortcuts: / focuses search; t/c switch view.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.key === '/' || (e.key === 'k' && (e.metaKey || e.ctrlKey))) && !isEditableElement()) {
        e.preventDefault();
        document.querySelector<HTMLInputElement>('[data-ralph-search]')?.focus();
        return;
      }
      if (isEditableElement()) return;
      if (e.key === 't' || e.key === 'T') { setViewMode('table'); return; }
      if (e.key === 'c' || e.key === 'C') { setViewMode('cards'); return; }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // If viewing detail, show detail view
  if (selectedId) {
    return <LoopDetailView loopId={selectedId} onBack={deselectLoop} />;
  }

  // The view controls, written once and placed inline on a desktop or inside the
  // phone's View sheet (BUILD-11: on a phone they filled the first screen).
  const sortControl = (
    <span className="inline-flex items-center gap-0.5">
      <label className="flex items-center gap-1.5 h-8 coarse:h-auto pl-2 rounded-md hover:bg-[var(--nav-hover-bg)]">
        <span className="text-cap text-fg-muted">Sort</span>
        <select
          value={sortKey}
          onChange={e => setSortKey(e.target.value as SortKey)}
          className={TOOL_SELECT}
          title="Sort order is remembered across views and reloads"
        >
          {SORT_OPTIONS.map(o => <option key={o.value} value={o.value} className="bg-surface-2 text-fg">{o.label}</option>)}
        </select>
      </label>
      <IconButton
        icon={sortAsc ? ArrowUp : ArrowDown}
        variant="ghost"
        label={sortAsc ? 'Ascending (click for descending)' : 'Descending (click for ascending)'}
        onClick={() => setSortAsc(a => !a)}
      />
    </span>
  );
  const groupControl = (
    <label className="flex items-center gap-1.5 h-8 coarse:h-auto pl-2 rounded-md hover:bg-[var(--nav-hover-bg)]">
      <span className="text-cap text-fg-muted">Group</span>
      <select
        value={groupBy}
        onChange={e => { setGroupBy(e.target.value as GroupBy); setCollapsedGroups(new Set()); }}
        className={TOOL_SELECT}
        title="Group the list (folds in Workflows + Recent)"
      >
        {GROUP_OPTIONS.map(o => <option key={o.value} value={o.value} className="bg-surface-2 text-fg">{o.label}</option>)}
      </select>
    </label>
  );
  const densityControl = (
    <IconButton
      icon={density === 'compact' ? Rows3 : Rows2}
      variant="ghost"
      aria-pressed={density === 'compact'}
      label={density === 'compact' ? 'Compact rows (click for comfortable)' : 'Comfortable rows (click for compact)'}
      onClick={() => setDensity(d => (d === 'compact' ? 'comfortable' : 'compact'))}
    />
  );
  const viewControl = (
    <div role="group" aria-label="View" className="inline-flex p-0.5 gap-0.5 rounded-lg bg-surface-2">
      {([['table', Table], ['cards', LayoutGrid]] as [ViewMode, typeof Table][]).map(([m, ViewIcon]) => {
        const on = viewMode === m;
        const name = `${m === 'table' ? 'Table' : 'Cards'} view (${m[0].toUpperCase()})`;
        return (
          <button
            key={m}
            type="button"
            aria-pressed={on}
            aria-label={name}
            title={name}
            onClick={() => setViewMode(m)}
            className={`relative before:absolute before:-inset-px before:content-[''] grid place-items-center h-7 w-8 coarse:h-11 coarse:w-11 rounded-md transition-press active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-accent ${
              on ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
            }`}
          >
            <ViewIcon className="w-4 h-4" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );

  // `@container`: the table reflows on ITS width, not the window's, so a docked
  // chat panel or a 1024-1280 window drops columns instead of crushing Name to
  // 12px (BUILD-01, DESIGN-SYSTEM rule A3). Every overlay below is portalled.
  return (
    <div className="@container space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 min-w-0 mr-auto">
          <h1 className="text-heading font-semibold text-fg whitespace-nowrap">Ralph loops</h1>
          <SSEStatusDot connected={sseConnected} lastUpdate={sseLastUpdate} />
          {/* No count until the list has loaded: "0 total" read as an empty list (BUILD-26). */}
          {!isLoading && (
            <span className="font-mono text-cap text-fg-muted ml-1 whitespace-nowrap tabular-nums">{unifiedLoops.length} total</span>
          )}
        </div>
        {hasAnyLoops && <ChatWithThis context={buildRalphLoopsPageContext(standaloneLoops)} label="Chat about loops" compact={isPhone} />}
        <Button variant="primary" icon={Plus} onClick={() => setShowNewFlow(true)}>New loop</Button>
      </div>

      {isLoading ? (
        <div className="rounded-xl border border-line bg-surface-2 p-8 text-center text-fg-muted">Loading loops...</div>
      ) : !hasAnyLoops ? (
        <div className="rounded-xl border border-line dot-grid p-12 text-center">
          <div className="w-11 h-11 mx-auto mb-3 grid place-items-center rounded-xl border border-line bg-surface-2 text-fg-2">
            <FolderOpen className="w-5 h-5" aria-hidden="true" />
          </div>
          <h2 className="text-body font-semibold text-fg mb-1">No Ralph loops yet</h2>
          <p className="text-body text-fg-muted mb-4">
            Create a loop to run an AI agent on a PRD, an evolve definition, a GAN brief or an open-ended goal.
          </p>
          <p className="text-cap text-fg-muted mb-4">
            Tip: ask the agent in Live Assist to help you design your PRD with stories and acceptance criteria.
          </p>
          <Button variant="secondary" size="lg" icon={Plus} onClick={() => setShowNewFlow(true)}>Create first loop</Button>
        </div>
      ) : (
        <>
          {/* Status segments = one-click triage. They WRAP on a narrow phone
              rather than scrolling, which clipped the last one to "Co..." (BUILD-11). */}
          <div role="group" aria-label="Status" className="inline-flex flex-wrap max-w-full p-0.5 gap-0.5 rounded-lg bg-surface-2">
            {STATUS_SEGMENTS.map(p => {
              const on = filters.status === p.key;
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => setFilters(f => ({ ...f, status: p.key }))}
                  aria-pressed={on}
                  className={`relative before:absolute before:-inset-px before:content-[''] inline-flex items-center gap-1.5 h-[26px] coarse:h-11 px-2.5 coarse:px-3 rounded-md text-cap coarse:text-body font-medium whitespace-nowrap transition-press active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-accent ${
                    on ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg'
                  }`}
                >
                  {p.label}
                  <span className={`font-mono tabular-nums ${on ? 'text-fg-2' : 'text-fg-muted'}`}>{counts[p.key] ?? 0}</span>
                </button>
              );
            })}
          </div>

          {/* Mode chips, Goal included (in the View sheet on a phone) */}
          {!isPhone && <LoopModeChips filters={filters} onChange={setFilters} />}

          {/* Control bar: search + filter, then sort / group / density / view inline
              on a desktop or behind one View button on a phone. Sticky only on a
              desktop, where the table's header pins under it. */}
          <div className={`flex flex-wrap items-center gap-2 py-2 bg-surface ${isPhone ? '' : 'sticky top-0 z-sticky'}`}>
            <div className="relative flex-1 min-w-[220px]">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-muted pointer-events-none" />
              <input
                data-ralph-search
                type="text"
                aria-label="Search loops"
                aria-keyshortcuts="/"
                value={filters.search}
                onChange={e => setFilters(f => ({ ...f, search: e.target.value }))}
                onKeyDown={e => { if (e.key === 'Escape') { setFilters(f => ({ ...f, search: '' })); (e.target as HTMLInputElement).blur(); } }}
                placeholder="Search loops by name, project, model"
                className="w-full h-8 coarse:h-11 pl-8 pr-3 fine:pr-8 bg-surface border border-line-strong rounded-md text-body coarse:text-lead text-fg focus:outline-none focus:border-[var(--border-focus)] placeholder:text-fg-muted"
              />
              {/* The shortcut hint only where there is a keyboard. */}
              <kbd aria-hidden="true" className="coarse:hidden absolute right-2 top-1/2 -translate-y-1/2 px-1 rounded border border-line font-mono text-micro text-fg-muted pointer-events-none">/</kbd>
            </div>

            <LoopFilterMenu filters={filters} onChange={setFilters} loops={unifiedLoops} />

            {isPhone ? (
              <Button size="sm" variant="ghost" icon={ArrowDownUp} onClick={() => setViewSheetOpen(true)} aria-haspopup="dialog">View</Button>
            ) : (
              <>
                {sortControl}
                {groupControl}
                {densityControl}
                {viewControl}
              </>
            )}
          </div>

          {/* Count + clear */}
          <div className="flex items-center gap-2 text-cap text-fg-muted">
            <span>
              {hasActiveFilters
                ? <>Showing <span className="font-mono tabular-nums text-fg-2">{filteredLoops.length}</span> of <span className="font-mono tabular-nums">{unifiedLoops.length}</span></>
                : <StatusCount label="All loops" count={unifiedLoops.length} />}
            </span>
            {hasActiveFilters && (
              <Button size="sm" variant="ghost" onClick={clearFilters}>Clear filters</Button>
            )}
          </div>

          {/* View */}
          {viewMode === 'table' ? (
            <LoopListView
              loops={sortedLoops}
              sortKey={sortKey}
              sortAsc={sortAsc}
              onSort={toggleSort}
              groupBy={groupBy}
              density={density}
              collapsedGroups={collapsedGroups}
              onToggleGroup={toggleGroup}
              onSelect={selectLoop}
              onStart={(id: string) => startMut.mutate(id)}
              onStop={(id: string) => stopMut.mutate(id)}
              onDuplicate={setDuplicatingLoop}
            />
          ) : (
            <LoopGridView
              loops={sortedLoops}
              density={density}
              onSelect={selectLoop}
              onStart={(id: string) => startMut.mutate(id)}
              onStop={(id: string) => stopMut.mutate(id)}
              onDuplicate={setDuplicatingLoop}
            />
          )}
        </>
      )}

      {/* Phone: mode, sort, group, density and view in ONE sheet (BUILD-11).
          Portalled, because the page root is a container. */}
      {isPhone && viewSheetOpen && createPortal(
        <BottomSheet label="View options" onClose={() => setViewSheetOpen(false)}>
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-title font-semibold text-fg">View</h2>
              <Button variant="ghost" onClick={() => setViewSheetOpen(false)}>Done</Button>
            </div>
            <LoopModeChips filters={filters} onChange={setFilters} />
            <div className="flex flex-wrap items-center gap-2">{sortControl}{groupControl}</div>
            <div className="flex flex-wrap items-center gap-2">{viewControl}{densityControl}</div>
          </div>
        </BottomSheet>,
        document.body,
      )}

      {/* Modals */}
      {showNewFlow && <NewLoopFlow onClose={() => setShowNewFlow(false)} />}
      {duplicatingLoop && <DuplicateLoopModal loop={duplicatingLoop} onClose={() => setDuplicatingLoop(null)} />}
    </div>
  );
}
