import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSSEBackedQuery } from './useSSESnapshot';
import { useDomainMutation } from './useDomainMutation';
import { STREAM_TOPICS, automationGraphTopic } from '../lib/stream-topics';
import {
  fetchAgentHarnesses,
  fetchAutomationBodies,
  fetchAutomationFiles,
  fetchAutomationGraph,
  fetchAutomationRun,
  fetchAutomationRuns,
  fetchAutomations,
  fetchNodeCatalog,
  fetchPreviewJob,
  fetchWorkflowGraph,
  putAutomationBodies,
  putAutomationGraph,
  putAutomationLayout,
  startAutomationPreview,
  stopAutomationPreview,
  type AutomationGraphWrite,
  type AutomationPreviewRequest,
} from '../lib/api/automations';
import {
  approvePlan,
  createAutomation,
  fetchArming,
  fetchAutomationFileText,
  fetchPlan,
  fetchRunFiles,
  fetchRunFileText,
  putArming,
  saveAutomationFile,
  createAutomationFile,
  draftAutomation,
} from '../lib/api/automations.around';
import type { AutomationDraft } from '../lib/api/automations.around';
import { ApiError } from '../lib/api/base';
import type { AutomationBodies, AutomationSummary, FlowDocument } from '../lib/types';

const AUTOMATIONS_KEY = ['automations'] as const;
const AUTOMATION_GRAPH_KEY = ['automation-graph'] as const;
const WORKFLOW_GRAPH_KEY = ['workflow-graph'] as const;
const HARNESSES_KEY = ['agent-harnesses'] as const;
const AUTOMATION_RUNS_KEY = ['automation-runs'] as const;
const AUTOMATION_BODIES_KEY = ['automation-bodies'] as const;
const NODE_CATALOG_KEY = ['node-catalog'] as const;
const AUTOMATION_FILES_KEY = ['automation-files'] as const;
const PREVIEW_JOB_KEY = ['automation-preview-job'] as const;
const AUTOMATION_ARMING_KEY = ['automation-arming'] as const;
const AUTOMATION_PLAN_KEY = ['automation-plan'] as const;
const RUN_FILES_KEY = ['automation-run-files'] as const;
const AUTOMATION_FILE_TEXT_KEY = ['automation-file-text'] as const;

export function useAutomations() {
  return useSSEBackedQuery<AutomationSummary[]>({
    queryKey: [...AUTOMATIONS_KEY],
    queryFn: fetchAutomations,
    topic: STREAM_TOPICS.automations,
  });
}

/**
 * One automation's graph, PUSHED.
 *
 * The topic watches the automation's own file, so editing `graph.json` in VS
 * Code moves the canvas without a reload. That is not a nicety: the whole
 * argument for making the wiring data is that two editors can work on it, and a
 * canvas that only saw its own writes would quietly make the file the second
 * copy of the truth.
 */
export function useAutomationGraph(name: string | null) {
  return useSSEBackedQuery<FlowDocument>({
    queryKey: [...AUTOMATION_GRAPH_KEY, name ?? ''],
    queryFn: () => fetchAutomationGraph(name as string),
    topic: name ? automationGraphTopic(name) : null,
    enabled: !!name,
  });
}

/**
 * A WORKFLOW as the same document shape.
 *
 * Plain polling-free `useQuery`, not an SSE topic: a workflow's graph is derived
 * from `workflow.json`, which the existing `/workflows` surface already owns and
 * already refreshes. Adding a second push channel for the same file would be a
 * second definition of when it changed.
 */
export function useWorkflowGraph(id: string | null) {
  return useQuery({
    queryKey: [...WORKFLOW_GRAPH_KEY, id ?? ''],
    queryFn: () => fetchWorkflowGraph(id as string),
    enabled: !!id,
  });
}

/**
 * Re-throw a refused save wearing the SERVER'S OWN sentence.
 *
 * `useDomainMutation` builds its toast from `error.message`, and `ApiError`'s
 * message is the wire envelope -- so without this the user reads
 * `409: {"error":"graph.json changed on disk..."}`. The status and the parsed
 * body are left intact, because the caller still has to branch on 409.
 */
function withServerMessage(err: unknown): never {
  if (err instanceof ApiError && typeof err.body?.['error'] === 'string') {
    err.message = err.body['error'];
  }
  throw err;
}

