import { useState, useEffect, useRef, useMemo } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useIsMobile } from '../hooks/useIsMobile';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTask, useOutputFiles, useRunTask, useAbortTask, useUpdateTask, useDeleteTask, useDeleteTaskPermanently, useBrokenSchedules } from '../hooks/useTasks';
import { useExternalDraft } from '../hooks/useExternalDraft';
import { usePageTitle } from '../hooks/usePageTitle';
import RemoteChangedNotice from '../components/RemoteChangedNotice';
import { archiveMessage } from '../components/tasks/task-actions';
import { useEvents } from '../hooks/useEvents';
import { useLogStream } from '../hooks/useLogStream';
import { useTaskStream } from '../hooks/useTaskStream';
import { fetchTaskLog, fetchAgents, fetchSkills, fetchTemplates, fetchTaskTrace, steerTask } from '../lib/api';
import { insertReferenceIntoContent } from '../lib/taskContentUtils';
import type { ResultData, TaskTemplate, TraceEvent, OutputFile } from '../lib/types';
import { useTaskNavigation } from '../hooks/useTaskNavigation';
import TaskDetailHeader from '../components/task-detail/TaskDetailHeader';
import { ChatWithThis } from '../components/ChatWithThis';
import { buildTaskContext } from '../lib/chat-context';
import TaskContentEditor from '../components/task-detail/TaskContentEditor';
import TaskOutputViewer from '../components/task-detail/TaskOutputViewer';
import FactoryPipelineIndicator from '../components/task-detail/FactoryPipelineIndicator';
import TaskDetailsPanel from '../components/task-detail/TaskDetailsPanel';
import RevealButton from '../components/RevealButton';
import { useConfirm } from '../contexts/confirm-context-value';
import { useFavorites, useToggleFavorite } from '../hooks/useFavorites';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { Input } from '../components/ui/Field';
import { Star } from 'lucide-react';

function MissionProgress({ outputs, taskName }: { outputs?: OutputFile[]; taskName: string }) {
  const hasManifest = outputs?.some(f => f.name === 'mission-manifest.json');
  const { data: manifest } = useQuery({
    queryKey: ['mission-manifest', taskName],
    queryFn: async () => {
      // Fetch mission-manifest.json from task output directory
      const baseName = (taskName.includes('/') ? taskName.split('/').pop() : taskName)?.replace('.md', '') || '';
      const manifestPath = `TASKS/${taskName.includes('/') ? taskName.split('/').slice(0, -1).join('/') + '/' : ''}${baseName}_output/mission-manifest.json`;
      const resp = await fetch(`/api/files/content?path=${encodeURIComponent(manifestPath)}`);
      const data = await resp.json();
      return JSON.parse(data.content || '{}');
    },
    enabled: !!hasManifest,
  });

  if (!manifest?.steps?.length) return null;

  return (
    <div className="rounded-xl border border-line bg-surface p-3 space-y-2">
      <div className="text-body font-semibold text-fg">Mission progress</div>
      <div className="flex flex-wrap gap-2">
        {manifest.steps.map((step: { name: string }, i: number) => (
          <a
            key={step.name}
            href={`/tasks/by-name/${step.name}`}
            className="flex items-center gap-1.5 px-2 py-1 min-h-6 coarse:min-h-11 rounded-md text-cap border border-line hover:bg-surface-2 transition-colors"
          >
            <span className="font-mono tabular-nums text-fg-muted">{i + 1}</span>
            <span className="text-fg-2">{step.name.replace(/\.md$/, '').replace(/^mission-.*-step-/, 'Step ')}</span>
          </a>
        ))}
      </div>
    </div>
  );
}

function SteeringPanel({ taskName }: { taskName: string }) {
  const [guidance, setGuidance] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  const handleSteer = async () => {
    if (!guidance.trim()) return;
    setSending(true);
    try {
      await steerTask(taskName, guidance.trim());
      setGuidance('');
      setSent(true);
      setTimeout(() => setSent(false), 3000);
    } catch {
      // non-critical
    } finally {
      setSending(false);
    }
  };

  // One quiet line (prototype): the guidance field and Send. Enter sends.
  return (
    <form
      aria-label="Steer the running task"
      className="flex items-center gap-2"
      onSubmit={e => { e.preventDefault(); void handleSteer(); }}
    >
      <div className="flex-1 min-w-0">
        <Input
          aria-label="Steering guidance"
          value={guidance}
          onChange={e => setGuidance(e.target.value)}
          placeholder="Steer this run, e.g. only free events"
        />
      </div>
      {sent && <span role="status" className="text-cap text-ok whitespace-nowrap">Guidance sent</span>}
      <Button type="submit" size="sm" disabled={!guidance.trim()} loading={sending}>
        {sending ? 'Sending...' : 'Send'}
      </Button>
    </form>
  );
}

