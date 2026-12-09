import { useState, useEffect, useRef, useMemo, useCallback, lazy, Suspense } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useKeyboardNav } from '../hooks/useKeyboardNav';
import { ChatWithThis } from '../components/ChatWithThis';
import { buildWorkflowContext } from '../lib/chat-context';
import { GitBranch, Plus, ArrowLeft, Trash2, FileText, Users, FolderOpen, Terminal as TermIcon, Navigation, ChevronDown, ChevronRight, ChevronUp, File, Sparkles, RefreshCw, MessageSquare, ShieldAlert, Paperclip, Download, ListTree, Copy, Play, Square, RotateCcw } from 'lucide-react';
import {
  useWorkflows, useWorkflow, useWorkflowAgents, useWorkflowTemplates,
  useCreateWorkflow, useStartWorkflow, useStopWorkflow, useResetWorkflow,
  useRebuildWorkflow, useUpdateWorkflow, useUpdateWorkflowAgent,
  useWorkflowLog, useWorkflowOutput, useUpdateWorkflowBrief, useUpdateWorkflowSteering,
  useUpdateWorkflowGuardrails,
  useGenerateWorkflow, useBranchPrd, useUpdateBranchPrd,
} from '../hooks/useWorkflows';
import {
  useWorkflowContext, useDeleteWorkflowContext, formatContextSize,
} from '../hooks/useWorkflowContext';
import { workflowContextDownloadUrl, workflowOutputContentUrl, workflowOutputRawUrl } from '../lib/api';
import type { WorkflowSummary, Workflow, WorkflowDetail, WorkflowAgent, WorkflowPhase, WorkflowBranch } from '../lib/types';
import { useLogStream } from '../hooks/useLogStream';
import MarkdownEditor from '../components/markdown/MarkdownEditor';
import RemoteChangedNotice from '../components/RemoteChangedNotice';
import { useExternalDraft } from '../hooks/useExternalDraft';
import ContextDropZone from '../components/workflow/ContextDropZone';
import { FilePreviewModal } from '../components/files/FilePreviewModal';
import { useChatTrigger } from '../hooks/useChatTrigger';
import { WorkflowFilterBar, type WorkflowFilters } from '../components/workflow/WorkflowFilterBar';
import { Button, CONTROL_BASE, VARIANT_CLASS } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import { IconButton } from '../components/ui/IconButton';
import { Field, Input, Select } from '../components/ui/Field';
import { CheckRow, PILL_TOGGLE } from '../components/settings/controls';
import { describeHalt, type HaltTone } from '../lib/workflow-halt';
import { timeAgo } from '../lib/format';
import { useConfirm } from '../contexts/confirm-context-value';
import RevealButton from '../components/RevealButton';
import WorkflowDeleteButton from '../components/workflow/WorkflowDeleteButton';
import { OverflowMenu } from '../components/ui/OverflowMenu';
import { StatusWord } from '../components/flow/StatusWord';
import { statusWord } from '../components/flow/status-word';
import { WorkflowTimeline } from '../components/ralph/WorkflowTimeline';
import { DuplicateWorkflowModal } from '../components/ralph/DuplicateWorkflowModal';
import { WorkflowInspect, WorkflowPhaseList } from '../components/workflow/WorkflowPhaseList';
import { phaseRowsFromWorkflow } from '../components/workflow/workflow-phases';
import { useIsMobile } from '../hooks/useIsMobile';
import { usePageTitle } from '../hooks/usePageTitle';
import { useRalphLoopsGrouped, useStartRalphLoop, useStopRalphLoop } from '../hooks/useRalphLoops';


const WorkflowEditor = lazy(() => import('../components/workflow/WorkflowEditor'));

// ---------------------------------------------------------------------------
// Workflow row (calm redesign, 2026-10-27): a hairline-separated row with the
// status as icon + word, no coloured left border and no running tint. The quick
// Start / Retry / Stop is a named neutral icon, always visible.
// ---------------------------------------------------------------------------

/** "4 phases - 4 branches", singular where it is one (BUILD-29). */
function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

// Column widths shared by the sort header and the rows, so they line up.
const COL_SHAPE = 'sm:w-[150px] shrink-0 sm:text-right';
const COL_COST = 'sm:w-[60px] shrink-0 sm:text-right';
const COL_UPDATED = 'sm:w-[70px] shrink-0 sm:text-right';

