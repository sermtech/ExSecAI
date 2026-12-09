/**
 * Phase 3 section C: the automation AROUND the graph -- creating one, its
 * arming tasks, its plan and approval, run files, and the text files nodes read.
 *
 * Contract: `docs/plans/2026-09-28-visual-automation-builder-phase3-spec.md`
 * A.3, plus `GET /:name/files?dir=` (in `automations.ts`). Every read CHECKS the
 * shape it was promised and throws on anything else: a panel built on a guessed
 * shape would show "nothing here" for a server that answered something different.
 */
import type { ArmingDoc, AutomationPlan, FlowGraph, RunFileEntry } from '../types';
import { ApiError, BASE, fetchJSON, idUrl, JSON_HEADERS } from './base';
import { fetchAutomationFiles } from './automations';

const automationUrl = (name: string, suffix = '') => idUrl('automations', name, suffix);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const shapeError = (route: string, wanted: string) => new Error(`${route} did not answer ${wanted}`);

/** Create an automation: blank, or a copy of the template `from`. 201 `{name}`; 409 exists; 422 bad name. */
export const createAutomation = (body: { name: string; label: string; from?: string }) =>
  fetchJSON<{ name: string }>(`${BASE}/automations`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });

/** A shipped template a new automation may start from. `split` copies a graph the canvas edits; `module` is code. */
export interface AutomationTemplate {
  name: string;
  label: string;
  form: 'split' | 'module';
}

/** `GET /templates`: what `POST /` accepts as `from`. Throws on a shape it was not promised. */
export async function fetchAutomationTemplates(): Promise<AutomationTemplate[]> {
  const body = await fetchJSON<unknown>(`${BASE}/automations/templates`);
  const list = isRecord(body) ? body['templates'] : undefined;
  if (
    !Array.isArray(list)
    || list.some((t) => !isRecord(t) || typeof t['name'] !== 'string' || typeof t['label'] !== 'string' || (t['form'] !== 'split' && t['form'] !== 'module'))
  ) {
    throw shapeError('GET /automations/templates', '{ templates: [{ name, label, form }] }');
  }
  return list as AutomationTemplate[];
}

/** The tasks that arm this automation, and the plan hash they are judged against. */
export async function fetchArming(name: string): Promise<ArmingDoc> {
  const body = await fetchJSON<unknown>(automationUrl(name, '/arming'));
  const tasks = isRecord(body) ? body['tasks'] : undefined;
  if (
    !isRecord(body) || typeof body['planHash'] !== 'string' || !Array.isArray(tasks)
    || tasks.some((t) => !isRecord(t) || typeof t['task'] !== 'string' || !isRecord(t['fields']))
  ) {
    throw shapeError(`GET /automations/${name}/arming`, '{ planHash, tasks: [{ task, fields }] }');
  }
  return body as unknown as ArmingDoc;
}

/**
 * Update one arming task (`task`), or create `TASKS/Automations/<name>--<slug>.md`
 * (`slug`). A field sent as `null` is REMOVED from the task. `Approved Plan` is
 * never sent: only approving writes it, so an edit here can never approve.
 */
export const putArming = (
  name: string,
  body: { task?: string; slug?: string; fields: Record<string, string | null> },
) =>
  fetchJSON<unknown>(automationUrl(name, '/arming'), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });

/** The plan a person approves: what it reads, writes and sends, and its hash. */
export async function fetchPlan(name: string): Promise<AutomationPlan> {
  const body = await fetchJSON<unknown>(automationUrl(name, '/plan'));
  const uses = isRecord(body) ? body['uses'] : undefined;
  const holes = isRecord(body) ? body['placeholders'] : undefined;
  if (
    !isRecord(body) || typeof body['text'] !== 'string' || typeof body['hash'] !== 'string'
    || !Array.isArray(uses) || uses.some((u) => typeof u !== 'string')
    || !Array.isArray(holes) || holes.some((h) => !isRecord(h) || ['node', 'label', 'setting', 'value'].some((k) => typeof h[k] !== 'string'))
  ) {
    throw shapeError(`GET /automations/${name}/plan`, '{ text, hash, uses: string[], placeholders: [{ node, label, setting, value }] }');
  }
  return body as unknown as AutomationPlan;
}

