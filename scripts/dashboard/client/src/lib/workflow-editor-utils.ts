import dagre from '@dagrejs/dagre';
import type { Node, Edge } from '@xyflow/react';
import type { Workflow, WorkflowPhase, WorkflowBranch, WorkflowBranchMode, WorkflowGate, WorkflowState, PhaseState, WorkflowBranchDetail } from './types';

// ---------------------------------------------------------------------------
// Node types used in the React Flow canvas
// ---------------------------------------------------------------------------

export type PhaseNodeData = {
  label: string;
  phaseId: string;
  dependsOn: string[];
  status?: string;
  branchesComplete?: number;
  branchesTotal?: number;
  gateStatus?: string;
};

/**
 * Every authored branch field must appear here, for the same reason as
 * `GateNodeData` below: `flowToWorkflow` rebuilds each branch from this object
 * alone, so a field missing from it is silently DESTROYED on the next editor
 * save. `mode` is guarded by src/lib/workflow-editor-utils.test.ts.
 */
export type BranchNodeData = {
  label: string;
  branchId: string;
  phaseId: string;
  agent: string;
  agentPersona: string | null;
  maxIterations: number;
  timeout: number;
  delay: number;
  prdFile: string;
  contextDir: string;
  /**
   * Always concrete here (an absent authored mode reads as 'prd'), so the panel
   * and the node have one value to render. `flowToWorkflow` writes the key back
   * out ONLY when it is not 'prd'.
   */
  mode: WorkflowBranchMode;
  model?: string | null;
  status?: string;
  storiesDone?: number;
  storiesTotal?: number;
  startedAt?: string | null;
  currentIteration?: number;
};

/**
 * Every authored gate field must appear here. `flowToWorkflow` rebuilds the gate
 * from this object alone and `WorkflowsPage#handleSave` PATCHes the result as
 * `phases`, which the server assigns wholesale -- so a field missing from this
 * type is silently DESTROYED on the next editor save. That is exactly how
 * `gate.verify` and `synthesis.agent` / `synthesis.outputFile` were being lost.
 * See src/lib/workflow-editor-utils.test.ts, which guards the round trip.
 */
export type GateNodeData = {
  label: string;
  gateId: string;
  phaseId: string;
  evaluator: string;
  criteria: string[];
  actionOnFail: string;
  maxRetries: number;
  synthesisEnabled: boolean;
  synthesisAgent: string | null;
  synthesisOutputFile: string | null;
  /** The gate.verify.cmd precondition, or null for "no verifier". */
  verifyCmd: string | null;
  status?: string;
  retries?: number;
  attempts?: Array<{ verdict: string; reasoning: string }>;
};

export type AddBranchNodeData = {
  phaseId: string;
};

// ---------------------------------------------------------------------------
// Convert workflow.json -> React Flow nodes + edges
// ---------------------------------------------------------------------------

/**
 * What `workflow-layout.json` holds. `sizes` (each phase box) and `direction`
 * are written by a Tidy since 2026-10-18; older files carry positions only.
 * A branch's position is RELATIVE to its phase, as React Flow places children.
 */
export interface SavedWorkflowLayout {
  positions?: Record<string, { x: number; y: number }>;
  sizes?: Record<string, { width: number; height: number }>;
  direction?: 'DOWN' | 'RIGHT';
}

/**
 * The phase box's frame, shared with the editor's Tidy so both lay a phase out
 * the same way: room for the header on top, a margin round the branches, and
 * the 300px the header needs.
 */
export const PHASE_BOX = { top: 64, side: 16, minWidth: 300 } as const;

/** Approximate rendered sizes, for the layout used before anything is measured. */
const BRANCH_SIZE = { width: 180, height: 120 };
const ADD_BRANCH_SIZE = 32;
const GATE_SIZE = { width: 120, height: 90 };
const GAP = 24;

/** Where the i-th child of a phase goes when nothing is saved: one row under the header. */
const childSlot = (i: number) => ({ x: PHASE_BOX.side + i * (BRANCH_SIZE.width + GAP), y: PHASE_BOX.top });