/**
 * Write one automation's `graph.json`.
 *
 * Invalidates the LIST as well as the graph: a save may change the document's
 * label or its `uses`, both of which the list rail renders.
 */
export function useSaveAutomationGraph() {
  const qc = useQueryClient();
  return useDomainMutation<{ name: string } & AutomationGraphWrite, FlowDocument & { warnings?: string[] }>(
    ({ name, ...body }) => putAutomationGraph(name, body).catch(withServerMessage),
    {
      // THE SAVED DOCUMENT GOES INTO THE CACHE NOW, not after the refetch. The
      // caller clears its draft the moment this succeeds and the canvas then
      // renders `doc.graph`; until the refetch lands that is the OLD graph, so
      // every node the save added vanished from the canvas and was re-placed
      // from scratch when the new graph arrived. The invalidation below still
      // refetches (it brings `positions`, which a PUT response does not carry).
      onSuccess: (saved, { name }) => {
        qc.setQueryData<FlowDocument>([...AUTOMATION_GRAPH_KEY, name], (cur) => ({ ...saved, positions: cur?.positions ?? saved.positions }));
      },
      // The plan and every task's approval are judged against the graph, so a save moves both.
      invalidate: [AUTOMATION_GRAPH_KEY, AUTOMATIONS_KEY, AUTOMATION_PLAN_KEY, AUTOMATION_ARMING_KEY],
      successMsg: 'Saved',
      errorMsg: 'Could not save the graph',
      // The page keeps the failure in a banner (it persists, and lists the problems); a toast would say it twice.
      errorToast: false,
    },
  );
}

/**
 * Save `bodies.ts` from the node view. The refusal keeps the server's sentence
 * (via `withServerMessage`) AND its body, because the caller lists
 * `body.problems` line by line and offers `body.current` on a conflict.
 */
export function useSaveAutomationBodies() {
  return useDomainMutation<{ name: string; content: string; expectedMtimeMs: number }, AutomationBodies>(
    ({ name, ...body }) => putAutomationBodies(name, body).catch(withServerMessage),
    {
      invalidate: [AUTOMATION_BODIES_KEY, AUTOMATION_GRAPH_KEY, AUTOMATION_PLAN_KEY, AUTOMATION_ARMING_KEY],
      successMsg: 'Saved -- it typechecked and loaded',
      errorMsg: 'Could not save bodies.ts',
    },
  );
}

export function useAutomationBodies(name: string | null) {
  return useQuery({
    queryKey: [...AUTOMATION_BODIES_KEY, name ?? ''],
    queryFn: () => fetchAutomationBodies(name as string),
    enabled: !!name,
    // A 404 here is the ANSWER, not a failure: a module automation has no
    // separate bodies file and retrying cannot change that.
    retry: false,
  });
}

/**
 * Recorded runs of one automation, live and preview.
 *
 * A PLAIN QUERY, NOT A PUSH TOPIC. Live runs land under each task's
 * `_output/runs/` and previews under `AUTOMATIONS/.previews/`, and neither is
 * watched by the `automation-graph` topic (which watches the automation's own
 * directory). A topic covering TASKS/ would watch the busiest tree in the data
 * root for one panel, so this refetches on focus and on the view's own refresh
 * control instead.
 */
export function useAutomationRuns(name: string | null) {
  return useQuery({
    queryKey: [...AUTOMATION_RUNS_KEY, name ?? ''],
    queryFn: () => fetchAutomationRuns(name as string),
    enabled: !!name,
  });
}

/** One run's record and outputs. A finished run never changes, so it is not refetched. */
export function useAutomationRun(name: string | null, runId: string | null) {
  return useQuery({
    queryKey: [...AUTOMATION_RUNS_KEY, name ?? '', runId ?? ''],
    queryFn: () => fetchAutomationRun(name as string, runId as string),
    enabled: !!name && !!runId,
  });
}

/**
 * The harnesses and what each access tier means on each.
 *
 * `staleTime: Infinity` -- it is derived from two frozen tables in
 * `core/agent-access.js` and cannot change while the server is up.
 */