/** Record the CURRENT plan's hash on one arming task. The server recomputes it; the client never names a hash. */
export const approvePlan = (name: string, task: string) =>
  fetchJSON<unknown>(automationUrl(name, '/approve'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ task }),
  });

/** A run's files (its `work/` folder and whatever else it produced), paths relative to the run folder. */
export async function fetchRunFiles(name: string, runId: string): Promise<RunFileEntry[]> {
  const body = await fetchJSON<unknown>(automationUrl(name, `/runs/${encodeURIComponent(runId)}/files`));
  const files = isRecord(body) ? body['files'] : undefined;
  if (
    !Array.isArray(files)
    || files.some((f) => !isRecord(f) || typeof f['path'] !== 'string' || typeof f['size'] !== 'number' || typeof f['mtimeMs'] !== 'number')
  ) {
    throw shapeError(`GET /automations/${name}/runs/${runId}/files`, '{ files: [{ path, size, mtimeMs }] }');
  }
  return files as unknown as RunFileEntry[];
}

/** The URL of one run file, served RAW so a browser tab can open an `.html` result. */
export const runFileUrl = (name: string, runId: string, path: string) =>
  `${automationUrl(name, `/runs/${encodeURIComponent(runId)}/file`)}?path=${encodeURIComponent(path)}`;

/** A run file as text, for showing inline. Throws an `ApiError` on a non-2xx answer. */
export async function fetchRunFileText(name: string, runId: string, path: string): Promise<string> {
  const res = await fetch(runFileUrl(name, runId, path));
  if (!res.ok) throw new ApiError(res.status, await res.text());
  return res.text();
}

/** One editable text file and the mtime a save must be checked against. */
export interface AutomationFileText {
  path: string;
  content: string;
  mtimeMs: number;
}

/** The mtime the folder listing reports for one file -- the contract's only per-file mtime. */
async function listedMtime(name: string, path: string): Promise<number> {
  const slash = path.lastIndexOf('/');
  if (slash < 1) throw new Error(`"${path}" is not inside a folder of the automation`);
  const entry = (await fetchAutomationFiles(name, path.slice(0, slash))).find((f) => f.path === path);
  if (!entry) throw new Error(`"${path}" is not in the listing of its folder`);
  if (typeof entry.mtimeMs !== 'number') {
    throw new Error(`GET /automations/${name}/files did not report mtimeMs for "${path}"`);
  }
  return entry.mtimeMs;
}

/**
 * Read a file and the mtime it must be saved against.
 *
 * The listing is read FIRST: if the file changes between the two requests, the
 * base is older than the text, so a later save refuses -- the safe direction.
 * The other order could pair new text with an old base and let a stale edit through.
 */
export async function fetchAutomationFileText(name: string, path: string): Promise<AutomationFileText> {
  const mtimeMs = await listedMtime(name, path);
  const body = await fetchJSON<unknown>(`${automationUrl(name, '/file')}?path=${encodeURIComponent(path)}`);
  if (!isRecord(body) || typeof body['content'] !== 'string') {
    throw shapeError(`GET /automations/${name}/file?path=${path}`, '{ content: string }');
  }
  return { path, content: body['content'], mtimeMs };
}

/**
 * Create an EMPTY authored file. `createOnly` makes the server refuse (409) a
 * path that already exists, so "New file" can never replace someone's file --
 * including one made in another tab after this listing was read.
 */
export const createAutomationFile = (name: string, path: string) =>
  fetchJSON<unknown>(automationUrl(name, '/file'), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ path, content: '', createOnly: true }),
  });

/** A save refused CLIENT-SIDE because the file changed since it was opened. */
export class StaleFileError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`${path} changed on disk since you opened it. Reload it to see the new text; saving now would overwrite that change.`);
    this.name = 'StaleFileError';
    this.path = path;
  }
}

