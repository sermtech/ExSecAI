import { useState } from 'react';
import { FileText, Download, CheckCircle, AlertCircle, Eye, FolderOpen, Folder, Trash2 } from 'lucide-react';
import type { ResultData, OutputFile, TraceEvent, Event } from '../../lib/types';
import RevealButton from '../RevealButton';
import { ActivityCardStream } from '../logs/ActivityCardStream';
import { FilePreviewModal } from '../files/FilePreviewModal';
import SubagentPanel from './SubagentPanel';
import { OUTPUT_TABS, initialTab, sessionTime, type OutputTab } from './task-output';
import { Button, CONTROL_BASE, VARIANT_CLASS } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';

// The Download link must be an <a download>, so it cannot be an IconButton; it
// borrows IconButton's shared base and sm size so the two sit as a matched pair.
const ICON_LINK = `${CONTROL_BASE} ${VARIANT_CLASS.ghost} w-7 h-7 coarse:min-w-11 coarse:min-h-11`;

// ---- Trace event color map (module-level constant) ----

// Calm trace: the event type is mono and mostly neutral; colour only where it
// carries meaning (failure, success, a retry). No per-type rainbow.
const TRACE_TYPE_TONE: Record<string, string> = {
  error: 'text-err',
  subtask_error: 'text-err',
  subtask_complete: 'text-ok',
  retry: 'text-warn',
  subtask_activity: 'text-fg-muted',
};

function getTraceColor(evt: TraceEvent): string {
  if (evt.type === 'session_end') {
    return evt.status === 'failed' ? 'text-err' : 'text-ok';
  }
  return TRACE_TYPE_TONE[evt.type] || 'text-fg-2';
}

function getTraceDisplayText(evt: TraceEvent): string {
  switch (evt.type) {
    case 'tool_call':
    case 'tool_result':
      return evt.tool || '';
    case 'session_start':
      return evt.model || '';
    case 'session_end':
      return `${evt.status || ''}${evt.turn ? ` (${evt.turn} turns)` : ''}`;
    case 'turn_end':
      return `Turn ${evt.turn || ''}`;
    case 'error':
      return `${evt.errorType || ''}: ${evt.message || ''}`;
    case 'evaluation_end':
      return evt.passed ? 'PASSED' : 'FAILED';
    case 'retry':
      return `Attempt ${evt.turn || ''}`;
    case 'subtask_spawn':
      return `Spawned: ${evt.goal || evt.message || ''}`;
    case 'subtask_complete':
      return `Completed${evt.cost != null ? ` ($${evt.cost.toFixed(4)})` : ''}`;
    case 'subtask_error':
      return `Failed: ${evt.error || ''}`;
    case 'subtask_activity':
      return `Step ${evt.step || ''}${evt.event === 'tool_call' ? `: ${evt.tool || ''}` : ''}`;
    case 'factory_multiagent_start':
      return 'Multi-agent analysis starting...';
    case 'factory_multiagent_complete':
      return `${evt.agents || 0} agents, ${evt.pattern || ''}`;
    case 'factory_planning_start':
      return 'Hierarchical planning...';
    case 'factory_planning_complete':
      return `${evt.phases || 0} phases`;
    case 'factory_decompose':
      return `Decomposed into ${evt.childTasks || '?'} child tasks`;
    case 'factory_context_injected':
      return [evt.hasMultiAgent && 'multi-agent', evt.hasPlan && 'plan', evt.hasCheckpoint && 'checkpoint'].filter(Boolean).join(' + ');
    case 'factory_steering_injected':
      return `Steering guidance (${evt.length || 0} chars)`;
    case 'factory_skill_extraction_start':
      return 'Extracting skill patterns...';
    case 'factory_skill_extraction_complete':
      return 'Skill extraction done';
    default:
      return '';
  }
}

// ---- Shared type for outputs data ----
interface OutputsData {
  files?: OutputFile[];
  folders?: string[];
}

function normalizeOutputs(outputs: OutputFile[] | OutputsData | undefined): { files: OutputFile[]; folders: string[] } {
  if (!outputs) return { files: [], folders: [] };
  if (Array.isArray(outputs)) return { files: outputs, folders: [] };
  return { files: outputs.files || [], folders: outputs.folders || [] };
}

// ---- File extension priority sort ----

