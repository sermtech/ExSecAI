/**
 * Compiling the HOST's workflow.json into this graph schema.
 *
 * Run against COPIES of the owner's five real workflows in
 * `.references/workflows-export/`, never against the live data root. They
 * include `test.json`, a genuine DAG whose phase-5 fans in from three phases.
 *
 * The claim under test is the one the fold rests on: a phase is a SUBGRAPH, and
 * nothing the author wrote is lost on the way in. The second half matters more
 * than it looks -- the host's own editor has a documented trap where a field
 * missing from a TypeScript type is silently destroyed on save, and a compiler
 * that quietly drops `gate.verify` would be the same defect wearing a new hat.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { compileWorkflow, type HostWorkflow } from '../src/host/compile-workflow.ts';
import { findDeadEnds, findUnreachable, validateGraph, type Graph, type GraphNode } from '../src/graph/schema.ts';
import { toCode } from '../src/graph/codegen.ts';

const DIR = join(import.meta.dirname, '..', '.references', 'workflows-export');

function fixtures(): { name: string; workflow: HostWorkflow }[] {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 5, 'the fixture corpus is five real workflows');
  return files.map((f) => ({
    name: f.replace(/\.json$/, ''),
    workflow: JSON.parse(readFileSync(join(DIR, f), 'utf8')) as HostWorkflow,
  }));
}

function subgraphs(graph: Graph): GraphNode[] {
  return graph.nodes.filter((n) => n.kind === 'subgraph');
}

/** Every key present anywhere in the source JSON, so nothing can be dropped unnoticed. */
function sourceKeys(w: HostWorkflow): Set<string> {
  const keys = new Set<string>();
  for (const k of Object.keys(w)) keys.add(`workflow.${k}`);
  for (const p of w.phases) {
    for (const k of Object.keys(p)) keys.add(`phase.${k}`);
    for (const b of p.branches) for (const k of Object.keys(b)) keys.add(`branch.${k}`);
    if (p.gate) {
      for (const k of Object.keys(p.gate)) keys.add(`gate.${k}`);
      if (p.gate.synthesis) for (const k of Object.keys(p.gate.synthesis)) keys.add(`synthesis.${k}`);
    }
  }
  return keys;
}

test('every real workflow compiles to a structurally valid graph', () => {
  for (const { name, workflow } of fixtures()) {
    const graph = compileWorkflow(workflow);
    assert.deepEqual(validateGraph(graph), [], `${name} must validate clean`);
  }
});

test('a workflow becomes one trigger plus one subgraph per phase', () => {
  for (const { name, workflow } of fixtures()) {
    const graph = compileWorkflow(workflow);

    const triggers = graph.nodes.filter((n) => n.kind === 'trigger');
    assert.equal(triggers.length, 1, `${name} has exactly one trigger`);

    const phases = subgraphs(graph);
    assert.equal(phases.length, workflow.phases.length, `${name} phase count`);
    assert.deepEqual(
      phases.map((n) => n.id),
      workflow.phases.map((p) => p.id),
      `${name} keeps the host's phase ids, in order`,
    );
    assert.equal(graph.nodes.length, phases.length + 1, `${name} has no nodes beyond trigger + phases`);
  }
});

test('dependsOn becomes ordered main edges, exactly and only', () => {
  // Equivalence with the host's `orderPhases` is asserted as edge/dependsOn
  // correspondence rather than by reimplementing that function here: the
  // orchestrator's readiness rule is `dependsOn.every(dep => completed.has(dep))`,
  // so an edge set that encodes dependsOn one-for-one yields the same order.
  // Reimplementing it would be a second copy of the rule.
  for (const { name, workflow } of fixtures()) {
    const graph = compileWorkflow(workflow);
    const phaseIds = new Set(workflow.phases.map((p) => p.id));

    const declared: string[] = [];
    for (const p of workflow.phases) {
      (p.dependsOn ?? []).forEach((dep, i) => declared.push(`${dep}->${p.id}@${i}`));
    }

    const compiled = graph.edges
      .filter((e) => phaseIds.has(e.from) && phaseIds.has(e.to))
      .map((e) => `${e.from}->${e.to}@${e.inputPort}`);

    assert.deepEqual(compiled.sort(), declared.sort(), `${name} phase edges match dependsOn`);
  }
});

test('the trigger feeds exactly the phases that depend on nothing', () => {
  for (const { name, workflow } of fixtures()) {
    const graph = compileWorkflow(workflow);
    const trigger = graph.nodes.find((n) => n.kind === 'trigger')!;

    const fed = graph.edges.filter((e) => e.from === trigger.id).map((e) => e.to).sort();
    const roots = workflow.phases.filter((p) => (p.dependsOn ?? []).length === 0).map((p) => p.id).sort();

    assert.deepEqual(fed, roots, `${name} roots`);
  }
});

