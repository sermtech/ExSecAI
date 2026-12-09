import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { X, FileText, Info } from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import type { ReactNode } from 'react';
import type { Node } from '@xyflow/react';
import type { WorkflowDetail, WorkflowBranchDetail } from '../../lib/types';
import type { BranchNodeData, PhaseNodeData, GateNodeData } from '../../lib/workflow-editor-utils';
import { gateStatusLabel } from '../../lib/workflow-halt';
import { useWorkflowBranchLog } from '../../hooks/useWorkflows';
import { useLogStream } from '../../hooks/useLogStream';
import { ActivityCardStream } from '../logs/ActivityCardStream';
import { StatusWord } from '../flow/StatusWord';
import { statusWord } from '../flow/status-word';

interface NodeDetailPanelProps {
  node: Node;
  workflow: WorkflowDetail;
  branchDetails: WorkflowBranchDetail[];
  onClose: () => void;
  /** The branch "..." menu: the touch path of the canvas's right-click menu. */
  branchActions?: ReactNode;
}

type TabId = 'logs' | 'info';

/** A node's status as an icon + sentence-case word. gateStatusLabel only rewrites
 *  'error' ("no verdict"), which no branch or phase carries, so it is safe for
 *  every node type here. */
function StatusBadge({ status }: { status?: string }) {
  const s = status || 'pending';
  const label = s === 'error' ? 'No verdict' : statusWord(gateStatusLabel(s));
  return <StatusWord status={s === 'error' ? 'paused' : s} label={label} />;
}

/** A sentence-case field label (the old uppercase micro-labels were headings in disguise). */
function FieldLabel({ children, className = 'mb-0.5' }: { children: ReactNode; className?: string }) {
  return <div className={`text-cap text-fg-muted ${className}`}>{children}</div>;
}

