import { describe, it, expect } from 'vitest';
import { workflowToFlow, flowToWorkflow, branchModeFile, applyEditorSettings } from './workflow-editor-utils';
import type { Workflow } from './types';

/**
 * These tests guard the ROUND TRIP through the visual editor.
 *
 * `flowToWorkflow` rebuilds every phase/branch/gate from React Flow node data,
 * and `WorkflowsPage#handleSave` PATCHes the result as `phases`, which the
 * server assigns wholesale (`existing.phases = data.phases`). So any field the
 * node data does not carry is DESTROYED on the next editor save -- silently,
 * with no error anywhere. `gate.verify` (the shell-free precondition command
 * run by scripts/supervisor/gate-evaluator.js#runVerifyCommand) and
 * `gate.synthesis.agent` / `gate.synthesis.outputFile` were both lost that way.
 */

function baseWorkflow(): Workflow {
  return {
    id: 'wf-round-trip',
    name: 'Round Trip',
    version: 3,
    createdAt: '2026-08-05T00:00:00.000Z',
    briefPath: 'project-brief.md',
    context: { sharedDir: 'context', skills: ['smart-crawler'] },
    budget: 25,
    budgetAction: 'halt',
    maxParallelBranches: 2,
    parallelPhases: false,
    model: 'anthropic/claude-sonnet-4-5',
    phases: [
      {
        id: 'phase-1',
        name: 'Research',
        dependsOn: [],
        branches: [
          {
            id: 'branch-1a',
            name: 'Market scan',
            agent: 'pi',
            agentPersona: 'AGENTS/research-analyst.md',
            prdFile: 'phase-1/branch-1a/PRD.md',
            contextDir: 'phase-1/branch-1a/context',
            maxIterations: 12,
            timeout: 1_800_000,
            delay: 4000,
            model: 'anthropic/claude-opus-4-5',
          },
        ],
        gate: {
          id: 'gate-1',
          evaluator: 'pi',
          criteria: ['Every claim carries a source URL'],
          actionOnFail: 'retry_branch',
          maxRetries: 2,
          synthesis: {
            enabled: true,
            agent: 'AGENTS/fact-checker.md',
            outputFile: 'phase-1/synthesis.md',
          },
          verify: { cmd: 'node scripts/check-sources.js' },
        },
      },
      {
        id: 'phase-2',
        name: 'Write',
        dependsOn: ['phase-1'],
        branches: [
          {
            id: 'branch-2a',
            name: 'Draft',
            agent: 'claude',
            agentPersona: null,
            prdFile: 'phase-2/branch-2a/PRD.md',
            contextDir: 'phase-2/branch-2a/context',
            maxIterations: 8,
            timeout: 900_000,
            delay: 0,
            model: null,
          },
        ],
        gate: null,
      },
    ],
  };
}

/** The full editor round trip, with an unrelated edit in between. */
function roundTrip(wf: Workflow, edit?: (nodes: ReturnType<typeof workflowToFlow>['nodes']) => void): Workflow {
  const { nodes, edges } = workflowToFlow(wf, null);
  edit?.(nodes);
  return flowToWorkflow(nodes, edges, wf);
}