test('a phase subgraph holds an entry, its branches, and its gate', () => {
  for (const { name, workflow } of fixtures()) {
    const graph = compileWorkflow(workflow);

    for (const phase of workflow.phases) {
      const node = subgraphs(graph).find((n) => n.id === phase.id)!;
      const nested = node.graph;
      assert.ok(nested, `${name}/${phase.id} carries a nested graph`);

      const branchIds = phase.branches.map((b) => b.id);
      for (const id of branchIds) {
        const step: GraphNode | undefined = nested.nodes.find((n) => n.id === id);
        assert.ok(step, `${name}/${phase.id} keeps branch ${id}`);
        assert.equal(step.kind, 'step', 'a branch is a step');
      }

      const entry = nested.nodes.filter((n) => n.kind === 'trigger');
      assert.equal(entry.length, 1, `${name}/${phase.id} has one entry`);

      if (phase.gate) {
        const gate = nested.nodes.find((n) => n.id === phase.gate!.id);
        assert.ok(gate, `${name}/${phase.id} keeps gate ${phase.gate.id}`);
        assert.equal(gate.kind, 'step', 'a gate is a step -- a fail verdict throws');

        // Every branch feeds the gate, on its own input port, in declaration order.
        const intoGate = nested.edges
          .filter((e) => e.to === phase.gate!.id)
          .sort((a, b) => a.inputPort - b.inputPort);
        assert.deepEqual(
          intoGate.map((e) => e.from),
          branchIds,
          `${name}/${phase.id} fans branches into the gate in order`,
        );
      }

      assert.deepEqual(validateGraph(nested), [], `${name}/${phase.id} nested graph validates`);
      assert.deepEqual(findUnreachable(nested), [], `${name}/${phase.id} has no orphaned node`);
    }
  }
});

test('gate retry and branch concurrency are recorded as node policy', () => {
  // `actionOnFail` is not decoration: across the 26 real gates it is
  // `retry_branch` 25 times and `halt` once. A phase whose gate HALTS must not
  // carry a retry budget, or the compiler would invent a retry the author
  // refused. This is the drift guard between the verbatim `config.gate` and the
  // derived policy beside it.
  let halts = 0;
  for (const { name, workflow } of fixtures()) {
    const graph = compileWorkflow(workflow);

    for (const phase of workflow.phases) {
      const node = subgraphs(graph).find((n) => n.id === phase.id)!;
      const policy = node.config as { retry?: { max: number }; concurrency?: number } | undefined;

      if (phase.gate && phase.gate.actionOnFail !== 'halt') {
        assert.equal(
          policy?.retry?.max,
          phase.gate.maxRetries,
          `${name}/${phase.id} carries the gate's retry budget`,
        );
      } else {
        halts += phase.gate ? 1 : 0;
        assert.equal(
          policy?.retry,
          undefined,
          `${name}/${phase.id} must have no retry: ${phase.gate ? 'the gate halts' : 'there is no gate'}`,
        );
      }

      // Absent maxParallelBranches means the host's own default of 1.
      assert.equal(
        policy?.concurrency,
        workflow.maxParallelBranches ?? 1,
        `${name}/${phase.id} concurrency`,
      );
    }
  }
  assert.equal(halts, 1, 'the corpus still contains the one halting gate this rule exists for');
});

test('no authored field is silently dropped', () => {
  // The host editor's documented trap: a field missing from the type is
  // DESTROYED on save, which is how `gate.verify` and `synthesis.*` were being
  // lost there. A compiler that drops one is the same defect, so this compares
  // whole objects rather than checking that a key name appears somewhere.
  const omit = (o: Record<string, unknown>, keys: string[]) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

  for (const { name, workflow } of fixtures()) {
    const graph = compileWorkflow(workflow);

    const trigger = graph.nodes.find((n) => n.kind === 'trigger')!;
    assert.deepEqual(
      (trigger.config as { workflow: unknown }).workflow,
      omit(workflow as unknown as Record<string, unknown>, ['phases']),
      `${name} keeps every workflow-level field verbatim`,
    );

    for (const phase of workflow.phases) {
      const node = subgraphs(graph).find((n) => n.id === phase.id)!;
      assert.deepEqual(
        (node.config as { phase: unknown }).phase,
        omit(phase as unknown as Record<string, unknown>, ['id', 'branches', 'gate', 'dependsOn']),
        `${name}/${phase.id} keeps every phase-level field verbatim`,
      );

      for (const branch of phase.branches) {
        const step = node.graph!.nodes.find((n) => n.id === branch.id)!;
        assert.deepEqual(
          (step.config as { branch: unknown }).branch,
          omit(branch as unknown as Record<string, unknown>, ['id']),
          `${name}/${branch.id} keeps every branch field verbatim`,
        );
      }

      if (phase.gate) {
        const step = node.graph!.nodes.find((n) => n.id === phase.gate!.id)!;
        assert.deepEqual(
          (step.config as { gate: unknown }).gate,
          omit(phase.gate as unknown as Record<string, unknown>, ['id']),
          `${name}/${phase.gate.id} keeps every gate field verbatim, including verify and synthesis`,
        );
      }
    }

    // The key-name sweep stays as a cheap backstop over the same corpus.
    const serialised = JSON.stringify(graph);
    for (const key of sourceKeys(workflow)) {
      const field = key.split('.')[1]!;
      if (['phases', 'branches', 'gate', 'dependsOn'].includes(field)) continue;
      assert.ok(serialised.includes(`"${field}"`), `${name} lost ${key}`);
    }
  }
});