export function useAgentHarnesses() {
  return useQuery({
    queryKey: [...HARNESSES_KEY],
    queryFn: fetchAgentHarnesses,
    staleTime: Infinity,
  });
}

/**
 * Start a preview run ("Run up to here" / "Preview"). Reads are real and every
 * write is captured; `llm: true` costs money. This mutation only reports
 * whether the START was accepted (202) or refused (409/422/400) -- progress
 * is `usePreviewJob`, polled separately, because starting and finishing are
 * two different requests to two different routes.
 */
export function useStartPreview() {
  return useDomainMutation<{ name: string } & AutomationPreviewRequest, { runId: string }>(
    ({ name, ...body }) => startAutomationPreview(name, body).catch(withServerMessage),
    {
      invalidate: [],
      successMsg: 'Preview started',
      errorMsg: 'Could not start the preview',
    },
  );
}

/**
 * Stop the running preview. The run topic and the job poll both settle on their
 * own once the child is gone, so nothing is invalidated here; a 404 (it finished
 * a moment earlier) reaches the toast as the server's own sentence.
 */
export function useStopPreview() {
  return useDomainMutation<{ name: string }, { state: 'stopped' }>(
    ({ name }) => stopAutomationPreview(name).catch(withServerMessage),
    {
      invalidate: [PREVIEW_JOB_KEY],
      successMsg: 'Preview stopped',
      errorMsg: 'Could not stop the preview',
    },
  );
}

/**
 * The current or most recent preview job for one automation, POLLED every 2s
 * while it is `running` and not otherwise. `null` means none has been started
 * since the server started -- the server answers that with 200 `null`, so
 * "no job" is a normal state and not an error.
 */
export function usePreviewJob(name: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...PREVIEW_JOB_KEY, name ?? ''],
    queryFn: () => fetchPreviewJob(name as string),
    enabled: !!name && enabled,
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 2000 : false),
  });
}

/**
 * Save the canvas's node positions to `layout.json`.
 *
 * DELIBERATELY NOT `useDomainMutation`: a drag-and-drop happens constantly
 * once the canvas is editable, and a toast on every drop would be spam for a
 * save nobody asked to see confirmed. Silent on success; a failure is left on
 * the mutation's own `error` rather than surfaced, because losing a saved
 * position is not worth interrupting the canvas over.
 */
export function useSaveLayout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, positions, direction }: { name: string; positions: Record<string, { x: number; y: number }>; direction?: 'DOWN' | 'RIGHT' }) =>
      putAutomationLayout(name, positions, direction),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: AUTOMATION_GRAPH_KEY });
    },
  });
}

/**
 * The node catalog the palette and the settings form are generated from.
 * `staleTime: Infinity` -- it is exported from the engine's registry and cannot
 * change while the server is up.
 */
export function useNodeCatalog() {
  return useQuery({
    queryKey: [...NODE_CATALOG_KEY],
    queryFn: fetchNodeCatalog,
    staleTime: Infinity,
  });
}

/** The text files in one folder of an automation, for a `file` setting's picker and the reference list. */
export function useAutomationFiles(name: string | null, dir: string) {
  return useQuery({
    queryKey: [...AUTOMATION_FILES_KEY, name ?? '', dir],
    queryFn: () => fetchAutomationFiles(name as string, dir),
    enabled: !!name,
  });
}

/**
 * Create an automation and land on it. The list is invalidated so the new row
 * appears; the caller navigates from `onSuccess`, because only it knows the
 * name it asked for.
 */
export function useCreateAutomation() {
  return useDomainMutation<{ name: string; label: string; from?: string }, { name: string }>(
    (body) => createAutomation(body).catch(withServerMessage),
    {
      invalidate: [AUTOMATIONS_KEY],
      successMsg: (r) => `Created ${r.name}`,
      errorMsg: 'Could not create the automation',
    },
  );
}

/**
 * Draft an automation's graph from a description: a billed model call whose
 * answer is only a CANDIDATE. Nothing is invalidated because nothing is written;
 * the caller loads `graph` into the canvas's unsaved draft. The server's refusal
 * keeps its status (409 already running, 422 empty) on the `ApiError`.
 */