/**
 * Save a file, but only over the version the edit started from.
 *
 * `PUT /:name/file` takes `{ path, content }` and no mtime, so this compares the
 * listing's mtime with the base immediately before writing. That narrows the
 * window and cannot close it: another writer can land between the check and the
 * PUT. A server-side `expectedMtimeMs`, as `PUT /bodies` has, would close it.
 */
export async function saveAutomationFile(
  name: string,
  file: { path: string; content: string; baseMtimeMs: number },
): Promise<void> {
  if ((await listedMtime(name, file.path)) !== file.baseMtimeMs) throw new StaleFileError(file.path);
  await fetchJSON<unknown>(automationUrl(name, '/file'), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ path: file.path, content: file.content }),
  });
}

/** The compiled graph a draft answers with: the canvas's own `FlowGraph` shape, so it loads as a topology draft. */
export type DraftedGraph = Pick<FlowGraph, 'nodes' | 'edges'>;

/** What `POST /:name/draft` answers. `graph` is null only when no usable graph came back (`valid` is then false). */
export interface AutomationDraft {
  graph: DraftedGraph | null;
  /** One sentence each, in the order the server found them. */
  problems: string[];
  /** What the model calls cost, in dollars, as the server measured it. */
  costUsd: number;
  valid: boolean;
  /**
   * What the candidate may do (declared plus derived, the loader's own rule), so the review
   * shows it BEFORE Save. `null` when the server could not derive it. Always present on an
   * answer from `draftAutomation`; optional in the type only so a hand-built fixture stays small.
   */
  effectiveUses?: string[] | null;
  /** A validated start suggestion, or `null` (none given, or dropped: see `whenProblem`). */
  when?: DraftWhen | null;
  /** Why the model's start suggestion was dropped, or `null`. */
  whenProblem?: string | null;
}

/** How a draft suggests starting the automation; only ever added as a PAUSED arming task. */
export type DraftWhen =
  | { kind: 'schedule'; schedule: string }
  | { kind: 'email'; poll: string; match: string }
  | { kind: 'manual' };

const isDraftWhen = (w: unknown): w is DraftWhen =>
  isRecord(w) && (
    (w['kind'] === 'schedule' && typeof w['schedule'] === 'string' && w['schedule'] !== '')
    || (w['kind'] === 'email' && typeof w['poll'] === 'string' && typeof w['match'] === 'string' && w['match'] !== '')
    || w['kind'] === 'manual'
  );

const isFlowGraphShape = (g: unknown): g is DraftedGraph =>
  isRecord(g)
  && Array.isArray(g['nodes']) && g['nodes'].every((n) => isRecord(n) && typeof n['id'] === 'string' && typeof n['kind'] === 'string')
  && Array.isArray(g['edges'])
  && g['edges'].every((e) => isRecord(e) && typeof e['from'] === 'string' && typeof e['to'] === 'string'
    && typeof e['port'] === 'number' && typeof e['inputPort'] === 'number');

/** A problem is a sentence or `{message, line?}`; anything else is a shape the client cannot show. */
function problemText(p: unknown): string | null {
  if (typeof p === 'string') return p;
  if (isRecord(p) && typeof p['message'] === 'string') {
    return typeof p['line'] === 'number' ? `line ${p['line']}: ${p['message']}` : p['message'];
  }
  return null;
}

/**
 * Ask the model to DRAFT this automation's graph from a description. One to
 * three billed model turns; the server WRITES NOTHING -- the answer is a
 * candidate for the canvas's unsaved draft, and Save is the only write.
 *
 * Refusals are the caller's to read off the `ApiError`: 409 a draft for this
 * automation is already running, 422 an empty description.
 */