const FILE_EXT_PRIORITY: Record<string, number> = {
  md: 1, txt: 1,
  csv: 2, pdf: 2, html: 2, docx: 2,
  json: 3, yaml: 3, yml: 3, log: 3, xml: 3,
  js: 4, ts: 4, py: 4, sh: 4, bat: 4,
  jsonl: 9,
};

function getFileSortPriority(fileName: string): number {
  const base = fileName.includes('/') ? (fileName.split('/').pop() || fileName) : fileName;
  const dot = base.lastIndexOf('.');
  if (dot === -1) return 5;
  return FILE_EXT_PRIORITY[base.slice(dot + 1).toLowerCase()] ?? 5;
}

function sortFilesByType(files: OutputFile[]): OutputFile[] {
  return [...files].sort((a, b) => {
    const pa = getFileSortPriority(a.name);
    const pb = getFileSortPriority(b.name);
    if (pa !== pb) return pa - pb;
    return (a.name.split('/').pop() || '').localeCompare(b.name.split('/').pop() || '');
  });
}

function taskFileUrl(taskName: string, segment: string, filePath: string): string {
  const encodedFile = encodeURIComponent(filePath);
  if (taskName.includes('/')) {
    return `/api/tasks/by-name/${taskName}/${segment}/${encodedFile}`;
  }
  return `/api/tasks/${encodeURIComponent(taskName)}/${segment}/${encodedFile}`;
}

// ---- File Row ----

interface FileRowProps {
  file: OutputFile;
  downloadUrl: string;
  onPreview: () => void;
  showFolderPath?: boolean;
}

function FileRow({ file, downloadUrl, onPreview, showFolderPath = true }: FileRowProps) {
  const fileName = showFolderPath ? file.name : file.name.split('/').pop() || file.name;

  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1 coarse:py-0 hover:bg-surface-2 transition-colors group">
      <button
        type="button"
        onClick={onPreview}
        title={fileName}
        className="active:opacity-70 flex items-center gap-3 min-w-0 min-h-7 coarse:min-h-11 text-left hover:text-accent transition-colors"
      >
        <Icon icon={FileText} size="sm" className="text-fg-muted shrink-0" />
        <span className="text-sm truncate">{fileName}</span>
      </button>
      <div className="flex items-center gap-3 shrink-0">
        <span className="text-xs font-mono text-fg-muted">
          {(file.size / 1024).toFixed(1)}KB
        </span>
        <span className="text-xs text-fg-muted hidden sm:inline">
          {new Date(file.modified).toLocaleString()}
        </span>
        {/* Revealed on hover only where there IS hover (a mouse at md+); a
            finger always sees them, and keyboard focus reveals them too. */}
        <div className="flex items-center gap-1 md:fine:opacity-0 md:fine:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          <IconButton icon={Eye} label="Preview" size="sm" onClick={onPreview} />
          <a href={downloadUrl} download className={ICON_LINK} title="Download" aria-label="Download">
            <Icon icon={Download} />
          </a>
        </div>
      </div>
    </div>
  );
}

// ---- Unified Output Files ----

interface UnifiedOutputFilesProps {
  taskName: string;
  outputs: OutputFile[] | OutputsData | undefined;
  collapsedFolders: Set<string>;
  onToggleFolder: (folder: string) => void;
  onPreview: (filePath: string) => void;
  onRefresh: () => void;
}