export function workflowToFlow(
  workflow: Workflow,
  state?: WorkflowState | null,
  branchDetails?: WorkflowBranchDetail[],
  saved?: SavedWorkflowLayout,
): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = [];
  const edges: Edge[] = [];

  // TOP-LEVEL ONLY: phases (sized for their row of branches) and gates. A branch
  // is never in this graph -- its place is inside its phase, set below.
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'TB', nodesep: 40, ranksep: 60 });
  g.setDefaultEdgeLabel(() => ({}));

  for (let pi = 0; pi < workflow.phases.length; pi++) {
    const phase = workflow.phases[pi];
    const ps: PhaseState | undefined = state?.phases[phase.id];

    // Phase container node
    const phaseNodeId = `phase-${phase.id}`;
    const branchesComplete = ps
      ? Object.values(ps.branches).filter((b: { status: string }) => b.status === 'complete').length
      : 0;
    nodes.push({
      id: phaseNodeId,
      type: 'phase',
      position: { x: 0, y: 0 },
      data: {
        label: phase.name,
        phaseId: phase.id,
        dependsOn: phase.dependsOn,
        status: ps?.status,
        branchesComplete,
        branchesTotal: phase.branches.length,
        gateStatus: ps?.gate?.status,
      } satisfies PhaseNodeData,
    });
    g.setNode(phaseNodeId, {
      width: Math.max(PHASE_BOX.minWidth, childSlot(phase.branches.length).x + ADD_BRANCH_SIZE + PHASE_BOX.side),
      height: PHASE_BOX.top + BRANCH_SIZE.height + PHASE_BOX.side,
    });

    // Branch nodes
    for (let bi = 0; bi < phase.branches.length; bi++) {
      const branch = phase.branches[bi];
      const bs = ps?.branches[branch.id];
      const branchNodeId = `branch-${branch.id}`;

      const detail = branchDetails?.find(bd => bd.id === branch.id);
      nodes.push({
        id: branchNodeId,
        type: 'branch',
        position: childSlot(bi),
        parentId: phaseNodeId,
        // Dragging a branch to the box's edge grows the box instead of escaping it.
        expandParent: true,
        data: {
          label: branch.name,
          branchId: branch.id,
          phaseId: phase.id,
          agent: branch.agent,
          agentPersona: branch.agentPersona,
          maxIterations: branch.maxIterations,
          timeout: branch.timeout,
          delay: branch.delay,
          prdFile: branch.prdFile,
          contextDir: branch.contextDir,
          mode: branch.mode ?? 'prd',
          model: branch.model || null,
          status: bs?.status,
          storiesDone: detail?.loop?.storiesDone,
          storiesTotal: detail?.loop?.storiesTotal,
          startedAt: bs?.startedAt,
          currentIteration: detail?.loop?.currentIteration ?? detail?.loop?.storiesDone,
        } satisfies BranchNodeData,
      });
    }

    // Add-branch placeholder
    nodes.push({
      id: `add-branch-${phase.id}`,
      type: 'addBranch',
      position: { x: childSlot(phase.branches.length).x, y: PHASE_BOX.top + (BRANCH_SIZE.height - ADD_BRANCH_SIZE) / 2 },
      parentId: phaseNodeId,
      expandParent: true,
      data: { phaseId: phase.id } satisfies AddBranchNodeData,
    });

    // Gate node
    if (phase.gate) {
      const gateNodeId = `gate-${phase.gate.id}`;
      nodes.push({
        id: gateNodeId,
        type: 'gate',
        position: { x: 0, y: 0 },
        data: {
          label: phase.gate.id,
          gateId: phase.gate.id,
          phaseId: phase.id,
          evaluator: phase.gate.evaluator,
          criteria: phase.gate.criteria,
          actionOnFail: phase.gate.actionOnFail,
          maxRetries: phase.gate.maxRetries,
          synthesisEnabled: phase.gate.synthesis?.enabled || false,
          synthesisAgent: phase.gate.synthesis?.agent ?? null,
          synthesisOutputFile: phase.gate.synthesis?.outputFile ?? null,
          verifyCmd: phase.gate.verify?.cmd ?? null,
          status: ps?.gate?.status,
          retries: ps?.gate?.retries,
          attempts: ps?.gate?.attempts?.map(a => ({ verdict: a.verdict, reasoning: a.reasoning })),
        } satisfies GateNodeData,
      });
      // A FRESH object per gate: dagre writes x and y into the label it is given,
      // so a shared one put every gate on the last gate's spot.
      g.setNode(gateNodeId, { ...GATE_SIZE });
      // Ranked as phase -> gate; DRAWN as each branch -> gate.
      g.setEdge(phaseNodeId, gateNodeId);
      for (const branch of phase.branches) {
        edges.push({ id: `e-branch-${branch.id}-${gateNodeId}`, source: `branch-${branch.id}`, target: gateNodeId });
      }
    }

    // Inter-phase edges -- from dependsOn, not array index
    for (const depId of (phase.dependsOn || [])) {
      const depPhase = workflow.phases.find(p => p.id === depId);
      if (!depPhase) continue;
      const sourceId = depPhase.gate
        ? `gate-${depPhase.gate.id}`
        : `phase-${depPhase.id}`;
      const edgeId = `e-${sourceId}-${phaseNodeId}`;
      edges.push({
        id: edgeId,
        source: sourceId,
        target: phaseNodeId,
        animated: ps?.status === 'running',
        data: { kind: 'dependency' },
      });
      g.setEdge(sourceId, phaseNodeId);
    }
  }

  dagre.layout(g);

  for (const node of nodes) {
    const pos = saved?.positions?.[node.id];
    if (pos) {
      node.position = pos;
    } else if (!node.parentId) {
      const d = g.node(node.id);
      if (d) node.position = { x: d.x - d.width / 2, y: d.y - d.height / 2 };
    }
  }

  // EVERY PHASE IS A BOX THAT ENCLOSES ITS CHILDREN. A Tidy saved its size; an
  // older file saved positions only, so the box is grown to whatever its saved
  // children reach -- a child outside its parent's box is the bug this replaces.
  for (const phase of nodes.filter((n) => n.type === 'phase')) {
    const d = g.node(phase.id);
    let width = d.width;
    let height = d.height;
    for (const child of nodes.filter((n) => n.parentId === phase.id)) {
      const size = child.type === 'addBranch' ? { width: ADD_BRANCH_SIZE, height: ADD_BRANCH_SIZE } : BRANCH_SIZE;
      width = Math.max(width, child.position.x + size.width + PHASE_BOX.side);
      height = Math.max(height, child.position.y + size.height + PHASE_BOX.side);
    }
    const tidied = saved?.sizes?.[phase.id];
    phase.width = tidied?.width ?? width;
    phase.height = tidied?.height ?? height;
  }

  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// Convert React Flow nodes -> workflow.json phases
