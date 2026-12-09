/**
 * The graph the flow canvas renders.
 *
 * ---------------------------------------------------------------------------
 * ONE CANVAS OVER TWO DATA FORMATS
 * ---------------------------------------------------------------------------
 *
 * An AUTOMATION is a `graph.json` (or a module whose `build(caps)` produces the
 * same shape); a WORKFLOW is a `workflow.json` the server compiles with
 * `compileWorkflow`. Both arrive here as the SAME `FlowGraph`, so there is one
 * renderer, one inspector and one edit vocabulary rather than two of each.
 *
 * ---------------------------------------------------------------------------
 * AN UNAVOIDABLE MIRROR OF `scripts/automation/src/graph/schema.ts`
 * ---------------------------------------------------------------------------
 *
 * The client cannot import from that subtree -- it is server-side TypeScript
 * with `.ts` import extensions and its own strict tsconfig, and the browser
 * bundle must not pull in the engine. So the shape exists twice, which the root
 * rail permits only with a drift guard: `GET /api/agent-harnesses` serves the
 * access tiers rather than restating them here, and `flow-graph.test.ts`
 * compares the kind lists against the schema's own source text.
 *
 * NOT the existing `WorkflowEditor` types. Its edges carry no `sourceHandle`, so
 * a gate's pass/fail ports and a branch's named outputs are unrepresentable in
 * it -- which is exactly the thing this canvas has to draw.
 */

/** The nine node kinds. Mirrors `NODE_KINDS`. */
export const FLOW_NODE_KINDS = [
  'trigger', 'step', 'branch', 'merge', 'subgraph', 'loop', 'wait', 'attachment', 'note',
] as const;
export type FlowNodeKind = (typeof FLOW_NODE_KINDS)[number];

/** Attachment roles. Mirrors `ATTACHMENT_ROLES`. */
export const FLOW_ATTACHMENT_ROLES = [
  'model', 'tool', 'memory', 'vectorStore', 'embedding', 'outputParser',
] as const;
export type FlowAttachmentRole = (typeof FLOW_ATTACHMENT_ROLES)[number];

/** Mirrors `EDGE_KINDS`: the two flow kinds, then every attachment role. */
export const FLOW_EDGE_KINDS = ['main', 'error', ...FLOW_ATTACHMENT_ROLES] as const;
export type FlowEdgeKind = (typeof FLOW_EDGE_KINDS)[number];

export interface FlowNode {
  id: string;
  kind: FlowNodeKind;
  /** Behaviour name (step, branch, loop only); mirrors `GraphNode.type`. */
  type?: string;
  label: string;
  /** Named output ports. Only `branch` and `loop` declare more than one. */
  outputs?: string[];
  /** Routes its own failure down an `error` edge instead of aborting the run. */
  canFail?: boolean;
  /**
   * `step` and `branch` only: extra attempts after the first, and the pause between them.
   * Mirrors `GraphNode.retry` (`max` integer 1..5, `waitMs` integer 0..60000). ABSENT means no
   * retry -- never `{ max: 0 }`, which the engine's parser refuses.
   */
  retry?: { max: number; waitMs: number };
  credential?: string;
  /** `note` only: the nodes it annotates. A note may not have edges. */
  covers?: string[];
  /** `subgraph` only: the graph it contains. */
  graph?: FlowGraph;
  config?: Record<string, unknown>;
  /** What each scalar config key means. See `FlowConfigDescriptor`. */
  configSchema?: Record<string, FlowConfigDescriptor>;
}

/**
 * MIRROR of `schema.ts#CONFIG_DESCRIPTOR_FIELDS` / `ConfigDescriptor`, guarded by
 * `lib/flow-graph.test.ts`. The engine's parser validates these (a descriptor for
 * a missing key, a field it does not know, a constraint that does not fit the
 * value's type, a current value outside it); the inspector only renders them and
 * refuses a typed value outside them before sending -- the SERVER refuses it too.
 */
export const FLOW_CONFIG_DESCRIPTOR_FIELDS = [
  'label', 'description', 'unit', 'min', 'max', 'integer', 'choices', 'multiline',
] as const;

