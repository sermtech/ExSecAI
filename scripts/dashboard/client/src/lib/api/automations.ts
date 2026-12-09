import type {
  AgentHarnessInfo, AutomationBodies, AutomationFileEntry, NodeCatalog, AutomationRun, AutomationRunSummary, AutomationSummary, FlowDocument, FlowEdge,
  FlowNode, PreviewJob,
} from '../types';
import { fetchJSON, idUrl, JSON_HEADERS, BASE } from './base';

const automationUrl = (name: string, suffix = '') => idUrl('automations', name, suffix);

export const fetchAutomations = () => fetchJSON<AutomationSummary[]>(`${BASE}/automations`);

export const fetchAutomationGraph = (name: string) =>
  fetchJSON<FlowDocument>(automationUrl(name, '/graph'));

/**
 * The on-disk document, MINUS the two fields the client never supplies.
 *
 * `id` comes from the URL -- the loader refuses a mismatch anyway, so accepting
 * it in the body would only create a second place for it to be wrong -- and
 * `$schema` is a path into the data root that the scaffold owns and the
 * serialiser carries forward verbatim.
 *
 * `expectedMtimeMs` is REQUIRED, unlike `FileService`'s optional
 * `expectedModified`: every caller here is a canvas that just read the graph, so
 * an omitted token could only be a bug. It is a NUMBER because the read path
 * already emits one, and it is NAMED differently from `expectedModified`
 * precisely because the type differs -- one name with two meanings is how two
 * copies start disagreeing.
 */
export interface AutomationGraphWrite {
  label: string;
  uses: string[];
  nodes: FlowNode[];
  edges: FlowEdge[];
  expectedMtimeMs: number;
}

/**
 * Write an automation's `graph.json`.
 *
 * THE WHOLE DOCUMENT, never a picked field list. A field missing from a pick
 * list is silently never sent and nobody finds out -- the `flowToWorkflow` trap
 * recorded in `client/src/AGENTS.md`. A whole-document PUT makes that
 * unrepresentable.
 *
 * Answers 200 with the same `FlowDocument` GET returns, re-read after the write:
 * the new `mtimeMs` must come back or the next save is guaranteed stale, and
 * re-reading proves the write parses rather than echoing what was sent.
 *
 * `warnings` is EXTRA on a topology save only (E2): the server ran the loader
 * check on the candidate graph and found nothing wrong, but wants to say a
 * removed node's body is still in `bodies.ts`. It is not part of the shared
 * `FlowDocument` shape a GET returns, so it is added here rather than on the
 * type every reader of a document sees.
 */
export const putAutomationGraph = (name: string, body: AutomationGraphWrite) =>
  fetchJSON<FlowDocument & { warnings?: string[] }>(automationUrl(name, '/graph'), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });

/**
 * The author's `bodies.ts`, as TEXT, plus its `outline`: each body's id and line
 * span, PARSED on the server and never executed.
 *
 * Never imported -- it opens in Monaco beside the node that runs it, and a body
 * with a syntax error must still be readable, because reading it is how you fix
 * it. The outline is what says which nodes have a body at all.
 */
export const fetchAutomationBodies = (name: string) =>
  fetchJSON<AutomationBodies>(automationUrl(name, '/bodies'));

/**
 * Save `bodies.ts`. The server writes it ONLY after a child process typechecks
 * and loads it; a refusal is a 422 whose body carries `problems`, a stale
 * `expectedMtimeMs` a 409 whose body carries `current`.
 */
export const putAutomationBodies = (name: string, body: { content: string; expectedMtimeMs: number }) =>
  fetchJSON<AutomationBodies>(automationUrl(name, '/bodies'), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });

/** Recorded runs, live and preview, newest first. */
export const fetchAutomationRuns = (name: string) =>
  fetchJSON<AutomationRunSummary[]>(automationUrl(name, '/runs'));

/** One run: its record and what each node emitted. */
export const fetchAutomationRun = (name: string, runId: string) =>
  fetchJSON<AutomationRun>(automationUrl(name, `/runs/${encodeURIComponent(runId)}`));

/**
 * A WORKFLOW as the same `FlowGraph` an automation produces.
 *
 * Compiled SERVER-SIDE by `compileWorkflow`, the same function the graph engine
 * runs a workflow through. A client-side compiler would be a second copy of the
 * rule that decides what a phase, a branch and a gate become.
 */