describe('workflow editor round trip', () => {
  it('preserves gate.verify through an unrelated edit', () => {
    const wf = baseWorkflow();
    const out = roundTrip(wf, nodes => {
      // Rename a phase -- nothing to do with the gate.
      const phaseNode = nodes.find(n => n.id === 'phase-phase-1')!;
      phaseNode.data = { ...phaseNode.data, label: 'Research (renamed)' };
    });

    const gate = out.phases.find(p => p.id === 'phase-1')!.gate!;
    expect(gate.verify).toEqual({ cmd: 'node scripts/check-sources.js' });
    // and the unrelated edit did land
    expect(out.phases.find(p => p.id === 'phase-1')!.name).toBe('Research (renamed)');
  });

  it('preserves gate.synthesis.agent and outputFile', () => {
    const out = roundTrip(baseWorkflow());
    const gate = out.phases.find(p => p.id === 'phase-1')!.gate!;
    expect(gate.synthesis).toEqual({
      enabled: true,
      agent: 'AGENTS/fact-checker.md',
      outputFile: 'phase-1/synthesis.md',
    });
  });

  it('preserves every gate identity field', () => {
    const out = roundTrip(baseWorkflow());
    const gate = out.phases.find(p => p.id === 'phase-1')!.gate!;
    expect(gate).toEqual(baseWorkflow().phases[0].gate);
  });

  it('preserves every branch identity field', () => {
    const out = roundTrip(baseWorkflow());
    expect(out.phases[0].branches[0]).toEqual(baseWorkflow().phases[0].branches[0]);
    expect(out.phases[1].branches[0]).toEqual(baseWorkflow().phases[1].branches[0]);
  });

  it('preserves phase identity and dependsOn', () => {
    const out = roundTrip(baseWorkflow());
    expect(out.phases.map(p => ({ id: p.id, name: p.name, dependsOn: p.dependsOn })))
      .toEqual([
        { id: 'phase-1', name: 'Research', dependsOn: [] },
        { id: 'phase-2', name: 'Write', dependsOn: ['phase-1'] },
      ]);
  });

  it('leaves verify absent when the authored gate has none', () => {
    const wf = baseWorkflow();
    delete wf.phases[0].gate!.verify;
    const out = roundTrip(wf);
    const gate = out.phases[0].gate!;
    // Absent or explicitly null -- but never an empty command, which the server
    // would run and treat as a failed verifier.
    expect(gate.verify ?? null).toBeNull();
    expect(gate.verify).not.toEqual({ cmd: '' });
  });

  it('clears verify when the user empties the field, never emitting an empty cmd', () => {
    const wf = baseWorkflow();
    const out = roundTrip(wf, nodes => {
      const gateNode = nodes.find(n => n.id === 'gate-gate-1')!;
      gateNode.data = { ...gateNode.data, verifyCmd: '   ' };
    });
    const gate = out.phases[0].gate!;
    expect(gate.verify ?? null).toBeNull();
  });

  it('accepts a newly typed verify command', () => {
    const wf = baseWorkflow();
    delete wf.phases[0].gate!.verify;
    const out = roundTrip(wf, nodes => {
      const gateNode = nodes.find(n => n.id === 'gate-gate-1')!;
      gateNode.data = { ...gateNode.data, verifyCmd: 'npm test' };
    });
    expect(out.phases[0].gate!.verify).toEqual({ cmd: 'npm test' });
  });

  it('survives two consecutive round trips (idempotent)', () => {
    const wf = baseWorkflow();
    const once = roundTrip(wf);
    const twice = roundTrip(once);
    expect(twice.phases).toEqual(once.phases);
    expect(twice.phases[0].gate!.verify).toEqual({ cmd: 'node scripts/check-sources.js' });
  });
});

/**
 * `branch.mode` selects the Ralph loop mode (prd | goal | evolve | gan). ABSENT
 * MEANS PRD: every workflow authored before the field existed must keep behaving
 * exactly as it did, and must not have a `mode` key written into it on the first
 * editor save. So the round trip carries an authored mode verbatim and omits the
 * key for prd/unset -- it never "normalises" an existing file.
 */
