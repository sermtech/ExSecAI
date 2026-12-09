/**
 * ICM flows on the flow canvas: the ADAPTER from `icm.py inspect --json` (served
 * verbatim by `GET /api/icm/inspect`) to the canvas's `FlowGraph` plus a run
 * overlay. The JSON shape is the skill's (`exsecai-ralph-icm/docs/FORMAT.md`);
 * nothing here reads an ICM file.
 *
 * - Steps chain left to right in LIST order: an ICM flow is a list, not a graph.
 * - A gate closes its segment, so it is drawn as a `wait` node after its step.
 * - An optional module is named in the label; a skipped step is dimmed through
 *   the overlay's `skipped` status, the canvas's existing dimming.
 * - On a run, `ticks` becomes the card's done/total chip; a step is `ok` only
 *   when every tick is done.
 * - An INVALID flow (`ok: false`) is drawn as far as inspect resolved it; its
 *   `errors` go to the page's banner. Broken YAML has `flow: null` and no steps.
 */
import type { CanvasDocument } from '../components/flow/FlowCanvas';
import type { NodeRunView, RunOverlay } from './run-overlay';
import type { FlowEdge, FlowNode } from './types';

export interface IcmCheck { id: string; args: Record<string, string> }

export interface IcmStep {
  id: string;
  use: string;
  gate: 'approve' | 'edit' | null;
  module: string | null;
  piece: { path: string; version: number; status: string; sha256?: string; used_by?: string[] } | null;
  skipped: boolean;
  segment: number | null;
  outputs: string[];
  checks: IcmCheck[];
  flow_section: string | null;
  project_section: string | null;
  ticks: { done: number; total: number } | null;
  check_log: unknown;
}

export interface IcmFlow { id: string; version: number; path: string; sha256: string; notes: string }

export interface IcmInspect {
  ok: boolean;
  errors: string[];
  /** null when FLOW.md itself could not be parsed (broken YAML). */
  flow: IcmFlow | null;
  steps: IcmStep[];
  segments?: string[][];
  run: { path: string; cursor: number; drift: Record<string, { run: string; now: string }> } | null;
  project?: { path: string; sha256: string } | null;
  /** The highest 0-based index a new step may take (the skill keeps a closing lift-lessons step last). */
  insert_max: number;
}

/**
 * Where a step placed right after `stepId` goes: the next index while the skill's `insert_max` allows it, else null
 * (nothing may follow the closing lessons step) -- the skill's rule read as data, never re-derived here.
 */
/** Why nothing may be added or duplicated after a step `indexAfter` answers null for. */
export const LESSONS_LAST = 'the lessons step stays last';

export function indexAfter(inspect: IcmInspect, stepId: string): number | null {
  const i = inspect.steps.findIndex((s) => s.id === stepId);
  return i >= 0 && i + 1 <= inspect.insert_max ? i + 1 : null;
}

/** An inspect that has a flow: what the editing views take, so none of them meets a flow-less one. */
export type IcmLoaded = IcmInspect & { flow: IcmFlow };

export interface IcmList {
  flows: { name: string; path: string }[];
  runs: { name: string; project: string; path: string }[];
}

const edge = (from: string, to: string): FlowEdge => ({ from, to, kind: 'main', port: 0, inputPort: 0 });

/**
 * `layoutKey` names the drawn STRUCTURE (node ids in list order). The page keys the
 * canvas on it, because the canvas carries old positions across a new graph: a
 * removed gate or a reorder would otherwise keep its gap. A text edit keeps the key.
 */
export function toIcmCanvas(data: IcmInspect): { doc: CanvasDocument; overlay: RunOverlay; drift: string[]; errors: string[]; layoutKey: string } {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const runNodes: Record<string, NodeRunView> = {};
  let prev: string | null = null;
  const link = (id: string) => {
    if (prev) edges.push(edge(prev, id));
    prev = id;
  };

  for (const s of data.steps) {
    nodes.push({
      id: s.id,
      kind: 'step',
      label: s.module ? `${s.id} (optional: ${s.module})` : s.id,
      config: { use: s.use },
    });
    link(s.id);
    if (s.skipped) {
      runNodes[s.id] = view('skipped');
    } else if (s.ticks) {
      const { done, total } = s.ticks;
      runNodes[s.id] = { ...view(total > 0 && done === total ? 'ok' : 'pending'), progress: { done, total } };
    }
    if (s.gate) {
      const gateId = `gate:${s.id}`;
      nodes.push({ id: gateId, kind: 'wait', label: `Gate: ${s.gate}` });
      link(gateId);
    }
  }

  const id = data.flow?.id ?? '(unreadable flow)';
  const doc: CanvasDocument = {
    name: id,
    form: 'workflow',
    editable: false,
    file: data.flow?.path ?? '',
    bodiesFile: null,
    mtimeMs: 0,
    label: id,
    uses: null,
    effectiveUses: null,
    graph: { id, label: id, nodes, edges },
    // The errors are the page's banner, one per line; not a one-line problem here.
    problem: null,
    positions: null,
    direction: 'RIGHT',
  };
  return {
    doc,
    overlay: { nodes: runNodes, edges: {} },
    drift: Object.keys(data.run?.drift ?? {}),
    errors: data.errors,
    layoutKey: nodes.map((n) => n.id).join('>'),
  };
}

/**
 * Where a dragged step lands in the LIST: the steps ordered by their dropped x
 * (gate nodes ignored; a gate travels with its step in FLOW.md). Null when the
 * order is unchanged or what was dragged is not a step.
 */
export function icmDropIndex(stepIds: string[], positions: Record<string, { x: number; y: number }>, dragged: string): number | null {
  const from = stepIds.indexOf(dragged);
  if (from < 0 || !positions[dragged]) return null;
  const to = [...stepIds].sort((a, b) => (positions[a]?.x ?? 0) - (positions[b]?.x ?? 0)).indexOf(dragged);
  return to === from ? null : to;
}

function view(status: NodeRunView['status']): NodeRunView {
  return { status, items: null, error: null, startedAt: null, completedAt: null };
}
