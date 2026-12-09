import type { IcmInspect, IcmList } from '../icm-graph';
import { ApiError, fetchJSON, BASE } from './base';

const q = (p: string) => encodeURIComponent(p);

export const fetchIcmFlows = () => fetchJSON<IcmList>(`${BASE}/icm/flows`);
export const fetchIcmInspect = (path: string) => fetchJSON<IcmInspect>(`${BASE}/icm/inspect?path=${q(path)}`);
export const fetchIcmFile = (path: string) => fetchJSON<{ text: string }>(`${BASE}/icm/file?path=${q(path)}`);

/** What `icm.py edit` / `write-section` print on success. A 409 carries `current.sha256`, a 422 `current.errors`. */
export interface IcmWriteResult { ok: boolean; sha256?: string }

const post = <T = IcmWriteResult>(url: string, body: unknown) => fetchJSON<T>(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/**
 * Replace one step's section of a FLOW.md / PROJECT.md, or (`target: 'body'`) a library piece's body.
 * A library piece needs `shared: true`, sent only after the node view's unlock; the server refuses it otherwise.
 */
export const postIcmSection = (body: { path: string; target: string; text: string; expectSha: string; shared?: boolean }) =>
  post(`${BASE}/icm/section`, body);

export interface IcmEditOp { op: 'move' | 'gate' | 'module' | 'add' | 'remove'; step: string; value?: string; use?: string; to?: number }

/** A copy-step default as the skill reports it: a value, `"ask"`, or null (the source flow does not declare the param). */
export type IcmSourceDefault = string | number | boolean | null;

export type IcmProblem =
  | {
    kind: 'conflict';
    /** rename-flow / new-flow: the name is taken (not a stale sha). */
    exists?: boolean;
  }
  | {
    kind: 'invalid'; errors: string[];
    /** rename-flow only: the PROJECT.md files and run folders that still name the flow. */
    projects?: string[]; runs?: string[];
    /** copy-step only: params the section needs that this flow lacks. */
    missingParams?: string[]; sourceDefaults?: Record<string, IcmSourceDefault>;
    /** copy-step only: a free step id, offered when the chosen one is taken. */
    suggest?: string;
  }
  | { kind: 'error'; message: string };

/** Why an edit or section write was refused: 409 conflict, 422 the CLI's errors, else the message. */
export function icmProblem(err: unknown): IcmProblem {
  if (err instanceof ApiError && err.status === 409) {
    return (err.body?.current as { exists?: boolean } | undefined)?.exists ? { kind: 'conflict', exists: true } : { kind: 'conflict' };
  }
  if (err instanceof ApiError && err.status === 422) {
    const cur = err.body?.current as {
      errors?: string[]; missing_params?: string[]; source_defaults?: Record<string, IcmSourceDefault>; suggest?: string;
      projects?: string[]; runs?: string[];
    } | undefined;
    return {
      kind: 'invalid', errors: cur?.errors ?? [err.message],
      ...(cur?.projects ? { projects: cur.projects } : {}),
      ...(cur?.runs ? { runs: cur.runs } : {}),
      ...(cur?.missing_params ? { missingParams: cur.missing_params } : {}),
      ...(cur?.source_defaults ? { sourceDefaults: cur.source_defaults } : {}),
      ...(cur?.suggest ? { suggest: cur.suggest } : {}),
    };
  }
  return { kind: 'error', message: (err as Error).message };
}

/** `icmProblem` as one line, for the canvas edits that re-inspect on a conflict. */
export function icmEditProblem(err: unknown): string {
  const p = icmProblem(err);
  return p.kind === 'conflict' ? 'FLOW.md changed on disk; reloaded it, try again.'
    : p.kind === 'invalid' ? p.errors.join('; ') : p.message;
}

/** What `icm.py refresh` prints: `files` the drifted layer files, `stories` the ids whose checklist changed. */
export interface IcmRefreshResult { ok: boolean; changed: boolean; files: string[]; stories: string[] }

/**
 * OWNER ONLY: rebuild a run's open checklists after its PROJECT.md changed. A 422 carries why it was
 * refused (another file drifted, or a ticked box would move); a new run is then the way forward.
 */
export const postIcmRefresh = (body: { path: string }) => fetchJSON<IcmRefreshResult>(`${BASE}/icm/refresh`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** One frontmatter change to a kit's FLOW.md. */
export const postIcmEdit = (body: IcmEditOp & { path: string; expectSha: string }) => post(`${BASE}/icm/edit`, body);

export interface IcmLibraryPiece { id: string; kind: string; version: number; status: string; path: string; sha256: string; used_by: string[] }
export const fetchIcmLibrary = () => fetchJSON<IcmLibraryPiece[]>(`${BASE}/icm/library`);

/** The kit's FOLDER name (`kits/<kit>/FLOW.md`), which copy-step and new-flow take; the id need not match it. */
export const kitName = (flow: { path: string }) => flow.path.split(/[\\/]/).slice(-2, -1)[0] ?? '';

export interface IcmNewFlowResult { ok: boolean; path: string; sha256: string; files: string[] }
/** Create `kits/<slug>/FLOW.md`, seeded, or (`from`) a copy of another kit. 409: the kit exists; 400/422: a bad slug. */
export const postIcmNewFlow = (body: { slug: string; from?: string; shared: true }) =>
  post<IcmNewFlowResult>(`${BASE}/icm/flows`, body);

export interface IcmCopyStepBody {
  path: string; expectSha: string; shared: true;
  /** `<kit>/<step>` */
  from: string;
  /** The new step id, or `'auto'`: the skill picks the source id, else the next free `<id>-N`. */
  as?: string; to?: number;
  /** Copy the step's FLOW.md section too (a copy that will not follow the source). */
  section?: boolean;
  /** Defaults for params the copied section needs and this flow lacks. */
  params?: Record<string, string>;
}
export interface IcmCopyStepResult { ok: boolean; sha256: string; step: string; warnings: string[] }
export const postIcmCopyStep = (body: IcmCopyStepBody) => post<IcmCopyStepResult>(`${BASE}/icm/copy-step`, body);

export interface IcmPromoteResult { ok: boolean; sha256: string; piece: { id: string; path: string; sha256: string } }
/** Turn a step's piece plus its FLOW.md section into a new draft library piece `story/<name>`. */
export const postIcmPromote = (body: { path: string; step: string; as: string; why: string; expectSha: string; shared: true }) =>
  post<IcmPromoteResult>(`${BASE}/icm/promote`, body);

export interface IcmRefs { ok: boolean; projects: string[]; runs: string[] }
/** The PROJECT.md files and run folders that name kit `slug` (read-only). */
export const fetchIcmRefs = (slug: string) => fetchJSON<IcmRefs>(`${BASE}/icm/refs?slug=${q(slug)}`);

/** Move `kits/<slug>` to the skill's `.trash/`. 409: the sha moved on; 422: the skill refused. */
export const postIcmDeleteFlow = (body: { slug: string; expectSha: string; force?: boolean; shared: true }) =>
  post<{ ok: boolean; trashed: string }>(`${BASE}/icm/delete-flow`, body);

export interface IcmRenameResult { ok: boolean; path: string; sha256: string }
/**
 * Rename `kits/<from>` to `<to>`. 422 with `projects`: projects still name `from` (nothing changed; `force` renames anyway,
 * projects are never edited); 409 with `exists`: `<to>` is taken.
 */
export const postIcmRenameFlow = (body: { from: string; to: string; expectSha: string; force?: boolean; shared: true }) =>
  post<IcmRenameResult>(`${BASE}/icm/rename-flow`, body);