export default function TaskDetailPage() {
  const params = useParams<{ name: string; '*': string }>();
  const location = useLocation();
  // For /tasks/by-name/PROJECT/task.md -> extract full name from wildcard
  // For /tasks/:name -> use the :name param
  const name = location.pathname.startsWith('/tasks/by-name/')
    ? location.pathname.replace('/tasks/by-name/', '')
    : params.name;
  const navigate = useNavigate();
  const { data: task, isLoading } = useTask(name || '');
  const isRunning = task?.status === 'In Progress';
  const nav = useTaskNavigation(name, task?.project);
  const { data: outputs } = useOutputFiles(name || '', isRunning);
  const { data: statsEvents } = useEvents(name ? { type: 'stats', task: name } : undefined);
  const queryClient = useQueryClient();
  const runMutation = useRunTask();
  const abortMutation = useAbortTask();
  const updateMutation = useUpdateTask();
  const deleteMutation = useDeleteTask();
  const deletePermanentlyMutation = useDeleteTaskPermanently();
  const { data: agents } = useQuery({ queryKey: ['agents'], queryFn: fetchAgents });
  const { data: skills } = useQuery({ queryKey: ['skills'], queryFn: fetchSkills });
  const { data: templates } = useQuery({ queryKey: ['templates'], queryFn: fetchTemplates });
  const isMobile = useIsMobile();
  const confirm = useConfirm();
  const { data: favorites } = useFavorites();
  const toggleFavorite = useToggleFavorite();
  // The editor's draft over the SERVER's copy of the file (TASKS-01). A run
  // rewrites `Status:` and `Last Run:` under an open page; with nothing to lose
  // the new copy is adopted, and with unsaved edits the collision is shown
  // instead of either side being dropped. It used to load the file once and
  // never again, so its always-enabled Save wrote the stale text back.
  const draft = useExternalDraft(task?.content ?? '', name ?? '');
  const canSave = draft.dirty && !draft.remoteChanged;
  const brokenSchedules = useBrokenSchedules();
  const [showPalette, setShowPalette] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [resultData, setResultData] = useState<ResultData | null | undefined>(undefined);
  const [previewFile, setPreviewFile] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const logStreamUrl = name
    ? (name.includes('/') ? `/api/logs/stream/task/by-name/${name}` : `/api/logs/stream/task/${encodeURIComponent(name)}`)
    : null;
  const { lines: streamLines } = useLogStream(logStreamUrl);

  // Reset per-task state when navigating between tasks
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setCollapsedFolders(new Set());
  }, [name]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Load initial log lines
  useEffect(() => {
    if (!name) return;
    fetchTaskLog(name, 500).then(data => setLogLines(data.lines)).catch(() => {});
  }, [name]);

  // Load result data
  useEffect(() => {
    if (!name) return;
    const resultUrl = name.includes('/')
      ? `/api/tasks/by-name/${name}/result`
      : `/api/tasks/${encodeURIComponent(name)}/result`;
    fetch(resultUrl)
      .then(r => r.json())
      .then(data => setResultData(data))
      .catch(() => setResultData(null));
  }, [name]);

  // Load trace events -- REST baseline + live WebSocket stream
  const [initialTraceEvents, setInitialTraceEvents] = useState<TraceEvent[]>([]);
  useEffect(() => {
    if (!name) return;
    fetchTaskTrace(name).then(data => setInitialTraceEvents(data.events || [])).catch(() => setInitialTraceEvents([]));
  }, [name]);

  // Live trace events via WebSocket (only when running)
  const { events: liveTraceEvents } = useTaskStream(isRunning ? name : null);

  // Cache last non-empty live events so they survive WebSocket disconnect.
  // State adjusted during render (React's documented pattern), not a ref:
  // reading a ref during render is a react-hooks/refs error.
  const [lastLive, setLastLive] = useState<TraceEvent[]>([]);
  if (liveTraceEvents.length > 0 && liveTraceEvents !== lastLive) {
    setLastLive(liveTraceEvents);
  }

  // Derive final trace events: prefer live > cached live > REST baseline
  const traceEvents = useMemo(() => {
    if (liveTraceEvents.length > 0) return liveTraceEvents;
    if (lastLive.length > 0) return lastLive;
    return initialTraceEvents;
  }, [initialTraceEvents, liveTraceEvents, lastLive]);

  // Detect status transitions: refetch data when task finishes
  const prevStatusRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prevStatus = prevStatusRef.current;
    prevStatusRef.current = task?.status;
    if (prevStatus === 'In Progress' && task?.status && task.status !== 'In Progress') {
      // Task just finished -- refetch trace, result, and output files
      if (name) {
        fetchTaskTrace(name).then(data => setInitialTraceEvents(data.events || [])).catch(() => {});
        const resultUrl = name.includes('/')
          ? `/api/tasks/by-name/${name}/result`
          : `/api/tasks/${encodeURIComponent(name)}/result`;
        fetch(resultUrl).then(r => r.json()).then(data => setResultData(data)).catch(() => {});
      }
      queryClient.invalidateQueries({ queryKey: ['outputFiles', name] });
    }
  }, [task?.status, name, queryClient]);

  // Keyboard handler for Cmd+I (QuickInsertPalette) and Alt+Arrow task navigation
  const navRef = useRef(nav);
  useEffect(() => { navRef.current = nav; }, [nav]);
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'i') {
        e.preventDefault();
        setShowPalette(true);
      }
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        if (navRef.current.prevLink) navigate(navRef.current.prevLink);
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        if (navRef.current.nextLink) navigate(navRef.current.nextLink);
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [navigate]);

  // EVERY save path (the Save button, Ctrl+S) comes through here, so the gate
  // is here: a clean editor writes nothing, and neither does one in conflict
  // until the user picks a side.
  const handleSave = async () => {
    if (!name || !canSave) return;
    const saved = draft.value;
    try {
      await updateMutation.mutateAsync({ name, data: { content: saved } });
    } catch {
      // useUpdateTask's onError has already shown the server's message; the
      // draft stays dirty so nothing is lost.
      return;
    }
    draft.markSaved(saved);
  };

  const insertReference = (type: 'agent' | 'skill', name: string) => {
    draft.setValue(insertReferenceIntoContent(draft.value, type, name));
  };

  const handleTemplateInsert = async (template: TaskTemplate) => {
    if (draft.value.trim().length > 0) {
      const confirmed = await confirm({
        title: 'Replace the current content?',
        message: 'Inserting this template discards everything currently in the editor.',
        confirmLabel: 'Replace',
      });
      if (!confirmed) return;
    }
    draft.setValue(template.content);
    setShowPalette(false);
  };

  const taskLabel = task
    ? task.title || ((task.name.includes('/') ? task.name.split('/').pop() : task.name) ?? task.name).replace('.md', '')
    : null;
  // The shell header names the task, not just "Tasks" (TASKS-37).
  usePageTitle(taskLabel);

  if (isLoading) return <div className="space-y-4">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="skeleton h-8 w-full" />)}</div>;
  if (!task) return <div className="text-fg-2">Task not found</div>;

  const favorite = (favorites ?? []).find(f => f.type === 'task' && f.ref === task.name);
  const label = taskLabel ?? task.name;

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-10 max-lg:space-y-6">
      <div className="space-y-4 min-w-0">
      {/* Header */}
      <TaskDetailHeader
        task={task}
        agents={agents || []}
        prevLink={nav.prevLink}
        nextLink={nav.nextLink}
        navPosition={nav.total > 0 ? { current: nav.position, total: nav.total } : null}
        onRun={() => runMutation.mutate(task.name)}
        onAbort={() => abortMutation.mutate(task.name)}
        onArchive={() => { void (async () => {
          if (await confirm({
            title: `Archive ${task.name}?`,
            message: archiveMessage(1),
            confirmLabel: 'Archive',
          })) { deleteMutation.mutate(task.name); navigate('/tasks'); }
        })(); }}
        onDeletePermanently={() => { void (async () => {
          if (await confirm({
            title: `Permanently delete "${(task.name.includes('/') ? task.name.split('/').pop() : task.name)?.replace('.md', '')}"?`,
            message: 'This removes the task file from TASKS/ and cannot be undone.',
            confirmLabel: 'Delete',
          })) { deletePermanentlyMutation.mutate(task.name); navigate('/tasks'); }
        })(); }}
        onAgentUpdate={() => updateMutation.mutateAsync({ name: task.name, data: {} })}
        isRunPending={runMutation.isPending}
        isAbortPending={abortMutation.isPending}
        isArchivePending={deleteMutation.isPending}
        isDeletePermanentlyPending={deletePermanentlyMutation.isPending}
        failureReason={task.status === 'Failed' ? resultData?.error?.message : undefined}
        brokenSchedule={brokenSchedules.get(task.name)}
        extraActions={<>
          <ChatWithThis context={buildTaskContext(task)} />
          <IconButton
            icon={Star}
            label={favorite ? 'Remove from favorites' : 'Add to favorites'}
            pressed={!!favorite}
            onClick={() => toggleFavorite({ type: 'task', ref: task.name, label }, favorite)}
          />
        </>}
      />

      {/* Factory Pipeline Indicator (visible when factory events exist in trace) */}
      <FactoryPipelineIndicator traceEvents={traceEvents} />

      {/* Mission Progress (visible when mission-manifest exists) */}
      <MissionProgress outputs={outputs} taskName={name || ''} />

      {/* Steering UI (visible only when task is In Progress) */}
      {isRunning && (
        <SteeringPanel taskName={name || ''} />
      )}

      {/* Output Viewer */}
      <TaskOutputViewer
        key={name}
        taskName={name || ''}
        taskStatus={task.status}
        isMobile={isMobile}
        outputs={outputs}
        resultData={resultData}
        traceEvents={traceEvents}
        statsEvents={statsEvents}
        logLines={logLines}
        streamLines={streamLines}
        collapsedFolders={collapsedFolders}
        previewFile={previewFile}
        onToggleFolder={(folder) => {
          const newSet = new Set(collapsedFolders);
          if (newSet.has(folder)) newSet.delete(folder);
          else newSet.add(folder);
          setCollapsedFolders(newSet);
        }}
        onPreviewFile={setPreviewFile}
        onRefreshOutputs={() => queryClient.invalidateQueries({ queryKey: ['outputFiles', name] })}
      />

      {/* Instructions: the task file itself (B-026, B-027). Below the run's
          output, which is what the page is read for (calm redesign). */}
      <TaskContentEditor
        content={draft.value}
        dirty={draft.dirty}
        canSave={canSave}
        conflict={<RemoteChangedNotice draft={draft} what="This task file" />}
        showPalette={showPalette}
        agents={agents || []}
        skills={skills || []}
        templates={templates || []}
        onChange={draft.setValue}
        onSave={handleSave}
        onShowPalette={() => setShowPalette(true)}
        onClosePalette={() => setShowPalette(false)}
        onInsert={(type, insertName) => {
          insertReference(type, insertName);
          setShowPalette(false);
        }}
        onTemplateInsert={handleTemplateInsert}
      />
      </div>

      {/* Details: beside the work on desktop, after it on a phone. */}
      <aside className="min-w-0 lg:border-l lg:border-line lg:pl-6 max-lg:pt-4 max-lg:border-t max-lg:border-line">
        <TaskDetailsPanel task={task} agents={agents || []} brokenSchedule={brokenSchedules.get(task.name)} onAgentUpdate={() => updateMutation.mutateAsync({ name: task.name, data: {} })}>
          <RevealButton
            outputs={{ kind: 'task', name: task.name }}
            title="Open this task's output folder in Windows Explorer"
            className="relative h-7 coarse:min-h-11 px-1 -mx-1 flex items-center gap-1.5 rounded-md text-body text-fg-2 hover:text-fg hover:bg-surface-2 transition-colors active:opacity-70"
          />
        </TaskDetailsPanel>
      </aside>
    </div>
  );
}