export const fetchWorkflowGraph = (id: string) =>
  fetchJSON<FlowDocument>(idUrl('workflows', id, '/graph'));

/**
 * Which harnesses exist and what each access tier means on each.
 *
 * SERVED, NOT RESTATED. `core/agent-access.js` owns the wording because
 * read-only means whatever the HARNESS means by it, so a description must name
 * the mechanism and say whose guarantee it is. A picker writing its own label
 * would either shorten that into a promise this host cannot keep or drift from
 * the flag actually passed.
 */
export const fetchAgentHarnesses = () =>
  fetchJSON<{ harnesses: AgentHarnessInfo[]; defaultAccess: string | null }>(`${BASE}/agent-harnesses`);

/**
 * What starts a preview -- reads are REAL (the automation's own Gmail,
 * Calendar, ...), every write is CAPTURED (nothing sent or created).
 * `llm: true` additionally makes real, billed model calls.
 */
export interface AutomationPreviewRequest {
  /** Run only this node and its upstream; absent runs the whole graph. */
  until?: string;
  account?: string;
  /** Reuse a past run's recorded trigger event instead of firing with none. */
  payloadRunId?: string;
  llm?: boolean;
  /**
   * Also RUN agent steps for real (`--agents`): billed, and a `full`-access agent
   * acts outside the app -- its actions are NOT captured the way a write is.
   * Absent means agent steps do not run.
   */
  agents?: boolean;
}

/**
 * Start a background preview -- the node view's "Run up to here" / the page's
 * "Preview". 202 `{runId}`; 409 one is already running for this automation;
 * 422 an unknown `until` node or a `payloadRunId` whose run recorded no
 * trigger event; 400 a malformed account.
 */
export const startAutomationPreview = (name: string, body: AutomationPreviewRequest) =>
  fetchJSON<{ runId: string }>(automationUrl(name, '/preview'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });

/**
 * Stop the running preview of one automation (`DELETE /:name/preview-job`).
 * 200 `{state:'stopped'}`; 404 when none is running (it may have just finished).
 */
export const stopAutomationPreview = (name: string) =>
  fetchJSON<{ state: 'stopped' }>(automationUrl(name, '/preview-job'), { method: 'DELETE' });

/**
 * The current or most recent preview started from this dashboard, or null.
 *
 * The server answers 200 with JSON `null` when none has been started since it
 * started, so "no job" is a normal answer and never a 404 in the console. A 404
 * (or any non-2xx) here is therefore a REAL failure and is thrown, not read as
 * "none": the old fetcher swallowed 404, which also hid a missing route.
 */
export const fetchPreviewJob = (name: string) =>
  fetchJSON<PreviewJob | null>(automationUrl(name, '/preview-job'));

/**
 * Save canvas node positions to `layout.json` -- NEVER `graph.json`, so moving
 * a node to read a graph is not a topology edit. 422 for a node id not in the
 * graph, 400 for a non-finite point, 409 for a module automation (its wiring,
 * and therefore its layout, is computed).
 */
export const putAutomationLayout = (
  name: string,
  positions: Record<string, { x: number; y: number }>,
  // Sent by a Tidy only; a drag omits it and the server keeps the saved one.
  direction?: 'DOWN' | 'RIGHT',
) =>
  fetchJSON<FlowDocument>(automationUrl(name, '/layout'), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(direction ? { positions, direction } : { positions }),
  });

/**
 * The typed-node catalog: every node type's settings, outputs and starter
 * config, plus the condition operators. Served from a JSON file the engine's
 * registry is exported to, so this is the ONE definition the form is built from.
 */
export const fetchNodeCatalog = () => fetchJSON<NodeCatalog>(`${BASE}/automations/node-catalog`);

/**
 * Text files under one folder of an automation (`rules/`, `templates/`, `data/`),
 * paths relative to the automation folder. Anything but `{ files: [{ path }] }`
 * THROWS: a file picker built on a guessed shape would list nothing and say so
 * as if the folder were empty.
 */
export async function fetchAutomationFiles(name: string, dir: string): Promise<AutomationFileEntry[]> {
  const body = await fetchJSON<unknown>(`${automationUrl(name, '/files')}?dir=${encodeURIComponent(dir)}`);
  const files = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(files) || files.some((f) => typeof (f as { path?: unknown } | null)?.path !== 'string')) {
    throw new Error(`GET /automations/${name}/files?dir=${dir} did not answer { files: [{ path }] }`);
  }
  return files as AutomationFileEntry[];
}