export function useDraftAutomation() {
  return useDomainMutation<{ name: string; description: string; model?: string }, AutomationDraft>(
    ({ name, ...request }) => draftAutomation(name, request).catch(withServerMessage),
    {
      invalidate: [],
      successMsg: (r) => `Drafted (cost $${r.costUsd.toFixed(4)})`,
      successType: 'info',
      errorMsg: 'Could not draft the automation',
    },
  );
}

/**
 * The tasks that arm one automation. Always refetched on mount: the arming
 * files are edited by hand and by the scheduler (Status, Last Run), and a
 * cached "Paused" that is really "Pending" would show the wrong switch.
 */
export function useArming(name: string | null) {
  return useQuery({
    queryKey: [...AUTOMATION_ARMING_KEY, name ?? ''],
    queryFn: () => fetchArming(name as string),
    enabled: !!name,
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/** Save one arming task. Editing NEVER approves -- the server refuses to write `Approved Plan` here. */
export function useSaveArming() {
  return useDomainMutation<
    { name: string; task?: string; slug?: string; fields: Record<string, string | null> }, unknown
  >(
    ({ name, ...body }) => putArming(name, body).catch(withServerMessage),
    {
      invalidate: [AUTOMATION_ARMING_KEY],
      successMsg: 'Saved -- this does not approve the plan',
      errorMsg: 'Could not save the trigger',
    },
  );
}

/** The plan text and hash. Refetched on mount for the same reason as arming: it moves with every graph save. */
export function useAutomationPlan(name: string | null) {
  return useQuery({
    queryKey: [...AUTOMATION_PLAN_KEY, name ?? ''],
    queryFn: () => fetchPlan(name as string),
    enabled: !!name,
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

export function useApprovePlan() {
  return useDomainMutation<{ name: string; task: string }, unknown>(
    ({ name, task }) => approvePlan(name, task).catch(withServerMessage),
    {
      invalidate: [AUTOMATION_ARMING_KEY],
      successMsg: 'Plan approved',
      errorMsg: 'Could not approve the plan',
    },
  );
}

/** A run's files. A finished run's folder can still gain files (a late agent), so it refetches on mount. */
export function useRunFiles(name: string | null, runId: string | null) {
  return useQuery({
    queryKey: [...RUN_FILES_KEY, name ?? '', runId ?? ''],
    queryFn: () => fetchRunFiles(name as string, runId as string),
    enabled: !!name && !!runId,
  });
}

/** One run file's text, fetched only when it is opened. */
export function useRunFileText(name: string | null, runId: string | null, path: string | null) {
  return useQuery({
    queryKey: ['automation-run-file-text', name ?? '', runId ?? '', path ?? ''],
    queryFn: () => fetchRunFileText(name as string, runId as string, path as string),
    enabled: !!name && !!runId && !!path,
    retry: false,
  });
}

/**
 * One editable file and its base mtime. NO `staleTime`, NO refetch on focus: a
 * refetch would replace the text under an open edit, and the base mtime is
 * exactly what the save is judged against. Reloading is an explicit act.
 */
export function useAutomationFileText(name: string | null, path: string | null) {
  return useQuery({
    queryKey: [...AUTOMATION_FILE_TEXT_KEY, name ?? '', path ?? ''],
    queryFn: () => fetchAutomationFileText(name as string, path as string),
    enabled: !!name && !!path,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
}

/**
 * Create an empty text file. Silent on success like the save (the panel opens
 * the new file, which is the confirmation); the refusal -- including a 409 for a
 * name that appeared meanwhile -- stays on the mutation's own `error`.
 */
export function useCreateAutomationFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { name: string; path: string }) => createAutomationFile(v.name, v.path).then(() => ({ path: v.path })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: AUTOMATION_FILES_KEY });
    },
  });
}

/**
 * Save a text file over the version the edit started from. A stale base is a
 * `StaleFileError`, which the panel shows inline and this hook does not toast
 * (the mutation's own `error` carries it; a toast would say it twice).
 */
export function useSaveAutomationFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { name: string; path: string; content: string; baseMtimeMs: number }) =>
      saveAutomationFile(v.name, { path: v.path, content: v.content, baseMtimeMs: v.baseMtimeMs }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: AUTOMATION_FILES_KEY });
      qc.invalidateQueries({ queryKey: AUTOMATION_FILE_TEXT_KEY });
    },
  });
}