function formatElapsed(startedAt?: string | null): string {
  if (!startedAt) return '--';
  const diffMs = Date.now() - new Date(startedAt).getTime();
  if (diffMs < 0) return '--';
  const secs = Math.floor(diffMs / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return `${mins}m ${remSecs}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

// ---------------------------------------------------------------------------
// Branch detail content
// ---------------------------------------------------------------------------

function BranchDetail({ node, workflow, branchDetails }: {
  node: Node;
  workflow: WorkflowDetail;
  branchDetails: WorkflowBranchDetail[];
}) {
  const d = node.data as unknown as BranchNodeData;
  const [tab, setTab] = useState<TabId>('logs');
  const isRunning = d.status === 'running';

  const { data: logData } = useWorkflowBranchLog(
    workflow.id,
    d.branchId,
    tab === 'logs',
  );

  const sseUrl = (isRunning && tab === 'logs')
    ? `/api/workflows/${encodeURIComponent(workflow.id)}/branches/${encodeURIComponent(d.branchId)}/log/stream`
    : null;
  const { lines: sseLines, connected: sseConnected } = useLogStream(sseUrl);

  const mergedLines = useMemo(() => {
    if (sseConnected && sseLines.length > 0) return sseLines;
    return logData?.lines ?? [];
  }, [sseConnected, sseLines, logData?.lines]);

  // JSONL trace SSE URL for structured activity cards
  const traceUrl = (isRunning && tab === 'logs')
    ? `/api/workflows/${encodeURIComponent(workflow.id)}/branches/${encodeURIComponent(d.branchId)}/trace/stream`
    : null;

  const detail = branchDetails.find(bd => bd.id === d.branchId);

  return (
    <>
      <div className="flex items-center gap-2 px-4 py-3 border-b border-line">
        <span className="text-sm font-semibold text-fg truncate flex-1">{d.label}</span>
        <StatusBadge status={d.status} />
      </div>

      {/* Tabs */}
      <div className="flex border-b border-line">
        <button
          onClick={() => setTab('logs')}
          className={`flex items-center gap-1 px-4 py-2 coarse:min-h-11 text-xs font-medium border-b-2 transition-colors active:opacity-70 ${
            tab === 'logs'
              ? 'border-fg text-fg'
              : 'border-transparent text-fg-muted hover:text-fg-2'
          }`}
        >
          <FileText className="w-3 h-3" /> Logs
          {sseConnected && <span className="ml-1 w-1.5 h-1.5 rounded-full bg-ok animate-pulse inline-block" title="Live" />}
        </button>
        <button
          onClick={() => setTab('info')}
          className={`flex items-center gap-1 px-4 py-2 coarse:min-h-11 text-xs font-medium border-b-2 transition-colors active:opacity-70 ${
            tab === 'info'
              ? 'border-fg text-fg'
              : 'border-transparent text-fg-muted hover:text-fg-2'
          }`}
        >
          <Info className="w-3 h-3" /> Info
        </button>
      </div>

      {tab === 'logs' && (
        <div className="flex-1 min-h-0 overflow-auto">
          <ActivityCardStream
            taskName=""
            jsonlUrl={traceUrl}
            isRunning={isRunning}
            fallbackLines={mergedLines}
          />
        </div>
      )}

      {tab === 'info' && (
        <div className="flex-1 overflow-auto p-4 space-y-3 text-xs text-fg-2">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <FieldLabel>Agent</FieldLabel>
              <div className="text-fg font-mono">{d.agent}</div>
            </div>
            <div>
              <FieldLabel>Model</FieldLabel>
              <div className={d.model ? 'text-fg font-mono break-all' : 'text-fg'}>{d.model || 'Global default'}</div>
            </div>
            <div>
              <FieldLabel>Elapsed</FieldLabel>
              <div className="text-fg font-mono tabular-nums">{isRunning ? formatElapsed(d.startedAt) : (d.startedAt ? 'done' : '--')}</div>
            </div>
            <div>
              <FieldLabel>Max iterations</FieldLabel>
              <div className="text-fg font-mono tabular-nums">{d.maxIterations}</div>
            </div>
            <div>
              <FieldLabel>PRD file</FieldLabel>
              <div className="text-fg font-mono truncate" title={d.prdFile}>{d.prdFile}</div>
            </div>
          </div>

          {d.agentPersona && (
            <div>
              <FieldLabel>Persona</FieldLabel>
              <div className="text-fg font-mono break-all">{d.agentPersona}</div>
            </div>
          )}

          {/* Stories progress */}
          {detail?.loop && (
            <div>
              <FieldLabel className="mb-1">Stories progress</FieldLabel>
              <div className="flex items-center gap-2">
                <div className="flex-1 h-2 bg-surface-2 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-fg-muted rounded-full transition-all"
                    style={{ width: `${detail.loop.storiesTotal ? Math.round((detail.loop.storiesDone || 0) / detail.loop.storiesTotal * 100) : 0}%` }}
                  />
                </div>
                <span className="text-fg font-mono tabular-nums">
                  {detail.loop.storiesDone || 0}/{detail.loop.storiesTotal || 0}
                </span>
              </div>
            </div>
          )}

          {detail?.ralphLoopId && (
            <div>
              <FieldLabel>Ralph loop id</FieldLabel>
              <div className="text-fg truncate font-mono text-micro">{detail.ralphLoopId}</div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Phase detail content
// ---------------------------------------------------------------------------

function PhaseDetail({ node, workflow, branchDetails }: {
  node: Node;
  workflow: WorkflowDetail;
  branchDetails: WorkflowBranchDetail[];
}) {
  const d = node.data as unknown as PhaseNodeData;
  const ps = workflow.state?.phases[d.phaseId];
  const phaseBranches = branchDetails.filter(bd => bd.phaseId === d.phaseId);

  return (
    <>
      <div className="flex items-center gap-2 px-4 py-3 border-b border-line">
        <span className="text-sm font-semibold text-fg truncate flex-1">{d.label}</span>
        <StatusBadge status={d.status} />
      </div>

      <div className="flex-1 overflow-auto p-4 space-y-3 text-xs">
        {/* Branch summary */}
        <div>
          <FieldLabel className="mb-2">Branches</FieldLabel>
          <div className="space-y-1.5">
            {phaseBranches.map(b => (
              <div key={b.id} className="flex items-center gap-2 px-2 py-1.5 rounded bg-surface-2">
                <span className="text-fg flex-1 truncate">{b.name}</span>
                <StatusWord status={b.status} />
              </div>
            ))}
            {phaseBranches.length === 0 && (
              <div className="text-fg-2 italic">No branches</div>
            )}
          </div>
        </div>

        {/* Gate status */}
        {ps?.gate && (
          <div>
            <FieldLabel className="mb-1">Gate</FieldLabel>
            <div className="px-2 py-1.5 rounded bg-surface-2">
              <div className="flex items-center gap-2">
                <span className="text-fg">Status: {gateStatusLabel(ps.gate.status)}</span>
                {ps.gate.retries > 0 && (
                  <span className="text-warn">(<span className="font-mono tabular-nums">{ps.gate.retries}</span> retries)</span>
                )}
              </div>
              {ps.gate.status === 'error' && (
                <div className="mt-1 text-warn">
                  The evaluator could not be run or read, so the work was never assessed.
                </div>
              )}
              {ps.gate.attempts.length > 0 && (
                <div className="mt-2 space-y-1">
                  {ps.gate.attempts.map((a, i) => (
                    <div key={i} className="text-micro px-1.5 py-1 rounded bg-surface">
                      <span className={a.verdict === 'pass' ? 'text-ok' : 'text-err'}>
                        Attempt {i + 1}: {a.verdict === 'pass' ? 'Pass' : 'Fail'}
                      </span>
                      {a.reasoning && <div className="text-fg-2 mt-0.5">{a.reasoning}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Gate detail content
// ---------------------------------------------------------------------------

function GateDetail({ node, workflow }: {
  node: Node;
  workflow: WorkflowDetail;
}) {
  const d = node.data as unknown as GateNodeData;
  const ps = workflow.state?.phases[d.phaseId];
  const gateState = ps?.gate;

  return (
    <>
      <div className="flex items-center gap-2 px-4 py-3 border-b border-line">
        <span className="text-sm font-semibold text-fg truncate flex-1">{d.label}</span>
        <StatusBadge status={d.status} />
      </div>

      <div className="flex-1 overflow-auto p-4 space-y-3 text-xs">
        {/* No verdict -- the evaluator itself could not be run or read. */}
        {gateState?.status === 'error' && (
          <div className="px-2 py-1.5 rounded bg-surface-2 border border-line">
            <div className="font-semibold text-warn">No verdict obtained</div>
            <div className="text-fg-2 mt-0.5">
              The evaluator could not be run or read, so this gate never assessed the
              work. This is not a judgement about the work itself.
            </div>
          </div>
        )}

        {/* Verify precondition */}
        {d.verifyCmd && (
          <div>
            <FieldLabel>Verify command</FieldLabel>
            <div className="text-fg font-mono break-all">{d.verifyCmd}</div>
            <div className="text-micro text-fg-muted mt-0.5">
              Runs before the judge. Nonzero exit fails the gate.
            </div>
          </div>
        )}

        {/* Criteria */}
        <div>
          <FieldLabel className="mb-1">Criteria</FieldLabel>
          <div className="space-y-1">
            {d.criteria.map((c, i) => {
              const lastAttempt = gateState?.attempts?.length ? gateState.attempts[gateState.attempts.length - 1] : null;
              const isFailed = lastAttempt?.failedCriteria?.includes(c);
              const isPassed = lastAttempt && !isFailed;
              return (
                <div key={i} className="flex items-start gap-2 px-2 py-1 rounded bg-surface-2">
                  <span className={`mt-0.5 font-mono ${isPassed ? 'text-ok' : isFailed ? 'text-err' : 'text-fg-muted'}`}>
                    {isPassed ? '[ok]' : isFailed ? '[x]' : '[ ]'}
                  </span>
                  <span className="text-fg">{c}</span>
                </div>
              );
            })}
            {d.criteria.length === 0 && (
              <div className="text-fg-2 italic">No criteria defined</div>
            )}
          </div>
        </div>

        {/* Config */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <FieldLabel>Action on fail</FieldLabel>
            <div className="text-fg font-mono">{d.actionOnFail}</div>
          </div>
          <div>
            <FieldLabel>Max retries</FieldLabel>
            <div className="text-fg font-mono tabular-nums">{d.maxRetries}</div>
          </div>
        </div>

        {/* Attempt history */}
        {gateState && gateState.attempts.length > 0 && (
          <div>
            <FieldLabel className="mb-1">Attempt history</FieldLabel>
            <div className="space-y-1.5">
              {gateState.attempts.map((a, i) => (
                <div key={i} className="px-2 py-1.5 rounded bg-surface-2 border border-line">
                  <div className="flex items-center gap-2">
                    <span className={`font-semibold ${a.verdict === 'pass' ? 'text-ok' : 'text-err'}`}>
                      Attempt {i + 1}: {a.verdict === 'pass' ? 'Pass' : 'Fail'}
                    </span>
                    <span className="text-micro text-fg-muted font-mono tabular-nums">{a.attemptedAt}</span>
                  </div>
                  {a.reasoning && (
                    <div className="text-fg-2 mt-1">{a.reasoning}</div>
                  )}
                  {a.failedCriteria?.length > 0 && (
                    <div className="text-err mt-1">
                      Failed: {a.failedCriteria.join(', ')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Main panel
// ---------------------------------------------------------------------------

export default function NodeDetailPanel({ node, workflow, branchDetails, onClose, branchActions }: NodeDetailPanelProps) {
  const [width, setWidth] = useState(() => {
    try {
      const saved = localStorage.getItem('wf-detail-panel-width');
      return saved ? parseInt(saved, 10) : 400;
    } catch { return 400; }
  });

  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const onDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: width };

    function onMove(ev: MouseEvent) {
      if (!dragRef.current) return;
      const delta = dragRef.current.startX - ev.clientX;
      const next = Math.max(300, Math.min(800, dragRef.current.startWidth + delta));
      setWidth(next);
    }

    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      try { localStorage.setItem('wf-detail-panel-width', String(width)); } catch { /* */ }
      dragRef.current = null;
    }

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [width]);

  // Persist width on change
  useEffect(() => {
    try { localStorage.setItem('wf-detail-panel-width', String(width)); } catch { /* */ }
  }, [width]);

  return (
    <div
      className="flex flex-col border-l border-line bg-surface overflow-hidden transform transition-transform duration-200 max-lg:w-full! max-lg:min-w-0! max-lg:h-[60dvh] max-lg:shrink-0 max-lg:border-l-0 max-lg:border-t"
      style={{ width: `${width}px`, minWidth: '300px', maxWidth: '800px' }}
    >
      {/* Drag handle: a mouse resize, and on a phone the panel is full width anyway. */}
      <div
        className="absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-accent transition-colors z-sticky max-lg:hidden"
        onMouseDown={onDragStart}
      />

      {/* Close button */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-line">
        <span className="text-cap text-fg-muted font-medium">
          {node.type === 'branch' ? 'Branch' : node.type === 'phase' ? 'Phase' : 'Gate'} detail
        </span>
        <div className="flex items-center gap-1">
          {branchActions}
          <IconButton icon={X} label="Close panel" onClick={onClose} />
        </div>
      </div>

      {/* Content */}
      {node.type === 'branch' && (
        <BranchDetail node={node} workflow={workflow} branchDetails={branchDetails} />
      )}
      {node.type === 'phase' && (
        <PhaseDetail node={node} workflow={workflow} branchDetails={branchDetails} />
      )}
      {node.type === 'gate' && (
        <GateDetail node={node} workflow={workflow} />
      )}
    </div>
  );
}