export async function draftAutomation(
  name: string,
  request: { description: string; model?: string },
): Promise<AutomationDraft> {
  const route = `POST /automations/${name}/draft`;
  const wanted = '{ graph: { nodes, edges } | null, problems, costUsd, valid, effectiveUses: string[] | null, when: {kind} | null, whenProblem: string | null } with a compiled (flow-shaped) graph';
  const body = await fetchJSON<unknown>(automationUrl(name, '/draft'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ description: request.description, ...(request.model ? { model: request.model } : {}) }),
  });
  if (!isRecord(body) || !Array.isArray(body['problems']) || typeof body['valid'] !== 'boolean'
    || typeof body['costUsd'] !== 'number' || !Number.isFinite(body['costUsd'])) {
    throw shapeError(route, wanted);
  }
  const problems = body['problems'].map(problemText);
  if (problems.some((p) => p === null)) throw shapeError(route, wanted);
  const graph = body['graph'];
  if (graph !== null && !isFlowGraphShape(graph)) throw shapeError(route, wanted);
  const uses = body['effectiveUses'];
  const when = body['when'];
  const whenProblem = body['whenProblem'];
  if (!(uses === null || (Array.isArray(uses) && uses.every((u) => typeof u === 'string')))) throw shapeError(route, wanted);
  if (!(when === null || isDraftWhen(when))) throw shapeError(route, wanted);
  if (!(whenProblem === null || typeof whenProblem === 'string')) throw shapeError(route, wanted);
  // A contradiction is refused, not believed: a "valid" draft with no graph, or with problems.
  if (body['valid'] && (graph === null || problems.length > 0)) throw shapeError(route, wanted);
  return {
    graph,
    problems: problems as string[],
    costUsd: body['costUsd'],
    valid: body['valid'],
    effectiveUses: uses as string[] | null,
    when: when as DraftWhen | null,
    whenProblem: whenProblem as string | null,
  };
}

/** One `{{ }}` reference found in the text, and the node it reads from (`from` is null for a root such as `now`). */
export interface ResolveRef { expr: string; from: string | null; root: string }

/** Why a template could not be resolved: `template` = the text is wrong; `no-data` = the source node produced nothing in that run; `unavailable` = the run did not record it (`item`, `previous`). */
export type ResolveErrorKind = 'template' | 'no-data' | 'unavailable';

/** An answer to `POST /:name/resolve`. An unresolvable template is a normal answer, not an HTTP error. */
export type ResolveAnswer =
  | { ok: true; value: unknown; rendered: string; approximate: boolean; cut?: string; refs: ResolveRef[]; source: 'live' | 'preview'; runId: string }
  | { ok: false; error: { kind: ResolveErrorKind; message: string; node?: string; status?: string }; refs: ResolveRef[]; source: 'live' | 'preview'; runId: string };

export interface ResolveRequest {
  runId: string;
  nodeId: string;
  text: string;
  /** The unsaved draft graph; omit to resolve against the saved one. */
  graph?: Pick<FlowGraph, 'nodes' | 'edges'> & { label?: string };
}

const RESOLVE_KINDS = ['template', 'no-data', 'unavailable'];

/**
 * `POST /:name/resolve`: what `text` renders to for one node, against one recorded
 * run's data. The server owns the resolver; the client never evaluates a template.
 * Throws `ApiError` on 400/404/422/503 and on a shape it was not promised. `signal`
 * cancels a request a later keystroke made stale.
 */
export async function resolveTemplateText(name: string, req: ResolveRequest, signal?: AbortSignal): Promise<ResolveAnswer> {
  const body = await fetchJSON<unknown>(automationUrl(name, '/resolve'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(req),
    signal,
  });
  const wanted = '{ ok: true, rendered, approximate, refs, source } or { ok: false, error: { kind, message }, refs, source }';
  if (!isRecord(body) || !Array.isArray(body['refs']) || (body['source'] !== 'live' && body['source'] !== 'preview') || typeof body['runId'] !== 'string') {
    throw shapeError(`POST /automations/${name}/resolve`, wanted);
  }
  if (body['ok'] === true) {
    if (typeof body['rendered'] !== 'string' || typeof body['approximate'] !== 'boolean') throw shapeError(`POST /automations/${name}/resolve`, wanted);
  } else {
    const err = body['error'];
    if (body['ok'] !== false || !isRecord(err) || typeof err['message'] !== 'string' || !RESOLVE_KINDS.includes(err['kind'] as string)) {
      throw shapeError(`POST /automations/${name}/resolve`, wanted);
    }
  }
  return body as unknown as ResolveAnswer;
}