// ---------------------------------------------------------------------------

export function flowToWorkflow(
  nodes: Node[],
  edges: Edge[],
  baseWorkflow: Workflow,
): Workflow {
  const phaseNodes = nodes.filter(n => n.type === 'phase');
  const branchNodes = nodes.filter(n => n.type === 'branch');
  const gateNodes = nodes.filter(n => n.type === 'gate');

  // Build a set of phase/gate node IDs for identifying inter-phase edges
  const phaseNodeIds = new Set(phaseNodes.map(n => n.id));
  const gateNodeIds = new Set(gateNodes.map(n => n.id));
  const interPhaseTargets = new Set([...phaseNodeIds]);

  // Identify dependency edges: either tagged with data.kind='dependency'
  // or connecting phase/gate -> phase nodes
  const depEdges = edges.filter(e => {
    if (e.data?.kind === 'dependency') return true;
    // Fallback: source is phase or gate node, target is phase node
    const srcIsPhaseOrGate = phaseNodeIds.has(e.source) || gateNodeIds.has(e.source);
    const tgtIsPhase = interPhaseTargets.has(e.target);
    return srcIsPhaseOrGate && tgtIsPhase;
  });

  const phases: WorkflowPhase[] = [];

  for (const pn of phaseNodes) {
    const data = pn.data as PhaseNodeData;
    const phaseBranches = branchNodes.filter(bn => (bn.data as BranchNodeData).phaseId === data.phaseId);
    const phaseGate = gateNodes.find(gn => (gn.data as GateNodeData).phaseId === data.phaseId);

    // Derive dependsOn from edges targeting this phase node
    const deps = depEdges
      .filter(e => e.target === pn.id)
      .map(e => {
        const sourceNode = nodes.find(n => n.id === e.source);
        if (sourceNode?.type === 'gate') {
          return (sourceNode.data as GateNodeData).phaseId;
        }
        if (sourceNode?.type === 'phase') {
          return (sourceNode.data as PhaseNodeData).phaseId;
        }
        return null;
      })
      .filter((id): id is string => id !== null);

    // Deduplicate
    const uniqueDeps = [...new Set(deps)];

    const branches: WorkflowBranch[] = phaseBranches.map(bn => {
      const bd = bn.data as BranchNodeData;
      return {
        id: bd.branchId,
        name: bd.label,
        agent: bd.agent,
        agentPersona: bd.agentPersona,
        prdFile: bd.prdFile,
        contextDir: bd.contextDir,
        maxIterations: bd.maxIterations,
        timeout: bd.timeout,
        delay: bd.delay,
        model: bd.model || null,
        // 'prd' is the default, so the key is OMITTED for it rather than
        // written -- otherwise the first save of any pre-existing workflow
        // would stamp `mode: 'prd'` into every branch on disk for no reason.
        ...(bd.mode && bd.mode !== 'prd' ? { mode: bd.mode } : {}),
      };
    });

    let gate: WorkflowGate | null = null;
    if (phaseGate) {
      const gd = phaseGate.data as GateNodeData;
      // An empty command must never reach the server: gate-evaluator.js would run
      // it and treat the nonzero exit as a failed verifier. So the key is omitted
      // entirely rather than written as { cmd: '' }.
      const verifyCmd = (gd.verifyCmd ?? '').trim();
      gate = {
        id: gd.gateId,
        evaluator: gd.evaluator,
        criteria: gd.criteria,
        actionOnFail: gd.actionOnFail as 'retry_branch' | 'halt',
        maxRetries: gd.maxRetries,
        synthesis: {
          enabled: gd.synthesisEnabled,
          agent: gd.synthesisAgent ?? null,
          outputFile: gd.synthesisOutputFile ?? null,
        },
        ...(verifyCmd ? { verify: { cmd: verifyCmd } } : {}),
      };
    }

    phases.push({
      id: data.phaseId,
      name: data.label,
      dependsOn: uniqueDeps,
      branches,
      gate,
    });
  }

  return {
    ...baseWorkflow,
    phases,
    version: (baseWorkflow.version || 0) + 1,
  };
}

