/**
 * The host's `workflow.json` -> this graph schema.
 *
 * This is the first half of the fold recorded in `DECISIONS.md` ("The host's
 * workflow engine and this graph become ONE engine"). It reads a host artifact
 * and imports nothing from `scripts/`, which is the one-way contract in
 * `AGENTS.md`.
 *
 * The mapping, and why each choice is the one the evidence forces. Counts are
 * over the seven real workflows copied to `.references/workflows-export/`:
 * 30 phases, 75 branches, 26 gates, 30 `dependsOn` entries.
 *
 *   phase   -> `subgraph`. A phase is a nested graph plus exactly two policies
 *              scoped to it -- the gate's retry budget and `maxParallelBranches`.
 *              Flattened, neither has anywhere to attach.
 *   branch  -> `step` inside that nested graph. A branch is an hours-long
 *              external Ralph process; the executor reaches it through the same
 *              `loopService` interface `runWorkflow` already takes as a
 *              parameter, so it is a body, not a node kind.
 *   gate    -> `step`, fed by every branch on its own input port. A `fail`
 *              verdict THROWS, and the enclosing subgraph's retry catches it.
 *              Not a `branch` node: there is no second path to take, only a
 *              failure to propagate.
 *   dependsOn -> ordered `main` edges between subgraph nodes. The orchestrator's
 *              readiness rule is `dependsOn.every(dep => completed.has(dep))`,
 *              which an edge set encoding dependsOn one-for-one reproduces
 *              exactly.
 *
 * Two things deliberately NOT built, each for want of an observation:
 *
 *   - No synthesis step. `synthesis.enabled` is false on all 26 real gates, so
 *     the block is carried verbatim inside `config.gate` and nothing executes
 *     it. Build it when a workflow turns it on.
 *   - No `parallelPhases` handling beyond carrying the field. The host defaults
 *     it to false and takes a sequential loop; the graph expresses dependency,
 *     not schedule, and the executor already runs independent nodes wide.
 *     Recording the difference is the point -- the host's default and this
 *     executor's default are OPPOSITE, and a run must not silently change which
 *     one it obeyed.
 */

import type { Edge, Graph, GraphNode } from '../graph/schema.ts';

export interface HostSynthesis {
  readonly enabled: boolean;
  readonly agent: string | null;
  readonly outputFile: string | null;
}

export interface HostGate {
  readonly id: string;
  readonly evaluator: string;
  readonly criteria: readonly string[];
  /** `retry_branch` on 25 of 26 real gates; `halt` on one. */
  readonly actionOnFail: string;
  readonly maxRetries: number;
  readonly synthesis?: HostSynthesis;
  /**
   * The mechanical precondition, on 5 of 26 real gates -- all in `test.json`,
   * all of the shape `{ "cmd": "node check-branch-output.js ..." }`. Typed rather
   * than `unknown` because `gate-body.ts` reads `.cmd` and a cast at the read
   * site would be a second place the shape is asserted.
   */
  readonly verify?: { readonly cmd?: string } | null;
}

export interface HostBranch {
  readonly id: string;
  readonly name: string;
  readonly agent: string;
  readonly agentPersona: string | null;
  readonly prdFile?: string;
  readonly contextDir?: string;
  readonly maxIterations?: number;
  readonly timeout?: number;
  readonly delay?: number;
  readonly model?: string | null;
  readonly mode?: string;
}

export interface HostPhase {
  readonly id: string;
  readonly name: string;
  readonly dependsOn?: readonly string[] | null;
  readonly branches: readonly HostBranch[];
  readonly gate: HostGate | null;
}

export interface HostWorkflow {
  readonly id: string;
  readonly name: string;
  readonly phases: readonly HostPhase[];
  readonly maxParallelBranches?: number | null;
  readonly parallelPhases?: boolean | null;
  readonly [field: string]: unknown;
}

/** The host's own default when the field is absent (`maxParallelBranches ?? 1`). */
const DEFAULT_CONCURRENCY = 1;

function omit(source: Record<string, unknown>, drop: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !drop.includes(key)));
}