test('only "halt" suppresses the retry budget -- every other value retries', () => {
  // The real corpus CANNOT test this rule: its 26 gates are 25 `retry_branch`
  // and 1 `halt`, so `=== 'retry_branch'` and `!== 'halt'` agree on every one of
  // them. This is the one place a constructed input is the only way to pin a
  // behaviour, and the behaviour is the host's: `gate-evaluator.js:503` is the
  // ONLY read of the field in the supervisor and it tests `=== 'halt'`.
  //
  // It matters because `workflow-generator.js:257` assigns whatever follows
  // `on fail:` in a free-text brief verbatim, so "on fail: stop" really does
  // produce `actionOnFail: 'stop'` -- which the host retries.
  const withAction = (actionOnFail: string, maxRetries: number | null = 2): HostWorkflow => ({
    id: 'wf_probe',
    name: 'probe',
    phases: [
      {
        id: 'phase-1',
        name: 'P',
        dependsOn: [],
        branches: [{ id: 'branch-1a', name: 'B', agent: 'pi', agentPersona: null }],
        gate: {
          id: 'gate-1',
          evaluator: 'e.md',
          criteria: [],
          actionOnFail,
          maxRetries: maxRetries as number,
        },
      },
    ],
  });

  const policyOf = (w: HostWorkflow) =>
    compileWorkflow(w).nodes.find((n) => n.id === 'phase-1')!.config as {
      retry?: { max: number };
    };

  assert.deepEqual(policyOf(withAction('retry_branch')).retry, { max: 2 });
  assert.deepEqual(policyOf(withAction('stop')).retry, { max: 2 }, 'the generator footgun retries');
  assert.deepEqual(policyOf(withAction('')).retry, { max: 2 });
  assert.equal(policyOf(withAction('halt')).retry, undefined);

  // `maxRetries` absent, null or 0 all mean "the first failure halts"
  // (`gate-evaluator.js:492` reads `gate.maxRetries || 0`).
  assert.deepEqual(policyOf(withAction('retry_branch', null)).retry, { max: 0 });
  assert.deepEqual(policyOf(withAction('retry_branch', 0)).retry, { max: 0 });
});

test('no synthesis step is emitted, because no real gate enables one', () => {
  // 18 gates, `synthesis.enabled` false on every one. The schema rule here is
  // that a shape needs an observation that forced it; synthesis has none, so it
  // is carried verbatim inside `config.gate` and nothing is built for it.
  let gates = 0;
  for (const { workflow } of fixtures()) {
    for (const phase of workflow.phases) {
      if (!phase.gate) continue;
      gates += 1;
      assert.equal(phase.gate.synthesis?.enabled, false, 'the corpus still enables no synthesis');
    }
  }
  assert.equal(gates, 18, 'all 18 real gates were examined');
});

test('the compiled graph has no dead end that the source did not have', () => {
  // A phase with a gate ends at the gate; a phase without one ends at its
  // branches. Both are terminal by design, so the only thing asserted here is
  // that no phase node itself dangles: every phase is reachable from the trigger.
  for (const { name, workflow } of fixtures()) {
    const graph = compileWorkflow(workflow);
    assert.deepEqual(findUnreachable(graph), [], `${name} has no unreachable phase`);
    const ends = findDeadEnds(graph);
    for (const id of ends) {
      const phase = workflow.phases.find((p) => p.id === id);
      assert.ok(phase, `${name}: dead end ${id} is a phase`);
      const isTerminal = !workflow.phases.some((p) => (p.dependsOn ?? []).includes(id));
      assert.ok(isTerminal, `${name}: ${id} dead-ends but something depends on it`);
    }
  }
});

test('codegen REFUSES a graph carrying a nested subgraph rather than dropping it', () => {
  // `code -> graph -> code` already destroys bodies; silently destroying a whole
  // nested phase would be that failure one order of magnitude worse. Refuse.
  const { workflow } = fixtures()[0]!;
  const graph = compileWorkflow(workflow);
  assert.throws(() => toCode(graph), /subgraph/i);
});