// ---------------------------------------------------------------------------
// Editor-level (whole-workflow) settings
// ---------------------------------------------------------------------------

/**
 * Editor controls that belong to the WORKFLOW rather than to any node, and so
 * are not carried by `flowToWorkflow`.
 *
 * `flowToWorkflow` returns `{...baseWorkflow, phases, version}`, which means
 * these two come through from the STORED workflow unless a caller overwrites
 * them. Applying them in one shared place is the point: the editor had two save
 * paths, and the Ctrl+S one set `maxParallelBranches` and forgot
 * `parallelPhases` -- so toggling the checkbox and pressing Ctrl+S silently
 * re-saved the old value and discarded the choice.
 */
export interface EditorWorkflowSettings {
  /** undefined = leave whatever is stored (the server PATCH skips undefined). */
  maxParallelBranches: number | undefined;
  parallelPhases: boolean;
}

export function applyEditorSettings(wf: Workflow, settings: EditorWorkflowSettings): Workflow {
  return {
    ...wf,
    maxParallelBranches: settings.maxParallelBranches,
    // Written EXPLICITLY, including false: "unset" and "the author chose serial"
    // must not collapse into the same thing on disk.
    parallelPhases: settings.parallelPhases,
    // `engine` is deliberately NOT here. There is one engine, `updateWorkflow`
    // refuses anything but 'graph' with a 410, and every workflow on disk has
    // the field absent -- so the editor naming an engine could only ever name a
    // refused one. The stored value rides through on the spread untouched.
  };
}

// ---------------------------------------------------------------------------
// Branch loop modes
// ---------------------------------------------------------------------------

/** The four Ralph loop modes, in the order the picker offers them. */
export const BRANCH_MODES: ReadonlyArray<{ value: WorkflowBranchMode; label: string; help: string }> = [
  { value: 'prd', label: 'PRD (stories)', help: 'Story checkboxes in a PRD; done when every box is ticked.' },
  { value: 'goal', label: 'Goal', help: 'Open-ended; done when the success criteria are met.' },
  { value: 'evolve', label: 'Evolve', help: 'Optimise a metric, auto-reverting any regression.' },
  { value: 'gan', label: 'GAN (critic)', help: 'Stories plus an adversarial critic that must be satisfied.' },
];

/**
 * The file a branch in this mode reads its work from. Goal and Evolve each own a
 * file of their own; GAN drives stories out of the PRD, same as prd mode.
 */
export function branchModeFile(branchId: string, mode: WorkflowBranchMode): string {
  const name = mode === 'goal' ? 'goal.md' : mode === 'evolve' ? 'evolve.md' : 'prd.md';
  return `branches/${branchId}/${name}`;
}

// ---------------------------------------------------------------------------
// Status colors
// ---------------------------------------------------------------------------

export const STATUS_COLORS: Record<string, string> = {
  pending: 'gray',
  running: 'blue',
  complete: 'green',
  completed: 'green',
  failed: 'red',
  halted: 'red',
  passed: 'green',
  // A gate whose evaluator could not be run or read. NOT red: no verdict exists,
  // so nothing has been judged bad. See lib/workflow-halt.ts.
  error: 'amber',
  paused: 'amber',
  evaluating: 'amber',
  gate_evaluating: 'amber',
  idle: 'gray',
};

export function statusColor(status?: string): string {
  return STATUS_COLORS[status || 'pending'] || 'gray';
}