export interface FlowConfigDescriptor {
  label?: string;
  description?: string;
  unit?: string;
  min?: number;
  max?: number;
  integer?: boolean;
  choices?: (string | number)[];
  multiline?: boolean;
}

export interface FlowEdge {
  from: string;
  to: string;
  kind: FlowEdgeKind;
  /** Output port on `from`. 0 unless the source branches; an error edge uses 1. */
  port: number;
  /** Input port on `to`. 0 unless the target distinguishes its inputs. */
  inputPort: number;
}

export interface FlowGraph {
  id: string;
  label: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** Which file an opened graph came out of, and therefore what may be done to it. */
export type FlowForm = 'split' | 'module' | 'workflow' | 'conflict';

/**
 * One automation or workflow, opened.
 *
 * `editable` is SERVER-DECIDED and must not be re-derived from `form` here. The
 * two agree today, and a client that recomputed the rule would be a second copy
 * of it -- which is how the two copies start disagreeing.
 */
export interface FlowDocument {
  name: string;
  form: FlowForm;
  editable: boolean;
  file: string;
  bodiesFile: string | null;
  /** Optimistic concurrency: a write carries this back and is refused if stale. */
  mtimeMs: number;
  label: string;
  /**
   * Every outward action this may perform -- a contract the host ENFORCES.
   *
   * NULL DOES NOT MEAN NONE. An empty array is a real and strong claim ("it
   * declares nothing, and the host refuses anything undeclared"); null means the
   * question does not apply, which is the case for a WORKFLOW -- its branches
   * drive Ralph loops and this host bounds none of what they do. Rendering the
   * second as the first would put a safety on screen that the runtime does not
   * provide.
   */
  uses: string[] | null;
  /**
   * What this MAY DO -- `uses` plus every action its typed nodes derive: the list the
   * loader enforces, the plan prints and the plan hash covers. EVERY surface that says
   * what an automation may do reads this; `uses` is only what `graph.json` declares
   * and is what a save writes back. `null` exactly when `uses` is (a workflow).
   */
  effectiveUses: string[] | null;
  graph: FlowGraph;
  problem: string | null;
  /**
   * Saved canvas node positions, by node id. `null` means none were saved (the
   * canvas lays the graph out itself); ABSENT (never sent at all) on a workflow
   * document, which has no `layout.json` of its own. Only a split automation's
   * write path (`PUT /:name/layout`) can set this.
   */
  positions?: Record<string, { x: number; y: number }> | null;
  /** The last Tidy's flow direction (which card sides the ports sit on); null or absent = top to bottom. */
  direction?: 'DOWN' | 'RIGHT' | null;
}

/**
 * A row in the automations list.
 *
 * `label` and `uses` are NULLABLE and null does not mean "none". A module
 * automation's declaration is not knowable without building it, and reporting
 * `[]` would tell the reader that an automation which sends Telegram messages
 * performs no outward action. Render null as unknown, never as empty.
 */
export interface AutomationSummary {
  name: string;
  form: FlowForm;
  file: string;
  label: string | null;
  uses: string[] | null;
  /** What it may do (declared plus derived); null while `uses` is (a module not yet read). */
  effectiveUses: string[] | null;
  nodeCount: number | null;
  mtimeMs: number;
  problem: string | null;
}

/** What `GET /api/agent-harnesses` serves. */
export interface AgentHarnessInfo {
  harness: string;
  tiers: { access: string; description: string }[];
}

/**
 * Where each body sits in `bodies.ts`, PARSED on the server
 * (`automation-bodies.js`), never executed. Lines are 1-based and inclusive, and
 * `startLine` includes the body's doc comment. `problem` names a shape the parser
 * could not read statically (a spread, a computed key) -- the ids it lists are
 * then incomplete, and the view must say so rather than claim "no body".
 */
export interface BodyOutline {
  bodies: { id: string; startLine: number; endLine: number }[];
  problem: string | null;
}

export interface AutomationBodies {
  name: string;
  file: string;
  content: string;
  mtimeMs: number;
  outline: BodyOutline;
}

/**
 * One thing a save's child-process check (typecheck or load) found, exactly as
 * the server's 422 carries it -- for a `bodies.ts` save and for a topology
 * (`graph.json`) save alike, since both run through
 * `AutomationService#runBodiesCheck`.
 */
export interface FlowCheckProblem {
  kind: 'type' | 'load';
  line: number | null;
  column: number | null;
  message: string;
}

/** The executor's per-node status vocabulary (`run-record.ts#NodeStatus`). */
export type RunNodeStatus = 'pending' | 'running' | 'paused' | 'ok' | 'failed' | 'skipped' | 'blocked';

/**
 * One recorded run. `source` keeps a PREVIEW -- real reads, every write captured
 * -- from ever reading as a run that happened.
 */
export interface AutomationRunSummary {
  runId: string;
  source: 'live' | 'preview';
  /** The task file that fired it, relative to TASKS/. Null for a preview. */
  task: string | null;
  status: 'idle' | 'running' | 'halted' | 'complete' | 'failed';
  startedAt: string | null;
  updatedAt: string;
  /** The firing task's `Automation Account:`. Null for a preview. */
  account: string | null;
  /**
   * Phase 3 (contract assumption, see `RunsPanel`): true for a run recorded in
   * the OLD task `_output` location rather than `AUTOMATIONS/<name>/runs/`.
   * Absent on a server that predates the folder layout, which reads as "not legacy".
   */
  legacy?: boolean;
  /** When the run ended, from its `run.json` (folder-layout runs only). Absent or null: not recorded, and no duration is shown. */
  endedAt?: string | null;
  /** The run's `INDEX.md` one-line summary, when the server has one. */
  summary?: string | null;
}

/**
 * The current or most recent preview started from THIS dashboard
 * (`GET /:name/preview-job`), or null if none has run since the server
 * started. `logTail` is the child process's combined stdout/stderr, capped.
 */
export interface PreviewJob {
  runId: string;
  state: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  exitCode: number | null;
  logTail: string;
}

/**
 * The `automation-run:<name>` hub topic: the newest run, as a SNAPSHOT (never a
 * delta). Holds no output VALUES, only how many items each node emitted, so a
 * frame stays small. Every field is null-able: `runId: null` means the
 * automation has no run at all, and `items: null` means the count is unknown
 * (a run recorded before counts existed), which is NOT zero.
 */
export interface AutomationRunSnapshot {
  name: string;
  runId: string | null;
  source: 'live' | 'preview' | null;
  status: 'idle' | 'running' | 'halted' | 'complete' | 'failed' | null;
  startedAt: string | null;
  updatedAt: string | null;
  nodes: Record<string, {
    status: RunNodeStatus;
    startedAt: string | null;
    completedAt: string | null;
    items: number | null;
    error: string | null;
    /** True when the node did not run: a preview used its pinned output. Absent on a server that does not say. */
    pinned?: boolean;
  }>;
  /** Keyed `edgeRunKey`; absent means still pending. Decided by the executor, never by the client. */
  edges: Record<string, 'fired' | 'dead'>;
}

export interface AutomationRun {
  runId: string;
  source: 'live' | 'preview';
  task: string | null;
  record: {
    status: AutomationRunSummary['status'];
    startedAt: string | null;
    updatedAt: string;
    nodes: Record<string, { status: RunNodeStatus; startedAt: string | null; completedAt: string | null; attempts: number }>;
  };
  /**
   * What each node emitted, keyed like `record.nodes`. NULL -- not empty -- for a
   * run recorded before the executor wrote `node-outputs.json`.
   */
  outputs: {
    runId: string;
    /** `items` is the real item count the executor recorded before snapshotting; absent on runs recorded before counts. */
    nodes: Record<string, { outcome: RunNodeStatus; at: string; output?: unknown; items?: number | null; error?: string | null; pinned?: boolean }>;
    /** Which edges fired or stayed dead, keyed `edgeRunKey`; absent on runs recorded before edge state was written. */
    edges?: Record<string, 'fired' | 'dead'>;
  } | null;
  /**
   * PREVIEW runs only: what the run would have sent (rendered prompts), each entry
   * tagged with the `node` key that made it. NULL for a live run (not captured) and
   * for a preview recorded before `journal.json` existed. Long strings are cut with a
   * `[truncated N chars]` marker by the server.
   */
  journal?: {
    llmCalls?: Array<{ node?: string; kind: 'ask' | 'choose'; prompt: string; choices: string[] | null; model: string | null; real: boolean }>;
    agents?: Array<{ node?: string; harness?: string; access?: string; model?: string | null; prompt: string }>;
    agentRuns?: Array<{ node?: string; harness?: string; access?: string; model?: string | null; prompt: string }>;
  } | null;
}

// ---------------------------------------------------------------------------
// The typed-node catalog (Phase 3, `docs/plans/2026-09-28-visual-automation-
// builder-phase3-spec.md` section A). SERVED by `GET /api/automations/node-catalog`
// from `scripts/automation/schema/node-catalog.json`, which a drift test keeps
// equal to the engine's registry -- so the canvas never restates what a type is.
// ---------------------------------------------------------------------------

/** Mirrors `SettingSpec['kind']` in `scripts/automation/src/nodes/node-type.ts`. */
export type CatalogSettingKind =
  | 'template' | 'text' | 'choice' | 'number' | 'boolean' | 'conditions' | 'json-schema' | 'fields' | 'file';

export interface CatalogSetting {
  kind: CatalogSettingKind;
  required: boolean;
  label: string;
  description: string;
  choices?: string[];
}

export type CatalogGroup = 'read' | 'logic' | 'think' | 'act' | 'report';

export interface CatalogType {
  type: string;
  kinds: string[];
  group: CatalogGroup;
  label: string;
  description: string;
  settings: Record<string, CatalogSetting>;
  /** Setting keys whose templates run with `item` bound by THIS node (a filter's conditions). */
  itemSettings: string[];
  outputs: { mode: 'none' | 'fixed' | 'choices'; fixed?: string[] };
  /** What a freshly added node of this type gets. */
  starter: { kind: string; outputs?: string[]; config: Record<string, unknown> };
}

export interface ConditionOpInfo {
  op: string;
  label: string;
  /** What the right-hand side of the condition is: nothing, one value, one number, or a list of numbers. */
  operand: 'none' | 'value' | 'number' | 'numbers';
}

export interface NodeCatalog {
  types: CatalogType[];
  conditionOps: ConditionOpInfo[];
  referenceRoots: string[];
  filters: string[];
}

/** One text file under an automation's folder, as `GET /:name/files?dir=` lists it. `path` is relative to the automation folder. */
export interface AutomationFileEntry {
  path: string;
  size?: number;
  mtimeMs?: number;
}

// ---------------------------------------------------------------------------
// The automation AROUND the graph (Phase 3 section C): arming tasks, the plan,
// run files, and the text files a node reads. Shapes are section A.3 of the
// spec; the api layer validates them and throws on anything else.
// ---------------------------------------------------------------------------

/** The task frontmatter fields the server reports and accepts for an arming task. */
export type ArmingFieldName =
  | 'Status' | 'Schedule' | 'Trigger' | 'Trigger Account' | 'Trigger Match' | 'Trigger Poll'
  | 'Trigger Token' | 'Automation Account' | 'Approved Plan';

export interface ArmingTask {
  /** The task's name, relative to TASKS/ (`Automations/inbox--daily.md`). */
  task: string;
  fields: Partial<Record<ArmingFieldName, string | null>>;
}

export interface ArmingDoc {
  /** The CURRENT plan hash; a task is approved only when its `Approved Plan` equals it. */
  planHash: string;
  tasks: ArmingTask[];
}

/** One `CHANGE-ME` value still in a node's settings (the engine's `graphPlaceholders`). */
export interface PlanPlaceholder {
  node: string;
  label: string;
  /** The setting inside the node's config: `calendarId`, `a.b[1]`. */
  setting: string;
  value: string;
}

export interface AutomationPlan {
  text: string;
  hash: string;
  uses: string[];
  placeholders: PlanPlaceholder[];
}

/** One file listed under a run folder, path relative to the run folder. */
export interface RunFileEntry {
  path: string;
  size: number;
  mtimeMs: number;
}