describe('workflow editor round trip -- branch mode', () => {
  it('preserves an authored goal mode through an unrelated edit', () => {
    const wf = baseWorkflow();
    wf.phases[0].branches[0].mode = 'goal';
    const out = roundTrip(wf, nodes => {
      const phaseNode = nodes.find(n => n.id === 'phase-phase-1')!;
      phaseNode.data = { ...phaseNode.data, label: 'Research (renamed)' };
    });

    expect(out.phases[0].branches[0].mode).toBe('goal');
    expect(out.phases[0].name).toBe('Research (renamed)');
  });

  it.each(['goal', 'evolve', 'gan'] as const)('preserves an authored %s mode', mode => {
    const wf = baseWorkflow();
    wf.phases[1].branches[0].mode = mode;
    const out = roundTrip(wf);
    expect(out.phases[1].branches[0].mode).toBe(mode);
  });

  it('leaves mode ABSENT when the authored branch has none', () => {
    // The case that protects every workflow already on disk.
    const out = roundTrip(baseWorkflow());
    for (const phase of out.phases) {
      for (const branch of phase.branches) {
        expect(Object.keys(branch)).not.toContain('mode');
      }
    }
  });

  it('omits the key when the mode is prd, rather than writing mode: prd', () => {
    const wf = baseWorkflow();
    wf.phases[0].branches[0].mode = 'goal';
    const out = roundTrip(wf, nodes => {
      // The user picks PRD back in the properties panel.
      const branchNode = nodes.find(n => n.id === 'branch-branch-1a')!;
      branchNode.data = { ...branchNode.data, mode: 'prd' };
    });
    expect(Object.keys(out.phases[0].branches[0])).not.toContain('mode');
  });

  it('accepts a newly picked mode on a branch that had none', () => {
    const out = roundTrip(baseWorkflow(), nodes => {
      const branchNode = nodes.find(n => n.id === 'branch-branch-1a')!;
      branchNode.data = { ...branchNode.data, mode: 'evolve' };
    });
    expect(out.phases[0].branches[0].mode).toBe('evolve');
    // The sibling branch, untouched, still emits no key.
    expect(Object.keys(out.phases[1].branches[0])).not.toContain('mode');
  });

  it('surfaces an authored mode as node data, defaulting to prd', () => {
    const wf = baseWorkflow();
    wf.phases[0].branches[0].mode = 'gan';
    const { nodes } = workflowToFlow(wf, null);
    expect((nodes.find(n => n.id === 'branch-branch-1a')!.data as { mode: string }).mode).toBe('gan');
    expect((nodes.find(n => n.id === 'branch-branch-2a')!.data as { mode: string }).mode).toBe('prd');
  });

  it('survives two consecutive round trips with a mode set', () => {
    const wf = baseWorkflow();
    wf.phases[0].branches[0].mode = 'evolve';
    const once = roundTrip(wf);
    const twice = roundTrip(once);
    expect(twice.phases).toEqual(once.phases);
    expect(twice.phases[0].branches[0].mode).toBe('evolve');
  });
});

describe('branchModeFile', () => {
  it('names the per-mode file the branch will need', () => {
    expect(branchModeFile('branch-1a', 'goal')).toBe('branches/branch-1a/goal.md');
    expect(branchModeFile('branch-1a', 'evolve')).toBe('branches/branch-1a/evolve.md');
    expect(branchModeFile('branch-1a', 'prd')).toBe('branches/branch-1a/prd.md');
    // GAN drives stories out of the PRD, same as prd mode.
    expect(branchModeFile('branch-1a', 'gan')).toBe('branches/branch-1a/prd.md');
  });
});

// ---------------------------------------------------------------------------
// Editor-level workflow settings (2026-08-06)
//
// The editor had TWO save paths. `handleSave` set both maxParallelBranches and
// parallelPhases; the Ctrl+S handler set only the first. Since flowToWorkflow
// returns {...baseWorkflow, phases}, parallelPhases came through from the STORED
// workflow -- so toggling the checkbox and pressing Ctrl+S silently discarded
// the choice and re-saved the old value. One shared function, so they cannot
// disagree again.
// ---------------------------------------------------------------------------