/**
 * The nested graph for one phase.
 *
 * It begins with its own entry `trigger`. That is not decoration: without it
 * every branch would be a node with no inbound edge, which `findUnreachable`
 * correctly calls an orphan -- the exact check that exists to catch dead wiring.
 * n8n reaches the same shape with `executeWorkflowTrigger`, which appears 8
 * times in the n8n corpus.
 */
function compilePhase(phase: HostPhase): Graph {
  const entryId = `${phase.id}-entry`;
  const nodes: GraphNode[] = [
    { id: entryId, kind: 'trigger', label: `${phase.name} starts`, config: { trigger: { kind: 'manual' } } },
  ];
  const edges: Edge[] = [];

  phase.branches.forEach((branch) => {
    nodes.push({
      id: branch.id,
      kind: 'step',
      label: branch.name,
      config: { branch: omit(branch as unknown as Record<string, unknown>, ['id']) },
    });
    edges.push({ from: entryId, to: branch.id, kind: 'main', port: 0, inputPort: 0 });
  });

  if (phase.gate) {
    nodes.push({
      id: phase.gate.id,
      kind: 'step',
      label: `Gate: ${phase.name}`,
      config: { gate: omit(phase.gate as unknown as Record<string, unknown>, ['id']) },
    });
    // Input port carries declaration order. A gate reads every branch's output,
    // and losing that order would silently reshuffle what the evaluator sees.
    phase.branches.forEach((branch, i) => {
      edges.push({ from: branch.id, to: phase.gate!.id, kind: 'main', port: 0, inputPort: i });
    });
  }

  return { id: phase.id, label: phase.name, nodes, edges };
}

export function compileWorkflow(workflow: HostWorkflow): Graph {
  const triggerId = `${workflow.id}-trigger`;
  const concurrency = workflow.maxParallelBranches ?? DEFAULT_CONCURRENCY;

  const nodes: GraphNode[] = [
    {
      id: triggerId,
      kind: 'trigger',
      label: workflow.name,
      config: {
        trigger: { kind: 'manual' },
        workflow: omit(workflow as unknown as Record<string, unknown>, ['phases']),
      },
    },
  ];
  const edges: Edge[] = [];

  for (const phase of workflow.phases) {
    // A halting gate gets no retry budget, and EVERY other value gets one.
    //
    // This reads `!== 'halt'` rather than `=== 'retry_branch'` because that is
    // what the host does: `gate-evaluator.js:503` is the only read of the field
    // anywhere in the supervisor, and it tests `actionOnFail === 'halt'`. The
    // field is effectively a boolean, not an enum. Matching on 'retry_branch'
    // instead -- which this compiler did until 2026-09-08 -- diverges on any
    // other value, and `workflow-generator.js:257` can produce one: it assigns
    // whatever follows `on fail:` in a free-text brief verbatim, so a brief
    // reading "on fail: stop" yields `actionOnFail: 'stop'`, which the host
    // RETRIES and this compiler would have refused to.
    //
    // `|| 0` mirrors `gate-evaluator.js:492`: absent, null and 0 all mean "the
    // first failure halts". And `maxRetries` counts RETRIES, not attempts, so 2
    // yields three gate evaluations -- which is what `retry.max` means here.
    const retry =
      phase.gate && phase.gate.actionOnFail !== 'halt'
        ? { max: phase.gate.maxRetries || 0 }
        : undefined;

    nodes.push({
      id: phase.id,
      kind: 'subgraph',
      label: phase.name,
      graph: compilePhase(phase),
      config: {
        phase: omit(phase as unknown as Record<string, unknown>, ['id', 'branches', 'gate', 'dependsOn']),
        concurrency,
        ...(retry ? { retry } : {}),
      },
    });

    const deps = phase.dependsOn ?? [];
    if (deps.length === 0) {
      edges.push({ from: triggerId, to: phase.id, kind: 'main', port: 0, inputPort: 0 });
    } else {
      deps.forEach((dep, i) => {
        edges.push({ from: dep, to: phase.id, kind: 'main', port: 0, inputPort: i });
      });
    }
  }

  return { id: workflow.id, label: workflow.name, nodes, edges };
}