function UnifiedOutputFiles({ taskName, outputs, collapsedFolders, onToggleFolder, onPreview, onRefresh }: UnifiedOutputFilesProps) {
  const [deletingFolder, setDeletingFolder] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  if (outputs === undefined) return null;

  const { files, folders } = normalizeOutputs(outputs);

  if (files.length === 0) {
    return (
      <div className="flex items-center gap-2 py-2">
        <FileText className="w-3.5 h-3.5 text-fg-muted" />
        <span className="text-body text-fg-muted">No output files yet</span>
      </div>
    );
  }

  // Group files by folder
  const filesByFolder: Record<string, OutputFile[]> = {};
  const rootFiles: OutputFile[] = [];

  for (const file of files) {
    const slashIdx = file.name.indexOf('/');
    if (slashIdx !== -1) {
      const folder = file.name.substring(0, slashIdx);
      if (!filesByFolder[folder]) filesByFolder[folder] = [];
      filesByFolder[folder].push(file);
    } else {
      rootFiles.push(file);
    }
  }

  for (const folder of folders) {
    if (!filesByFolder[folder]) filesByFolder[folder] = [];
  }

  // Sort folders reverse-date (newest first), sort files within by extension priority
  const sortedFolders = Object.keys(filesByFolder).sort((a, b) => b.localeCompare(a));
  const sortedRootFiles = sortFilesByType(rootFiles);
  for (const folder of sortedFolders) {
    filesByFolder[folder] = sortFilesByType(filesByFolder[folder]);
  }

  const handleDeleteFolder = async (folder: string) => {
    setDeletingFolder(folder);
    try {
      const deleteUrl = taskName.includes('/')
        ? `/api/tasks/by-name/${taskName}/outputs-folder/${encodeURIComponent(folder)}`
        : `/api/tasks/${encodeURIComponent(taskName)}/outputs-folder/${encodeURIComponent(folder)}`;

      const res = await fetch(deleteUrl, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete folder');
      onRefresh();
    } catch (err) {
      console.error('Delete folder failed:', err);
    } finally {
      setDeletingFolder(null);
      setConfirmDelete(null);
    }
  };

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="flex items-center gap-2">
        <Icon icon={FileText} size="xs" className="text-fg-2" />
        <span className="text-body font-semibold text-fg">Output files</span>
        <span className="font-mono tabular-nums text-cap text-fg-muted">
          {files.length}
        </span>
        <div className="ml-auto">
          <RevealButton
            outputs={{ kind: 'task', name: taskName }}
            title="Open this folder in Windows Explorer"
            className="relative h-7 coarse:min-h-11 px-2 flex items-center gap-1 rounded-md text-mini text-fg-muted hover:text-fg hover:bg-surface-2 shrink-0 transition-colors active:opacity-70"
          />
        </div>
      </div>

      {/* Root files */}
      {sortedRootFiles.length > 0 && (
        <div className="border border-line rounded-lg divide-y divide-line">
          {sortedRootFiles.map(file => (
            <FileRow
              key={file.name}
              file={file}
              downloadUrl={taskFileUrl(taskName, 'outputs', file.name)}
              onPreview={() => onPreview(file.name)}
            />
          ))}
        </div>
      )}

      {/* Folder groups */}
      {sortedFolders.map(folder => (
        <div key={folder} className="border border-line rounded-lg overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-3 py-1 coarse:py-0 bg-surface-2 border-b border-line">
            <button
              type="button"
              onClick={() => onToggleFolder(folder)}
              aria-expanded={!collapsedFolders.has(folder)}
              title={folder}
              className="active:opacity-70 flex items-center gap-2 min-w-0 min-h-7 coarse:min-h-11 text-left text-sm font-medium text-fg-2 hover:text-fg transition-colors"
            >
              {collapsedFolders.has(folder) ? (
                <Folder className="w-4 h-4 shrink-0 text-fg-muted" />
              ) : (
                <FolderOpen className="w-4 h-4 shrink-0 text-fg-muted" />
              )}
              <span className="truncate">{folder}</span>
              <span className="text-xs text-fg-muted shrink-0">({filesByFolder[folder].length} files)</span>
            </button>
            <div className="flex items-center gap-2 shrink-0">
              {confirmDelete === folder ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-fg-muted">Delete folder?</span>
                  <Button size="sm" variant="danger" onClick={() => handleDeleteFolder(folder)} disabled={deletingFolder === folder}>
                    {deletingFolder === folder ? 'Deleting...' : 'Yes'}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(null)}>
                    No
                  </Button>
                </div>
              ) : (
                <IconButton icon={Trash2} label="Delete folder" size="sm" onClick={() => setConfirmDelete(folder)} />
              )}
            </div>
          </div>

          {!collapsedFolders.has(folder) && (
            <div className="divide-y divide-line">
              {filesByFolder[folder].map(file => (
                <FileRow
                  key={file.name}
                  file={file}
                  downloadUrl={taskFileUrl(taskName, 'outputs', file.name)}
                  onPreview={() => onPreview(file.name)}
                  showFolderPath={false}
                />
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ---- Main TaskOutputViewer ----

interface TaskOutputViewerProps {
  taskName: string;
  taskStatus: string;
  isMobile: boolean;
  outputs: OutputFile[] | OutputsData | undefined;
  resultData: ResultData | null | undefined;
  traceEvents: TraceEvent[];
  statsEvents: Event[] | undefined;
  logLines: string[];
  streamLines: string[];
  collapsedFolders: Set<string>;
  previewFile: string | null;
  onToggleFolder: (folder: string) => void;
  onPreviewFile: (filePath: string | null) => void;
  onRefreshOutputs: () => void;
}

export default function TaskOutputViewer({
  taskName,
  taskStatus,
  isMobile,
  outputs,
  resultData,
  traceEvents,
  statsEvents,
  logLines,
  streamLines,
  collapsedFolders,
  previewFile,
  onToggleFolder,
  onPreviewFile,
  onRefreshOutputs,
}: TaskOutputViewerProps) {
  const [activeTab, setActiveTab] = useState<OutputTab>(() => initialTab(taskStatus));
  // A run that STARTS while the page is open moves to Log, as a page opened on
  // a running task does (TASKS-38). Adjusted during render, not in an effect,
  // so the old tab never paints first.
  const [seenStatus, setSeenStatus] = useState(taskStatus);
  if (taskStatus !== seenStatus) {
    setSeenStatus(taskStatus);
    if (taskStatus === 'In Progress') setActiveTab('log');
  }

  // Tabs pattern (TASKS-33): each tab names its panel, only the selected tab is
  // a Tab stop, and the arrow keys move between tabs.
  const tabId = (key: OutputTab) => `task-output-tab-${key}`;
  const panelId = (key: OutputTab) => `task-output-panel-${key}`;
  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const i = OUTPUT_TABS.findIndex(([k]) => k === activeTab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % OUTPUT_TABS.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + OUTPUT_TABS.length) % OUTPUT_TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = OUTPUT_TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const key = OUTPUT_TABS[next][0];
    setActiveTab(key);
    document.getElementById(tabId(key))?.focus();
  };
  const panelProps = (key: OutputTab) => ({ role: 'tabpanel', id: panelId(key), 'aria-labelledby': tabId(key), tabIndex: 0 });

  return (
    <>
      {/* Tabs: Files | Results | Log | Trace | Session */}
      <div>
        {/* Calm tabs (prototype `.tabs`): text only, the current one underlined
            in the text colour. Five short words fit a 375px row, so no wrap. */}
        <div role="tablist" aria-label="Task output" className="flex gap-1 sm:gap-3 border-b border-line">
          {OUTPUT_TABS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={tabId(key)}
              aria-controls={panelId(key)}
              aria-selected={activeTab === key}
              tabIndex={activeTab === key ? 0 : -1}
              onClick={() => setActiveTab(key)}
              onKeyDown={onTabKeyDown}
              className={`active:scale-[0.97] px-2 -mb-px text-body flex items-center gap-1.5 transition-colors border-b-2 whitespace-nowrap shrink-0 min-h-9 coarse:min-h-11 min-w-11 justify-center ${activeTab === key ? 'border-fg text-fg font-medium' : 'border-transparent text-fg-muted hover:text-fg'}`}>
              {label}
              {key === 'log' && taskStatus === 'In Progress' && <span className="w-1.5 h-1.5 rounded-full bg-ok" aria-label="live" />}
            </button>
          ))}
        </div>

        {/* Files Tab */}
        {activeTab === 'files' && (
          <div {...panelProps('files')} className="py-4">
            <UnifiedOutputFiles
              taskName={taskName}
              outputs={outputs}
              collapsedFolders={collapsedFolders}
              onToggleFolder={onToggleFolder}
              onPreview={(fp) => onPreviewFile(fp)}
              onRefresh={onRefreshOutputs}
            />
          </div>
        )}

        {/* Log Tab */}
        {/* On a phone the log is part of the page and the PAGE scrolls; a
            viewport-tall inner scroller inside a scrolling page traps the
            thumb (TASKS-23). A mouse keeps the fixed-height pane. */}
        {activeTab === 'log' && (
          <div {...panelProps('log')} className={isMobile ? 'min-h-[200px]' : 'h-[calc(100dvh-420px)] min-h-[200px] overflow-y-auto'}>
            <ActivityCardStream
              taskName={taskName}
              fallbackLines={logLines}
              streamLines={streamLines}
              isRunning={taskStatus === 'In Progress'}
            />
          </div>
        )}

        {/* Trace Tab */}
        {activeTab === 'trace' && (
          <div {...panelProps('trace')} className="py-4 space-y-1">
            <SubagentPanel traceEvents={traceEvents} />
            {traceEvents.length === 0 && <div className="text-fg-muted text-sm">No trace data available. Trace is recorded when a task executes via the supervisor.</div>}
            {traceEvents.map((evt, i) => (
              <div key={i} className={`flex items-start gap-3 py-1.5 border-b border-line last:border-0 ${evt.type === 'subtask_activity' ? 'opacity-50' : ''}`}>
                <span className="text-mini font-mono text-fg-muted w-14 shrink-0 text-right">{(evt.elapsedMs / 1000).toFixed(1)}s</span>
                <span className={`text-cap font-mono font-semibold w-28 shrink-0 ${getTraceColor(evt)}`}>{evt.type}</span>
                <span className="text-cap text-fg-2 truncate">{getTraceDisplayText(evt)}</span>
              </div>
            ))}
          </div>
        )}

        {/* Results Tab */}
        {activeTab === 'results' && (
          <div {...panelProps('results')} className="py-4 space-y-4">
            {resultData === undefined && <div className="text-fg-muted">Loading results...</div>}
            {resultData === null && <div className="text-fg-muted">No results available yet</div>}
            {resultData && (
              <>
                {/* Status and Timing */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="rounded-lg border border-line p-3">
                    <div className="text-xs text-fg-muted mb-1">Status</div>
                    <div className={`text-sm font-bold ${resultData.status === 'Completed' ? 'text-ok' : 'text-err'}`}>
                      {resultData.status}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line p-3">
                    <div className="text-xs text-fg-muted mb-1">Duration</div>
                    <div className="text-sm font-mono text-fg-2">{(resultData.durationMs / 1000).toFixed(1)}s</div>
                  </div>
                  {resultData.cost && (
                    <div className="rounded-lg border border-line p-3">
                      <div className="text-xs text-fg-muted mb-1">Cost</div>
                      <div className="text-sm font-mono tabular-nums text-fg">${resultData.cost.usd.toFixed(4)}</div>
                    </div>
                  )}
                  {resultData.cost && (
                    <div className="rounded-lg border border-line p-3">
                      <div className="text-xs text-fg-muted mb-1">Tokens</div>
                      <div className="text-sm font-mono text-fg-2">{resultData.cost.tokens.toLocaleString()}</div>
                    </div>
                  )}
                </div>

                {/* Summary Findings */}
                {resultData.summary && resultData.summary.length > 0 && (
                  <div className="rounded-lg border border-line p-4 space-y-2">
                    <h3 className="text-body font-semibold text-fg-2">Summary Findings</h3>
                    <ul className="space-y-1.5">
                      {resultData.summary.map((finding, i) => (
                        <li key={i} className="flex gap-2 text-body text-fg-2">
                          <span className="text-fg-muted mt-0.5">-</span>
                          <span>{finding}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Deliverables */}
                {resultData.deliverables && resultData.deliverables.length > 0 && (
                  <div className="rounded-lg border border-line p-4 space-y-2">
                    <h3 className="text-body font-semibold text-fg-2">Deliverables</h3>
                    <ul className="space-y-1.5">
                      {resultData.deliverables.map((deliverable, i) => (
                        <li key={i} className="flex gap-2 text-body text-fg-2">
                          <CheckCircle className="w-4 h-4 text-ok shrink-0 mt-0.5" />
                          <span>{deliverable}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Evaluation Result */}
                {resultData.evaluation && (
                  <div className={`rounded-lg border border-line p-4 space-y-2 border ${resultData.evaluation.passed ? 'border-ok/30' : 'border-err/30'}`}>
                    <div className="flex items-center gap-2">
                      {resultData.evaluation.passed ? (
                        <CheckCircle className="w-4 h-4 text-ok" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-err" />
                      )}
                      <h3 className="text-body font-semibold text-fg-2">Evaluation</h3>
                      <span className={`text-cap font-medium ${resultData.evaluation.passed ? 'text-ok' : 'text-err'}`}>
                        {resultData.evaluation.passed ? 'Passed' : 'Failed'}
                      </span>
                    </div>
                    <p className="text-body text-fg-2">{resultData.evaluation.reviewerFeedback}</p>
                    <div className="text-mini text-fg-muted">
                      Evaluated: {new Date(resultData.evaluation.evaluatedAt).toLocaleString()}
                    </div>
                  </div>
                )}

                {/* Multi-Agent Results */}
                {resultData.multiAgent && (
                  <div className="rounded-lg border border-line p-4 space-y-3">
                    <div>
                      <h3 className="text-body font-semibold text-fg-2 mb-1">Multi-Agent Collaboration</h3>
                      <div className="text-xs text-fg-muted">
                        <span className="inline-block px-2 py-1 rounded-md bg-surface-2 border border-line">
                          {resultData.multiAgent.pattern}
                        </span>
                        <span className="ml-2 text-fg-2">{resultData.multiAgent.durationMs && `${(resultData.multiAgent.durationMs / 1000).toFixed(1)}s`}</span>
                      </div>
                    </div>
                    {resultData.multiAgent.agents && resultData.multiAgent.agents.length > 0 && (
                      <div className="space-y-1.5">
                        {resultData.multiAgent.agents.map((agent, i) => (
                          <div key={i} className="flex items-start gap-2 p-2 rounded-md bg-surface-2 border border-line">
                            <div className="flex-1 min-w-0">
                              <div className="text-xs font-medium text-fg-2">{agent.role}</div>
                              <div className="text-mini text-fg-muted mt-0.5">{agent.goal}</div>
                            </div>
                            <div className="text-mini font-mono px-1.5 py-0.5 rounded bg-surface-2 border border-line text-fg-muted">
                              {agent.status}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    {resultData.multiAgent.contextSummary && (
                      <p className="text-xs text-fg-muted italic">{resultData.multiAgent.contextSummary}</p>
                    )}
                  </div>
                )}

                {/* Error Info */}
                {resultData.error && (
                  <div className="rounded-lg border border-line p-4 space-y-2 border border-err/30">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 text-err" />
                      <h3 className="text-body font-semibold text-err">Error</h3>
                    </div>
                    <div className="space-y-1">
                      <div className="text-xs text-fg-2"><span className="text-fg-muted">Type:</span> {resultData.error.type}</div>
                      <div className="text-xs text-fg-2">{resultData.error.message}</div>
                      {resultData.error.stack && (
                        <div className="text-mini font-mono text-fg-muted mt-2 p-2 rounded bg-bg overflow-x-auto">
                          {resultData.error.stack}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Session Tab */}
        {activeTab === 'session' && (
          <div {...panelProps('session')} className="py-4">
            {(!statsEvents || statsEvents.length === 0) && <div className="text-fg-muted text-sm">No session data</div>}
            <div className="space-y-2">
              {statsEvents?.map((evt, i) => (
                <div key={i} className="rounded-lg border border-line p-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-body font-medium">{sessionTime(evt)}</span>
                    {evt.cost != null && <span className="text-body font-mono tabular-nums text-fg">${evt.cost.toFixed(4)}</span>}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    {evt.tokens && <>
                      <div><span className="text-fg-muted">Input:</span> <span className="font-mono">{evt.tokens.input.toLocaleString()}</span></div>
                      <div><span className="text-fg-muted">Output:</span> <span className="font-mono">{evt.tokens.output.toLocaleString()}</span></div>
                    </>}
                    {evt.messageCount != null && <div><span className="text-fg-muted">Messages:</span> <span className="font-mono">{evt.messageCount}</span></div>}
                    {evt.toolCallCount != null && <div><span className="text-fg-muted">Tool calls:</span> <span className="font-mono">{evt.toolCallCount}</span></div>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* File Preview Modal */}
      {previewFile && taskName && (
        <FilePreviewModal
          isOpen={!!previewFile}
          onClose={() => onPreviewFile(null)}
          filePath={previewFile}
          onDelete={onRefreshOutputs}
          getContentUrl={(fp) => taskFileUrl(taskName, 'output-content', fp)}
          getRawUrl={(fp) => `${taskFileUrl(taskName, 'output-content', fp)}?raw=1`}
          getDownloadUrl={(fp) => taskFileUrl(taskName, 'outputs', fp)}
          getSaveUrl={(fp) => taskFileUrl(taskName, 'output-content', fp)}
          getDeleteUrl={(fp) => taskFileUrl(taskName, 'outputs', fp)}
        />
      )}
    </>
  );
}