describe('applyEditorSettings', () => {
  const base = { id: 'w', name: 'W', folder: 'w', phases: [] } as unknown as Workflow;

  it('applies both settings', () => {
    const out = applyEditorSettings(base, { maxParallelBranches: 3, parallelPhases: true });
    expect(out.maxParallelBranches).toBe(3);
    expect(out.parallelPhases).toBe(true);
  });

  it('writes parallelPhases FALSE explicitly rather than leaving it absent', () => {
    // "unset" and "the author chose serial" must not collapse into one state.
    const out = applyEditorSettings(base, { maxParallelBranches: 1, parallelPhases: false });
    expect(out.parallelPhases).toBe(false);
    expect('parallelPhases' in out).toBe(true);
  });

  it('does not overwrite a stored parallelPhases with the wrong value', () => {
    // The exact Ctrl+S bug: stored true, user toggled to false, save must land false.
    const stored = { ...base, parallelPhases: true } as Workflow;
    const out = applyEditorSettings(stored, { maxParallelBranches: undefined, parallelPhases: false });
    expect(out.parallelPhases).toBe(false);
  });

  it('leaves maxParallelBranches undefined when the field is blank', () => {
    // The server PATCH skips undefined, which is how "no limit / unchanged" is
    // expressed. Coercing it to a number here would invent a cap.
    const out = applyEditorSettings(base, { maxParallelBranches: undefined, parallelPhases: false });
    expect(out.maxParallelBranches).toBeUndefined();
  });

  it('preserves everything else on the workflow', () => {
    const stored = { ...base, name: 'Keep me', version: 7 } as Workflow;
    const out = applyEditorSettings(stored, { maxParallelBranches: 2, parallelPhases: true });
    expect(out.name).toBe('Keep me');
    expect(out.version).toBe(7);
  });

  // -------------------------------------------------------------------------
  // engine -- NOT a setting any more
  //
  // There is ONE engine. `updateWorkflow` answers any `engine` that is not
  // 'graph' with a 410, and every workflow on disk has the field ABSENT -- so
  // the editor's `workflow.engine ?? 'legacy'` default made Save fail on all
  // seven live workflows. The fix is not a better default: a client that cannot
  // name an engine cannot name a refused one, so the field left this bag with
  // the second engine.
  // -------------------------------------------------------------------------

  it('never introduces an engine the server would refuse', () => {
    const out = applyEditorSettings(base, { maxParallelBranches: 1, parallelPhases: false });
    expect('engine' in out).toBe(false);
  });

  it('leaves a stored engine exactly as it found it', () => {
    // The server is the only writer now. Passing the stored value straight
    // through is what makes a save on a graph workflow a no-op for this field.
    const stored = { ...base, engine: 'graph' } as Workflow;
    const out = applyEditorSettings(stored, { maxParallelBranches: 1, parallelPhases: false });
    expect(out.engine).toBe('graph');
  });
});

// ---------------------------------------------------------------------------
// The engine survives the graph round trip.
//
// `flowToWorkflow` returns `{...baseWorkflow, phases, version}`, so a
// workflow-level field comes through untouched -- but that is a property of the
// current implementation, not a guarantee anyone wrote down. The editor no
// longer sends `engine` at all, so this now guards the OTHER direction: a change
// to that spread must not start MANUFACTURING a value for a field the client is
// supposed to leave entirely to the server.
// ---------------------------------------------------------------------------

describe('engine through the editor round trip', () => {
  it('a graph workflow is still a graph workflow after an unrelated edit', () => {
    const wf = { ...baseWorkflow(), engine: 'graph' } as Workflow;
    const out = roundTrip(wf, nodes => {
      const phaseNode = nodes.find(n => n.id === 'phase-phase-1')!;
      phaseNode.data = { ...phaseNode.data, label: 'Research (renamed)' };
    });
    expect(out.engine).toBe('graph');
  });
});

// ---------------------------------------------------------------------------
// Layout: a phase is a BOX around its branches (2026-10-18)
//
// React Flow places a child RELATIVE to its parent. The old default layout fed
// it whole-canvas dagre coordinates, so on the lecture workflow a phase's four
// branches landed ~3,000px below it -- measured in a browser. These pin the
// fix: children inside their phase's box, whatever the saved file says.
// ---------------------------------------------------------------------------

function threeBranches(): Workflow {
  const wf = baseWorkflow();
  const b = wf.phases[1].branches[0];
  wf.phases[1].branches = [b, { ...b, id: 'branch-2b', name: 'Edit' }, { ...b, id: 'branch-2c', name: 'Proof' }];
  return wf;
}