function WorkflowRow({ wf, href, highlighted, showCost, onStart, onStop }: {
  wf: WorkflowSummary;
  href: string;
  highlighted: boolean;
  showCost: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const isRunning = wf.status === 'running';
  const isFailed = wf.status === 'failed';
  const phaseDone = wf.currentPhase ? `at ${wf.currentPhase}` : '';
  const verb = isRunning ? 'Stop' : isFailed ? 'Retry' : 'Start';
  // The row is a LINK and its Start / Retry / Stop a sibling button (BUILD-17:
  // it was a div[role=button] holding a <button>, nested interactive controls).
  return (
    <div
      className={`group flex items-center gap-1 pr-2 border-b border-line last:border-b-0 transition-colors hover:bg-[var(--nav-hover-bg)] ${
        highlighted ? 'ring-1 ring-inset ring-line-strong bg-[var(--nav-hover-bg)]' : ''
      }`}
    >
      <Link
        to={href}
        className="flex-1 min-w-0 flex items-center gap-3 self-stretch pl-3 py-2 min-h-11 coarse:min-h-14 rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <GitBranch className="w-4 h-4 text-fg-muted shrink-0" aria-hidden="true" />
        {/* Below sm the name takes a line and the figures wrap under it; from sm up
            `sm:contents` hands every figure back to this row. */}
        <span className="flex-1 min-w-0 flex flex-col sm:contents">
          <span className="sm:flex-1 min-w-0">
            <span className="block text-body font-medium text-fg truncate" title={wf.name}>{wf.name}</span>
            <span className="block text-cap text-fg-muted truncate">{statusWord(wf.status)}{phaseDone && ` - ${phaseDone}`}</span>
          </span>
          <span className="flex items-center gap-3 min-w-0 sm:contents">
            <span className={`font-mono tabular-nums text-mini text-fg-2 ${COL_SHAPE}`}>
              {plural(wf.phaseCount, 'phase', 'phases')} - {plural(wf.branchCount, 'branch', 'branches')}
            </span>
            {showCost && (
              <span className={`font-mono tabular-nums text-mini text-fg-2 ${COL_COST}`}>
                {wf.cost.total > 0 ? `$${wf.cost.total.toFixed(2)}` : '--'}
              </span>
            )}
            <span className={`font-mono tabular-nums text-mini text-fg-2 ${COL_UPDATED}`}>
              {wf.updatedAt ? timeAgo(wf.updatedAt) : '--'}
            </span>
          </span>
        </span>
      </Link>
      <IconButton
        icon={isRunning ? Square : isFailed ? RotateCcw : Play}
        size="sm"
        variant="ghost"
        label={`${verb} ${wf.name}`}
        onClick={isRunning ? onStop : onStart}
        className="shrink-0"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Workflow group header (collapsible)
// ---------------------------------------------------------------------------

function WorkflowGroupHeader({ status, count, collapsed, onToggle }: {
  status: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      className="w-full flex items-center gap-2 px-3 py-2 coarse:min-h-11 bg-[var(--surface-wash)] border-b border-line text-left transition-colors active:opacity-70"
    >
      <ChevronRight className={`w-3.5 h-3.5 text-fg-muted transition-transform ${collapsed ? '' : 'rotate-90'}`} aria-hidden="true" />
      <StatusWord status={status} iconOnly />
      <span className="text-body font-semibold text-fg">{statusWord(status)}</span>
      <span className="font-mono tabular-nums text-cap text-fg-muted">{count}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Detail tabs
// ---------------------------------------------------------------------------

type DetailTab = 'editor' | 'timeline' | 'brief' | 'context' | 'agents' | 'prds' | 'output' | 'log' | 'steering' | 'guardrails';

const DETAIL_TABS: Array<{ key: DetailTab; icon: typeof FileText; label: string }> = [
  { key: 'editor', icon: GitBranch, label: 'Editor' },
  { key: 'timeline', icon: ListTree, label: 'Timeline' },
  { key: 'brief', icon: FileText, label: 'Brief' },
  { key: 'context', icon: Paperclip, label: 'Context' },
  { key: 'agents', icon: Users, label: 'Agents' },
  { key: 'prds', icon: File, label: 'PRDs' },
  { key: 'output', icon: FolderOpen, label: 'Output' },
  { key: 'log', icon: TermIcon, label: 'Log' },
  { key: 'steering', icon: Navigation, label: 'Steering' },
  { key: 'guardrails', icon: ShieldAlert, label: 'Guardrails' },
];

// ---------------------------------------------------------------------------
// Helper: derive folder slug from directory path
// ---------------------------------------------------------------------------

function folderFromDir(directory: string): string {
  return directory.split(/[\\/]/).filter(Boolean).pop() || '';
}

// ---------------------------------------------------------------------------
// Detail view
// ---------------------------------------------------------------------------

function WorkflowLogTab({ wfId, isRunning }: { wfId: string; isRunning: boolean }) {
  const { data } = useWorkflowLog(wfId, isRunning);
  const preRef = useRef<HTMLPreElement>(null);

  // SSE live stream -- only connect when running
  const sseUrl = isRunning ? `/api/workflows/${encodeURIComponent(wfId)}/log/stream` : null;
  const { lines: sseLines, connected: sseConnected } = useLogStream(sseUrl);

  // Merge: prefer SSE lines when connected and have data, fall back to REST baseline
  const lines = useMemo(() => {
    if (sseConnected && sseLines.length > 0) return sseLines;
    return data?.lines || [];
  }, [sseConnected, sseLines, data?.lines]);

  useEffect(() => {
    if (preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [lines]);

  return (
    <div className="p-4 h-full flex flex-col">
      {sseConnected && (
        <div className="flex items-center gap-1.5 mb-2 text-mini text-ok">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-ok animate-pulse" />
          Live
        </div>
      )}
      {lines.length === 0 ? (
        <div className="text-sm text-fg-2">
          {isRunning ? 'Waiting for log output...' : 'No log entries yet. Run the workflow to see execution logs.'}
        </div>
      ) : (
        <pre
          ref={preRef}
          className="flex-1 overflow-auto text-mini text-fg font-mono bg-surface p-4 rounded-lg whitespace-pre-wrap"
        >
          {lines.join('\n')}
        </pre>
      )}
    </div>
  );
}

function WorkflowOutputTab({ wfId, isRunning }: { wfId: string; isRunning: boolean }) {
  const { data: files } = useWorkflowOutput(wfId, isRunning);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [previewPath, setPreviewPath] = useState<string | null>(null);

  const grouped = useMemo(() => {
    if (!files) return [];
    const groups: Record<string, typeof files> = {};
    for (const f of files) {
      const key = f.source;
      (groups[key] ??= []).push(f);
    }
    // Sort: output first, synthesis second, then branches alphabetically
    const order = ['output', 'synthesis'];
    return Object.entries(groups).sort(([a], [b]) => {
      const ai = order.indexOf(a), bi = order.indexOf(b);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return 1;
      return a.localeCompare(b);
    });
  }, [files]);

  if (!files || files.length === 0) {
    return (
      <div className="p-4 text-sm text-fg-2">
        Output files will appear here after workflow phases complete.
      </div>
    );
  }

  function formatSize(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  return (
    <div className="p-4 overflow-y-auto h-full space-y-3">
      {grouped.map(([source, groupFiles]) => {
        const isBranch = source !== 'output' && source !== 'synthesis';
        const isCollapsed = collapsed[source] ?? false;
        return (
          <div key={source}>
            <button
              onClick={() => setCollapsed(prev => ({ ...prev, [source]: !isCollapsed }))}
              aria-expanded={!isCollapsed}
              className="flex items-center gap-2 w-full text-left mb-1.5 coarse:min-h-11 group transition-transform duration-100 active:scale-[0.97]"
            >
              {isCollapsed ? <ChevronRight className="w-3.5 h-3.5 text-fg-2" /> : <ChevronDown className="w-3.5 h-3.5 text-fg-2" />}
              <span className="text-body font-semibold text-fg">
                {isBranch ? source : source.charAt(0).toUpperCase() + source.slice(1)}
              </span>
              <span className="font-mono tabular-nums text-cap text-fg-muted">{groupFiles.length}</span>
              <span className="text-mini px-1.5 py-0.5 rounded-full bg-surface-2 text-fg-2">
                {isBranch ? 'Branch' : source.charAt(0).toUpperCase() + source.slice(1)}
              </span>
            </button>
            {!isCollapsed && (
              <div className="space-y-1 ml-5">
                {groupFiles.map(f => (
                  <div
                    key={f.path}
                    onClick={() => setPreviewPath(f.path)}
                    className="rounded-lg p-2.5 border border-line bg-surface-2 flex items-center gap-2 cursor-pointer hover:bg-[var(--nav-hover-bg)] hover:border-line-strong transition-colors active:opacity-70"
                  >
                    <File className="w-3.5 h-3.5 text-fg-2 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-body font-medium text-fg truncate">{f.name}</div>
                      <div className="font-mono tabular-nums text-micro text-fg-muted flex gap-3 mt-0.5">
                        <span>{formatSize(f.size)}</span>
                        <span>{new Date(f.modified).toLocaleString()}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {previewPath && (
        <FilePreviewModal
          isOpen={!!previewPath}
          onClose={() => setPreviewPath(null)}
          filePath={previewPath}
          getContentUrl={(fp) => workflowOutputContentUrl(wfId, fp)}
          getRawUrl={(fp) => workflowOutputRawUrl(wfId, fp)}
          getDownloadUrl={(fp) => workflowOutputRawUrl(wfId, fp)}
          getSaveUrl={(fp) => workflowOutputContentUrl(wfId, fp)}
          getDeleteUrl={() => ''}
          saveMethod="PUT"
          buildSavePayload={(_fp, content, expectedModified) => ({ content, expectedModified })}
        />
      )}
    </div>
  );
}

/**
 * A markdown file on this page that a running workflow may rewrite underneath
 * the user.
 *
 * Five surfaces here do exactly this and differ only in which file they are
 * and which mutation saves it, so the rule lives in one place: the draft is
 * held against the page's five-second poll, a collision is REPORTED rather
 * than resolved silently, and a save that lands re-baselines it. It matters
 * because agents write to these files while a run is going -- a branch PRD
 * gets its checkboxes ticked every iteration, guardrails.md is appended to.
 */
function WorkflowFileEditor({ remote, identity, what, save, filePath, modeKey, className }: {
  /** The server's copy, as re-sent by the poll. */
  remote: string;
  /** What the draft belongs to; changing it starts a new draft. */
  identity: string;
  /** Names the file in the collision notice, e.g. "This PRD". */
  what: string;
  /** Persist `content`, then call `saved` once the write has landed. */
  save: (content: string, saved: () => void) => void;
  filePath?: string;
  modeKey: string;
  className?: string;
}) {
  const draft = useExternalDraft(remote, identity);
  return (
    <>
      <RemoteChangedNotice draft={draft} what={what} />
      <MarkdownEditor
        content={draft.value}
        onChange={draft.setValue}
        // The text is captured HERE, before the request goes out, and handed
        // to markSaved when it lands. Re-reading draft.value in the callback
        // would re-baseline anything typed while the save was in flight as
        // though it had been written, and it never was.
        onSave={() => {
          const written = draft.value;
          save(written, () => draft.markSaved(written));
        }}
        filePath={filePath}
        modeKey={modeKey}
        className={className}
      />
    </>
  );
}

function WorkflowBriefTab({ wf }: { wf: WorkflowDetail }) {
  const briefMut = useUpdateWorkflowBrief();
  const generateMut = useGenerateWorkflow();
  const { triggerChat } = useChatTrigger();
  const [forceRegen, setForceRegen] = useState(false);

  const folder = folderFromDir(wf.directory);

  function handleChatAboutBrief() {
    triggerChat(
      `I want to refine the project brief for the '${wf.name}' workflow.\n\nBrief file: WORKFLOWS/${folder}/project-brief.md\n\nPlease read the brief and help me improve it.`
    );
  }

  return (
    <div className="p-4 h-full flex flex-col gap-3">
      <div className="flex items-center gap-2 coarse:gap-3 flex-wrap">
        <Button
          icon={RefreshCw}
          loading={generateMut.isPending}
          onClick={() => generateMut.mutate({ id: wf.id, force: forceRegen })}
        >
          {generateMut.isPending ? 'Generating...' : 'Generate workflow'}
        </Button>
        <CheckRow checked={forceRegen} onChange={e => setForceRegen(e.target.checked)}>
          <span className="text-body text-fg-2 select-none">Force regenerate PRDs</span>
        </CheckRow>
        <Button icon={MessageSquare} onClick={handleChatAboutBrief} className="ml-auto">
          Chat about this brief
        </Button>
      </div>
      <WorkflowFileEditor
        remote={wf.brief ?? ''}
        identity={`${wf.id}:brief`}
        what="This brief"
        save={(content, saved) => briefMut.mutate({ id: wf.id, content }, { onSuccess: saved })}
        className="flex-1"
        modeKey="workflow-brief"
      />
    </div>
  );
}

function WorkflowSteeringTab({ wf }: { wf: WorkflowDetail }) {
  const steeringMut = useUpdateWorkflowSteering();

  return (
    <div className="p-4 h-full flex flex-col">
      <p className="text-mini text-fg-muted mb-2">
        Directives: HALT, SKIP_PHASE &lt;phase-id&gt; -- re-read at every phase boundary, so an edit
        mid-run takes effect. To pause, restart or skip a single branch, use its controls on the
        Branches tab; those are queued commands, not steering directives.
      </p>
      <WorkflowFileEditor
        remote={wf.steering ?? ''}
        identity={`${wf.id}:steering`}
        what="Steering"
        save={(content, saved) => steeringMut.mutate({ id: wf.id, content }, { onSuccess: saved })}
        className="flex-1"
        filePath="steering.md"
        modeKey="workflow-steering"
      />
    </div>
  );
}

function WorkflowGuardrailsTab({ wf }: { wf: WorkflowDetail }) {
  const guardrailsMut = useUpdateWorkflowGuardrails();
  return (
    <div className="p-4 h-full flex flex-col">
      <p className="text-mini text-fg-muted mb-2">
        Rules injected into every branch agent on every iteration. Layered on top of global guardrails.
      </p>
      {/* Agents append a lesson to this file on every iteration, so a running
          workflow moves it underneath whoever is editing it. */}
      <WorkflowFileEditor
        remote={wf.guardrails ?? ''}
        identity={`${wf.id}:guardrails`}
        what="These guardrails"
        save={(content, saved) => guardrailsMut.mutate({ id: wf.id, content }, { onSuccess: saved })}
        className="flex-1"
        filePath="guardrails.md"
        modeKey="workflow-guardrails"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Agents tab
// ---------------------------------------------------------------------------

function AgentCard({ wf, agent, folder }: { wf: WorkflowDetail; agent: WorkflowAgent; folder: string }) {
  const { triggerChat } = useChatTrigger();
  const updateAgentMut = useUpdateWorkflowAgent();

  function handleChatAboutAgent() {
    triggerChat(
      `I want to refine the agent persona for '${agent.name}' in the '${wf.name}' workflow.\n\nAgent file: WORKFLOWS/${folder}/agents/${agent.path.split(/[\\/]/).pop()}\n\nPlease read the persona and help me improve it.`
    );
  }

  return (
    <div className="glass rounded-lg p-3 border border-line">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-semibold text-fg">{agent.name}</span>
        <div className="flex items-center gap-2">
          {agent.global && <span className="text-micro text-fg-muted bg-[var(--nav-hover-bg)] px-1.5 py-0.5 rounded">global</span>}
          <Button size="sm" icon={MessageSquare} onClick={handleChatAboutAgent}>Chat</Button>
        </div>
      </div>
      <WorkflowFileEditor
        remote={agent.content}
        identity={`${wf.id}:agent:${agent.name}`}
        what="This persona"
        save={(content, saved) => updateAgentMut.mutate(
          { id: wf.id, agentName: agent.name, content },
          { onSuccess: saved },
        )}
        modeKey="workflow-agent"
      />
    </div>
  );
}

function WorkflowAgentsTab({ wf, agents }: { wf: WorkflowDetail; agents: WorkflowAgent[] }) {
  const folder = folderFromDir(wf.directory);
  return (
    <div className="p-4 overflow-y-auto h-full space-y-3">
      {agents.map(a => (
        <AgentCard key={a.path} wf={wf} agent={a} folder={folder} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Context tab -- reference documents handed to the workflow's agents
// ---------------------------------------------------------------------------

function WorkflowContextTab({ wf }: { wf: WorkflowDetail }) {
  const { data: files, isLoading } = useWorkflowContext(wf.id);
  const deleteMut = useDeleteWorkflowContext();
  const confirm = useConfirm();

  return (
    <div className="p-4 overflow-y-auto h-full space-y-3">
      <div className="flex items-start gap-2">
        <p className="text-mini text-fg-muted flex-1">
          Reference documents stored in this workflow's context directory and available to its agents.
        </p>
        <RevealButton
          endpoint={`/workflows/${wf.id}/context/reveal`}
          path=""
          title="Open this workflow's context folder in Explorer"
          className={`${CONTROL_BASE} ${VARIANT_CLASS.ghost} h-8 px-2.5 gap-1.5 text-body coarse:min-h-11 shrink-0`}
        />
      </div>

      <ContextDropZone workflowId={wf.id} />

      {isLoading ? (
        <div className="text-sm text-fg-2">Loading context documents...</div>
      ) : !files || files.length === 0 ? (
        <div className="text-sm text-fg-2">
          No context documents yet. Drop files above to add them.
        </div>
      ) : (
        <div className="space-y-1">
          {files.map(f => (
            <div
              key={f.path}
              className="glass rounded-lg p-2.5 border border-line flex items-center gap-2"
            >
              <File className="w-3.5 h-3.5 text-fg-2 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-xs font-medium text-fg truncate">{f.name}</div>
                <div className="text-micro text-fg-muted mt-0.5">{formatContextSize(f.size)}</div>
              </div>
              <a
                href={workflowContextDownloadUrl(wf.id, f.path)}
                download={f.name}
                aria-label={`Download ${f.name}`}
                title={`Download ${f.name}`}
                className={`${CONTROL_BASE} ${VARIANT_CLASS.ghost} w-8 h-8 coarse:min-w-11 coarse:min-h-11 shrink-0`}
              >
                <Icon icon={Download} />
              </a>
              <IconButton
                icon={Trash2}
                label={`Delete ${f.name}`}
                disabled={deleteMut.isPending}
                onClick={async () => {
                  if (await confirm({
                    title: `Delete context document "${f.name}"?`,
                    message: 'The workflow agents lose access to it. This cannot be undone.',
                    confirmLabel: 'Delete',
                  })) {
                    deleteMut.mutate({ id: wf.id, path: f.path });
                  }
                }}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PRDs tab
// ---------------------------------------------------------------------------

function BranchPrdCard({ wf, phase, branch, folder }: {
  wf: WorkflowDetail;
  phase: WorkflowPhase;
  branch: WorkflowBranch;
  folder: string;
}) {
  const { triggerChat } = useChatTrigger();
  const { data: prdData } = useBranchPrd(wf.id, branch.id);
  const updatePrdMut = useUpdateBranchPrd();
  const prdContent = prdData?.content ?? '';

  function handleChatAboutPrd() {
    triggerChat(
      `I want to refine the PRD for the '${branch.name}' branch (workflow: '${wf.name}', phase: '${phase.name}').\n\nPRD file: WORKFLOWS/${folder}/branches/${branch.id}/prd.md\n\nPlease read the PRD and help me improve it.`
    );
  }

  return (
    <div className="glass rounded-lg p-3 border border-line">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-semibold text-fg">{branch.name}</span>
        <div className="flex items-center gap-2">
          <span className="text-micro text-fg-muted bg-[var(--nav-hover-bg)] px-1.5 py-0.5 rounded">{branch.id}</span>
          <Button size="sm" icon={MessageSquare} onClick={handleChatAboutPrd}>Chat</Button>
        </div>
      </div>
      {prdContent ? (
        /* The branch agent ticks this file's checkboxes on every iteration, and
           gate remediation appends a US-GATE story to it, so a running branch
           rewrites it under anyone editing it. */
        <WorkflowFileEditor
          remote={prdContent}
          identity={`${wf.id}:prd:${branch.id}`}
          what="This PRD"
          save={(content, saved) => updatePrdMut.mutate(
            { workflowId: wf.id, branchId: branch.id, content },
            { onSuccess: saved },
          )}
          filePath="prd.md"
          modeKey="workflow-prd"
        />
      ) : (
        <p className="text-mini text-fg-muted">
          PRD not yet generated. Go to the Brief tab and click Generate workflow.
        </p>
      )}
    </div>
  );
}

function WorkflowPrdsTab({ wf }: { wf: WorkflowDetail }) {
  const folder = folderFromDir(wf.directory);
  const phases = wf.phases || [];

  if (phases.length === 0 || phases.every(p => p.branches.length === 0)) {
    return (
      <div className="p-4 text-sm text-fg-2">
        No branches found. Generate the workflow from the Brief tab first.
      </div>
    );
  }

  return (
    <div className="p-4 overflow-y-auto h-full space-y-6">
      {phases.map(phase => (
        <div key={phase.id}>
          <h3 className="text-body font-semibold text-fg mb-3">
            {phase.name}
          </h3>
          <div className="space-y-3 ml-1">
            {phase.branches.map(branch => (
              <BranchPrdCard key={branch.id} wf={wf} phase={phase} branch={branch} folder={folder} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Halt banner -- says WHY a run stopped, which the status word alone cannot
// ---------------------------------------------------------------------------

// The banner is a neutral surface; only its icon carries the tone (calm
// redesign: the shared banner row, text in the foreground colour).
const HALT_TONE_ICON: Record<HaltTone, string> = {
  unknown: 'text-warn',
  rejected: 'text-err',
  failed: 'text-err',
  stopped: 'text-fg-muted',
};

function HaltBanner({ state }: { state?: WorkflowDetail['state'] }) {
  const halt = describeHalt(state?.haltReason, state?.haltDetails);
  if (!halt) return null;

  return (
    <div role="status" className="mx-4 mt-3 px-3 py-2 rounded-lg border border-line bg-surface-2 text-body text-fg">
      <div className="flex items-center gap-1.5 font-semibold">
        <ShieldAlert className={`w-3.5 h-3.5 shrink-0 ${HALT_TONE_ICON[halt.tone]}`} aria-hidden="true" />
        <span>{halt.title}</span>
        {halt.context && (
          <span className="font-mono font-normal text-cap text-fg-muted">{halt.context}</span>
        )}
      </div>
      <p className="text-cap text-fg-2 mt-1 leading-snug">{halt.detail}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Timeline tab -- the workflow's phases and branch loops (C-045, mounted
// 2026-10-27). Reads the workflow's entry in GET /api/ralph-loops/grouped, the
// same live list the Ralph loops page uses, keyed by the workflow's folder.
// ---------------------------------------------------------------------------

function WorkflowTimelineTab({ wf, wfId }: { wf: WorkflowDetail; wfId: string }) {
  const { data: grouped, isLoading } = useRalphLoopsGrouped();
  const startLoop = useStartRalphLoop();
  const stopLoop = useStopRalphLoop();
  const navigate = useNavigate();
  const folder = folderFromDir(wf.directory);
  const group = grouped?.workflows.find(g => g.folder === folder || g.folder === wfId);

  if (isLoading) return <div className="p-4 text-body text-fg-muted">Loading timeline...</div>;
  if (!group || group.phases.length === 0) {
    // No live branch loops (the run finished and its loops were cleared, or it
    // never ran): draw the phases from workflow.json and the run state rather
    // than claim there is nothing (BUILD-09).
    const rows = phaseRowsFromWorkflow(wf);
    if (rows.length === 0) {
      return (
        <div className="p-4 text-body text-fg-muted">
          This workflow has no phases yet. Add them in the Editor, or generate them from the Brief tab.
        </div>
      );
    }
    return (
      <div className="p-4 overflow-y-auto h-full space-y-3">
        <p className="text-cap text-fg-muted">This run has no live branch loops, so the phases come from the workflow definition and its last run.</p>
        <WorkflowPhaseList
          rows={rows}
          onSelectBranch={b => navigate(`/ralph-loops/${b.loopId}`)}
          canSelect={b => b.loopId !== null}
        />
      </div>
    );
  }
  return (
    <div className="p-4 overflow-y-auto h-full">
      <WorkflowTimeline
        workflow={group}
        onSelectLoop={id => navigate(`/ralph-loops/${id}`)}
        onStartLoop={id => startLoop.mutate(id)}
        onStopLoop={id => stopLoop.mutate(id)}
        showWorkflowLink={false}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// WorkflowDetailView
// ---------------------------------------------------------------------------

function WorkflowDetailView({ wfId, onBack }: { wfId: string; onBack: () => void }) {
  const { data: wf } = useWorkflow(wfId);
  const { data: agents } = useWorkflowAgents(wfId);
  const [tab, setTab] = useState<DetailTab>('editor');
  const [duplicating, setDuplicating] = useState(false);
  const startMut = useStartWorkflow();
  const stopMut = useStopWorkflow();
  const resetMut = useResetWorkflow();
  const rebuildMut = useRebuildWorkflow();
  const updateMut = useUpdateWorkflow();
  const updateAgentMut = useUpdateWorkflowAgent();
  // A phone reads the workflow as a list; the canvas editor is desktop-only (BUILD-04).
  const isPhone = useIsMobile();
  usePageTitle(wf?.name);

  if (!wf) return <div className="p-6 text-fg-2">Loading...</div>;

  const isRunning = wf.state?.status === 'running';

  // A SECOND ALLOWLIST, after the server's own. Every workflow-level setting the
  // editor can change must be named here as well as in `applyEditorSettings`, or
  // the control appears to work and the choice never leaves the browser. The
  // sibling of the documented `flowToWorkflow` trap: there a field missing from
  // a *NodeData type is destroyed, here one missing from this pick is never sent.
  // The whole object is deliberately NOT sent -- `workflow` is a WorkflowDetail,
  // so that would put `brief`, `steering` and `state` in every save body.
  function handleSave(updated: Workflow) {
    updateMut.mutate({ id: wfId, data: { phases: updated.phases, name: updated.name, maxParallelBranches: updated.maxParallelBranches, parallelPhases: updated.parallelPhases } });
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 border-b border-line">
        <div className="flex items-center gap-2 min-w-0 flex-1 max-sm:basis-full">
          <IconButton icon={ArrowLeft} label="Back to workflows" variant="ghost" onClick={onBack} />
          <h1 className="text-title font-semibold text-fg flex-1 min-w-0 truncate" title={wf.name}>{wf.name}</h1>
        </div>
        <StatusWord status={wf.state?.status || 'idle'} className="shrink-0 max-sm:mr-auto max-sm:ml-1" />
        <ChatWithThis
          context={buildWorkflowContext({ ...wf, folder: wfId, status: wf.state?.status || 'idle' })}
          compact
        />
        <OverflowMenu
          label={wf.name}
          actions={[{ label: 'Duplicate', icon: Copy, onSelect: () => setDuplicating(true) }]}
        />
        <WorkflowDeleteButton workflowId={wfId} workflowName={wf.name} onDeleted={onBack} />
      </div>

      <HaltBanner state={wf.state} />

      {/* Sections: ten tabs never fit a phone, so below sm they are one Select
          (no tab row running off the edge); from sm up an underline tab row. */}
      <div className="sm:hidden px-4 py-2 border-b border-line">
        <Select aria-label="Workflow section" value={tab} onChange={e => setTab(e.target.value as DetailTab)}>
          {DETAIL_TABS.map(t => <option key={t.key} value={t.key}>{t.key === 'editor' && isPhone ? 'Phases' : t.label}</option>)}
        </Select>
      </div>
      <div role="tablist" aria-label="Workflow sections" className="max-sm:hidden flex gap-x-5 px-4 border-b border-line overflow-x-auto [scrollbar-width:none]">
        {DETAIL_TABS.map(t => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`-mb-px shrink-0 flex items-center gap-1.5 h-10 coarse:h-11 border-b-2 text-body whitespace-nowrap transition-colors active:opacity-70 ${
              tab === t.key ? 'border-fg text-fg font-medium' : 'border-transparent text-fg-muted hover:text-fg-2'
            }`}
          >
            <t.icon className="w-3.5 h-3.5" aria-hidden="true" />
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-hidden">
        {tab === 'editor' && isPhone && <div className="h-full overflow-y-auto"><WorkflowInspect wf={wf} /></div>}
        {tab === 'editor' && !isPhone && (
          <Suspense fallback={<div className="p-6 text-fg-2">Loading editor...</div>}>
            <WorkflowEditor
              workflow={wf}
              agents={agents || []}
              isRunning={isRunning}
              onSave={handleSave}
              onStart={() => startMut.mutate(wfId)}
              onStop={() => stopMut.mutate(wfId)}
              onReset={(scope) => resetMut.mutate({ id: wfId, scope })}
              onRebuild={() => rebuildMut.mutate({ id: wfId })}
              onSaveAgent={(name, content) => updateAgentMut.mutate({ id: wfId, agentName: name, content })}
            />
          </Suspense>
        )}

        {tab === 'timeline' && <WorkflowTimelineTab wf={wf} wfId={wfId} />}

        {tab === 'brief' && <WorkflowBriefTab wf={wf} />}

        {tab === 'context' && <WorkflowContextTab wf={wf} />}

        {tab === 'agents' && <WorkflowAgentsTab wf={wf} agents={agents || []} />}

        {tab === 'prds' && <WorkflowPrdsTab wf={wf} />}

        {tab === 'output' && <WorkflowOutputTab wfId={wfId} isRunning={isRunning} />}

        {tab === 'log' && <WorkflowLogTab wfId={wfId} isRunning={isRunning} />}

        {tab === 'steering' && <WorkflowSteeringTab wf={wf} />}

        {tab === 'guardrails' && <WorkflowGuardrailsTab wf={wf} />}
      </div>

      {duplicating && (
        <DuplicateWorkflowModal workflowId={wfId} workflowName={wf.name} onClose={() => setDuplicating(false)} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Create flow
// ---------------------------------------------------------------------------

function CreateWorkflowFlow({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [source, setSource] = useState<'blank' | 'template' | 'ai'>('blank');
  const [selectedTemplate, setSelectedTemplate] = useState('');
  const [topology, setTopology] = useState<'linear' | 'diamond' | 'parallel-start' | 'multi-track'>('linear');
  const { data: templates } = useWorkflowTemplates();
  const createMut = useCreateWorkflow();
  const { triggerChat } = useChatTrigger();

  function slugify(text: string) {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  }

  function handleCreate() {
    if (!name.trim()) return;
    const topoParam = source === 'blank' ? topology : undefined;
    createMut.mutate(
      { name, templateName: source === 'template' ? selectedTemplate : undefined, topology: topoParam },
      {
        onSuccess: (data) => {
          const id = data.id || slugify(name);
          if (source === 'ai') {
            const slug = slugify(name);
            const topoHint = topology !== 'linear' ? ` Use a ${topology} topology structure (phases with appropriate dependsOn arrays).` : '';
            triggerChat(
              `Create a workflow called '${name}' (folder: WORKFLOWS/${slug}/). Interview me to understand the project requirements, then write the project brief to WORKFLOWS/${slug}/project-brief.md and generate the full workflow structure.${topoHint}`
            );
          }
          onCreated(id);
        },
      },
    );
  }

  return (
    <div className="max-w-lg mx-auto mt-12 max-sm:mt-4 space-y-6">
      <h2 className="text-heading font-semibold text-fg">New workflow</h2>

      <Field label="Name">
        <Input
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder="e.g., Bakery Business Plan"
          autoFocus
        />
      </Field>

      <div role="group" aria-labelledby="wf-source-label">
        <div id="wf-source-label" className="text-body font-medium text-fg-2 mb-2">Source</div>
        <div className="flex gap-2">
          <button
            type="button"
            aria-pressed={source === 'blank'}
            onClick={() => setSource('blank')}
            className={`${PILL_TOGGLE} flex-1 p-3 rounded-lg text-cap text-center transition-press duration-100 active:scale-[0.97]
 ${source === 'blank'
                ? 'border-line-strong bg-surface-2 text-fg'
                : 'border-line text-fg-2 hover:border-line-strong'
              }`}
          >
            Blank canvas
          </button>
          <button
            type="button"
            aria-pressed={source === 'template'}
            onClick={() => setSource('template')}
            className={`${PILL_TOGGLE} flex-1 p-3 rounded-lg text-cap text-center transition-press duration-100 active:scale-[0.97]
 ${source === 'template'
                ? 'border-line-strong bg-surface-2 text-fg'
                : 'border-line text-fg-2 hover:border-line-strong'
              }`}
          >
            From template
          </button>
          <button
            type="button"
            aria-pressed={source === 'ai'}
            onClick={() => setSource('ai')}
            className={`${PILL_TOGGLE} flex-1 p-3 rounded-lg text-cap text-center transition-press flex items-center justify-center gap-1.5 duration-100 active:scale-[0.97]
 ${source === 'ai'
                ? 'border-line-strong bg-surface-2 text-fg'
                : 'border-line text-fg-2 hover:border-line-strong'
              }`}
          >
            <Sparkles className="w-3 h-3" />
            Create with AI
          </button>
        </div>
        {source === 'ai' && (
          <p className="text-mini text-fg-2 mt-2">
            The AI will interview you in the chat panel, write the project brief, and generate the workflow structure.
          </p>
        )}
      </div>

      {source !== 'template' && (
        <div role="group" aria-labelledby="wf-topology-label">
          <div id="wf-topology-label" className="text-body font-medium text-fg-2 mb-2">Topology</div>
          <div className="grid grid-cols-2 gap-2">
            {([
              { id: 'linear' as const, label: 'Sequential', desc: 'Each phase depends on the previous', ascii: 'P1->P2->P3' },
              { id: 'diamond' as const, label: 'Diamond', desc: 'Fan-out then merge', ascii: 'P1->[P2|P3]->P4' },
              { id: 'parallel-start' as const, label: 'Independent tracks', desc: 'Parallel start, single merge', ascii: '[P1|P2|P3]->P4' },
              { id: 'multi-track' as const, label: 'Dual pipeline', desc: 'Two parallel sequential tracks', ascii: 'P1->[P2->P4|P3->P5]->P6' },
 ]).map(t => (
 <button
 key={t.id}
 type="button"
 aria-pressed={topology === t.id}
 onClick={() => setTopology(t.id)}
 className={`p-2.5 rounded-lg border text-left transition-press duration-100 active:scale-[0.97]
 ${topology === t.id
 ? 'border-line-strong bg-surface-2'
                    : 'border-line hover:border-line-strong'
                  }`}
              >
                <pre className="text-micro leading-tight font-mono text-fg-2 overflow-hidden">{t.ascii}</pre>
                <div className="text-cap font-medium text-fg mt-1">{t.label}</div>
                <div className="text-micro text-fg-2">{t.desc}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {source === 'template' && templates && templates.length > 0 && (
 <div className="space-y-2 max-h-60 overflow-y-auto">
 {templates.map(tpl => (
 <div
 key={tpl.filename}
 onClick={() => setSelectedTemplate(tpl.filename)}
 className={`p-3 rounded-lg border cursor-pointer text-cap transition-press duration-100 active:scale-[0.97]
 ${selectedTemplate === tpl.filename
 ? 'border-line-strong bg-surface-2'
                  : 'border-line hover:border-line-strong'
                }`}
            >
              <div className="font-semibold text-fg">{tpl.name}</div>
              <div className="text-fg-2 mt-0.5">{tpl.description}</div>
            </div>
          ))}
        </div>
      )}

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" onClick={handleCreate} disabled={!name.trim()} loading={createMut.isPending}>
          {createMut.isPending ? 'Creating...' : 'Create'}
        </Button>
      </div>
    </div>
  );
}

const workflowHref = (id: string) => `/workflows/${encodeURIComponent(id)}`;

// ---------------------------------------------------------------------------
// Sort keys
// ---------------------------------------------------------------------------

type WorkflowSortKey = 'name' | 'phases' | 'cost' | 'updated';

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export default function WorkflowsPage() {
  const { data: workflows, isLoading } = useWorkflows();
  const startMut = useStartWorkflow();
  const stopMut = useStopWorkflow();
  const { id: selectedId } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const selectWorkflow = (id: string) => navigate(workflowHref(id));
  const deselectWorkflow = () => navigate('/workflows');

  const [creating, setCreating] = useState(false);

  // Filter state
  const [filters, setFilters] = useState<WorkflowFilters>({ search: '', status: 'all' });

  // Sort state persisted to localStorage
  const [sortKey, setSortKey] = useState<WorkflowSortKey>(() => {
    try { return (localStorage.getItem('workflows.sortKey') as WorkflowSortKey) || 'name'; } catch { return 'name'; }
  });
  const [sortAsc, setSortAsc] = useState(() => {
    try { return localStorage.getItem('workflows.sortAsc') !== 'false'; } catch { return true; }
  });

  // Collapsed status groups. Every group starts OPEN (BUILD-10: Complete and
  // Halted started folded, so 1 of 8 workflows showed on a first visit).
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());

  // Keyboard navigation (via shared hook)

  // Persist state
  useEffect(() => {
    try { localStorage.setItem('workflows.sortKey', sortKey); } catch { /* ignore */ }
  }, [sortKey]);

  useEffect(() => {
    try { localStorage.setItem('workflows.sortAsc', String(sortAsc)); } catch { /* ignore */ }
  }, [sortAsc]);

  // The Cost column only when some workflow has spent something (BUILD-29: an
  // always-empty column read as missing data).
  const showCost = useMemo(() => (workflows || []).some(w => w.cost.total > 0), [workflows]);

  // Status counts
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const w of workflows || []) {
      counts[w.status] = (counts[w.status] || 0) + 1;
    }
    return counts;
  }, [workflows]);

  // Filter function
  const matchesFilters = useCallback((wf: WorkflowSummary): boolean => {
    if (filters.search) {
      const q = filters.search.toLowerCase();
      if (!wf.name.toLowerCase().includes(q) && !wf.folder.toLowerCase().includes(q)) return false;
    }
    if (filters.status !== 'all' && wf.status !== filters.status) return false;
    return true;
  }, [filters]);

  // Sort function
  const sortWorkflows = useCallback((list: WorkflowSummary[]): WorkflowSummary[] => {
    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'name':
          cmp = a.name.localeCompare(b.name);
          break;
        case 'phases':
          cmp = a.phaseCount - b.phaseCount;
          break;
        case 'cost':
          cmp = a.cost.total - b.cost.total;
          break;
        case 'updated': {
          const at = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
          const bt = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
          cmp = at - bt;
          break;
        }
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [sortKey, sortAsc]);

  // Build render items
  type RenderItem =
    | { type: 'group-header'; key: string; name: string; status: string; count: number; collapsed: boolean }
    | { type: 'wf-row'; key: string; wf: WorkflowSummary };

  const renderItems = useMemo(() => {
    const filtered = (workflows || []).filter(matchesFilters);
    const items: RenderItem[] = [];

    // Group by status with collapsible headers
    const statusOrder = ['running', 'idle', 'complete', 'failed', 'halted'] as const;
    for (const status of statusOrder) {
      const group = filtered.filter(w => w.status === status);
      if (group.length === 0) continue;
      const collapsed = collapsedGroups.has(status);
      items.push({ type: 'group-header', key: `gh:${status}`, name: status.charAt(0).toUpperCase() + status.slice(1), status, count: group.length, collapsed });
      if (!collapsed) {
        for (const wf of sortWorkflows(group)) {
          items.push({ type: 'wf-row', key: wf.id, wf });
        }
      }
    }

    return items;
  }, [workflows, matchesFilters, collapsedGroups, sortWorkflows]);

  // Row indices for keyboard nav
  const rowIndices = useMemo(() => {
    return renderItems.reduce<number[]>((acc, item, i) => {
      if (item.type === 'wf-row') acc.push(i);
      return acc;
    }, []);
  }, [renderItems]);

  const { highlightedIndex } = useKeyboardNav({
    itemCount: renderItems.length,
    rowIndices,
    onSelect: (idx) => {
      const item = renderItems[idx];
      if (item?.type === 'wf-row') selectWorkflow(item.wf.folder || item.wf.id);
    },
    disabled: !!selectedId,
    resetDeps: [filters, sortKey, sortAsc],
  });

  const toggleSort = (key: WorkflowSortKey) => {
    if (sortKey === key) setSortAsc(prev => !prev);
    else { setSortKey(key); setSortAsc(true); }
  };

  const toggleCollapse = (status: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      return next;
    });
  };

  if (selectedId) {
    return <WorkflowDetailView wfId={selectedId} onBack={deselectWorkflow} />;
  }

  if (creating) {
    return (
      <div>
        <CreateWorkflowFlow
          onCreated={id => { setCreating(false); selectWorkflow(id); }}
          onCancel={() => setCreating(false)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-baseline gap-2 min-w-0">
          <h1 className="text-heading font-semibold text-fg">Workflows</h1>
          {workflows && <span className="font-mono tabular-nums text-cap text-fg-muted">{workflows.length}</span>}
        </div>
        <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>New workflow</Button>
      </div>

      {/* Filter bar */}
      <WorkflowFilterBar filters={filters} onChange={setFilters} counts={statusCounts} />

      {isLoading ? (
        <div className="text-fg-muted text-body">Loading workflows...</div>
      ) : !workflows || workflows.length === 0 ? (
        <div className="text-center py-12 rounded-xl border border-line dot-grid">
          <div className="w-11 h-11 mx-auto mb-3 grid place-items-center rounded-xl border border-line bg-surface-2 text-fg-2">
            <GitBranch className="w-5 h-5" aria-hidden="true" />
          </div>
          <p className="text-body font-semibold text-fg">No workflows yet</p>
          <p className="text-body text-fg-muted mt-1">Create one to orchestrate multi-phase, multi-agent projects.</p>
        </div>
      ) : (
        <div className="border border-line rounded-xl bg-surface-2 overflow-hidden">
            {/* Sort header, in the rows' column widths */}
            <div className="flex items-center gap-3 pl-3 pr-2 py-1.5 border-b border-line text-cap text-fg-muted">
              <span className="w-4 shrink-0" aria-hidden="true" />
              {([
                ['name', 'Name', 'flex-1 text-left'],
                ['phases', 'Phases', COL_SHAPE],
                ...(showCost ? [['cost', 'Cost', COL_COST] as const] : []),
                ['updated', 'Updated', COL_UPDATED],
              ] as const).map(([key, label, cls]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => toggleSort(key)}
                  aria-label={`Sort by ${label.toLowerCase()}${sortKey === key ? (sortAsc ? ', ascending' : ', descending') : ''}`}
                  className={`${cls} inline-flex items-center gap-1 ${key === 'name' ? '' : 'sm:justify-end'} min-h-6 coarse:min-h-11 coarse:min-w-11 coarse:px-1 hover:text-fg-2 transition-colors active:opacity-70 ${sortKey === key ? 'text-fg' : ''}`}
                >
                  {label}
                  {sortKey === key && (sortAsc ? <ChevronUp className="w-3 h-3" aria-hidden="true" /> : <ChevronDown className="w-3 h-3" aria-hidden="true" />)}
                </button>
              ))}
              <span className="w-5 coarse:w-9 shrink-0 max-sm:hidden" aria-hidden="true" />
            </div>

            {/* Rows */}
            {renderItems.length === 0 ? (
              <div className="py-8 text-center text-body text-fg-muted">No workflows match your filters</div>
            ) : (
              renderItems.map((item, idx) => {
                if (item.type === 'group-header') {
                  return (
                    <WorkflowGroupHeader
                      key={item.key}
                      status={item.status}
                      count={item.count}
                      collapsed={item.collapsed}
                      onToggle={() => toggleCollapse(item.status)}
                    />
                  );
                }
                return (
                  <div key={item.key} data-nav-index={idx}>
                    <WorkflowRow
                      wf={item.wf}
                      href={workflowHref(item.wf.folder || item.wf.id)}
                      highlighted={idx === highlightedIndex}
                      showCost={showCost}
                      onStart={() => startMut.mutate(item.wf.folder || item.wf.id)}
                      onStop={() => stopMut.mutate(item.wf.folder || item.wf.id)}
                    />
                  </div>
                );
              })
            )}
          </div>
      )}
    </div>
  );
}