/** Every child of a phase lies within the phase's own width and height. */
function childrenInside(nodes: ReturnType<typeof workflowToFlow>['nodes']) {
  const bad: string[] = [];
  for (const child of nodes.filter((n) => n.parentId)) {
    const parent = nodes.find((n) => n.id === child.parentId)!;
    const { x, y } = child.position;
    if (x < 0 || y < 0 || x >= (parent.width ?? 0) || y >= (parent.height ?? 0)) bad.push(child.id);
  }
  return bad;
}

describe('workflow editor layout', () => {
  it('with nothing saved, every branch sits INSIDE its phase, and the phase has a size', () => {
    const { nodes } = workflowToFlow(threeBranches(), null);
    for (const phase of nodes.filter((n) => n.type === 'phase')) {
      expect(phase.width, phase.id).toBeGreaterThan(0);
      expect(phase.height, phase.id).toBeGreaterThan(0);
    }
    expect(childrenInside(nodes)).toEqual([]);
  });

  it('with nothing saved, phase 2 comes after phase 1 and its gate, and branches do not overlap', () => {
    const { nodes } = workflowToFlow(threeBranches(), null);
    const at = (id: string) => nodes.find((n) => n.id === id)!.position;
    expect(at('gate-gate-1').y).toBeGreaterThan(at('phase-phase-1').y);
    expect(at('phase-phase-2').y).toBeGreaterThan(at('gate-gate-1').y);
    const xs = ['branch-branch-2a', 'branch-branch-2b', 'branch-branch-2c'].map((id) => at(id).x);
    expect(new Set(xs).size).toBe(3);
  });

  it('with nothing saved, each gate sits after ITS OWN phase -- no two gates share a place', () => {
    const wf = threeBranches();
    wf.phases[1].gate = { ...wf.phases[0].gate!, id: 'gate-2' };
    const { nodes } = workflowToFlow(wf, null);
    const at = (id: string) => nodes.find((n) => n.id === id)!.position;
    expect(at('gate-gate-1')).not.toEqual(at('gate-gate-2'));
    expect(at('gate-gate-1').y).toBeLessThan(at('phase-phase-2').y);
    expect(at('gate-gate-2').y).toBeGreaterThan(at('phase-phase-2').y);
  });

  it('draws no edge from a phase to its own branch -- the box says that already', () => {
    const { nodes, edges } = workflowToFlow(threeBranches(), null);
    const parentOf = new Map(nodes.map((n) => [n.id, n.parentId]));
    expect(edges.filter((e) => parentOf.get(e.target) === e.source)).toEqual([]);
    // Branch -> gate and the phase dependency are still drawn.
    expect(edges.some((e) => e.source === 'branch-branch-1a' && e.target === 'gate-gate-1')).toBe(true);
    expect(edges.some((e) => e.source === 'gate-gate-1' && e.target === 'phase-phase-2')).toBe(true);
  });

  it('a Tidy-saved layout is used as is: positions and phase sizes', () => {
    const { nodes } = workflowToFlow(threeBranches(), null, undefined, {
      positions: { 'phase-phase-2': { x: 500, y: 40 }, 'branch-branch-2a': { x: 16, y: 60 } },
      sizes: { 'phase-phase-2': { width: 640, height: 210 } },
      direction: 'RIGHT',
    });
    const phase = nodes.find((n) => n.id === 'phase-phase-2')!;
    expect(phase.position).toEqual({ x: 500, y: 40 });
    expect([phase.width, phase.height]).toEqual([640, 210]);
    expect(nodes.find((n) => n.id === 'branch-branch-2a')!.position).toEqual({ x: 16, y: 60 });
  });

  it('an OLDER file (positions only) still gets boxes that enclose the saved children', () => {
    // The shape the lecture workflow's file has: a branch saved far from its phase origin.
    const { nodes } = workflowToFlow(threeBranches(), null, undefined, {
      positions: { 'branch-branch-2a': { x: 955, y: 880 } },
    });
    expect(childrenInside(nodes)).toEqual([]);
  });
});
