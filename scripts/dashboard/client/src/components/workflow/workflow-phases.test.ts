/**
 * BUILD-08 / BUILD-09 (calm redesign UI test, 2026-10-27). A halted workflow's
 * phase said "Running" while its only branch said "Failed", because the phase
 * status was the engine's last write, never reconciled with its branches or the
 * halt. And a Complete workflow with no live branch loops showed "No branch
 * loops yet", because the timeline only knew registered loops -- the phases in
 * workflow.json plus its run state are the fallback.
 */
import { describe, it, expect } from 'vitest';
import { derivePhaseStatus, phaseRowsFromWorkflow } from './workflow-phases';
import type { WorkflowDetail } from '../../lib/types';

describe('derivePhaseStatus', () => {
  it('a failed branch fails its phase, whatever the phase last said', () => {
    expect(derivePhaseStatus('running', ['failed'], 'halted')).toBe('failed');
  });

  it('a phase still "running" in a halted run reads as halted', () => {
    expect(derivePhaseStatus('running', ['running'], 'halted')).toBe('halted');
    expect(derivePhaseStatus('gate_evaluating', ['complete'], 'halted')).toBe('halted');
  });

  it('a phase still "running" in a stopped or failed run is not running', () => {
    expect(derivePhaseStatus('running', ['complete', 'pending'], 'idle')).toBe('stopped');
    expect(derivePhaseStatus('running', ['complete'], 'failed')).toBe('failed');
  });

  it('keeps the engine status when the run is live or the phase is settled', () => {
    expect(derivePhaseStatus('running', ['running'], 'running')).toBe('running');
    expect(derivePhaseStatus('complete', ['complete'], 'halted')).toBe('complete');
    expect(derivePhaseStatus('pending', [], 'idle')).toBe('pending');
  });
});

const wf = (over: Partial<WorkflowDetail> = {}): WorkflowDetail => ({
  id: 'lecture', name: 'Lecture', version: 1, createdAt: '', briefPath: '', context: { sharedDir: '', skills: [] },
  budget: null, budgetAction: 'warn', directory: 'E:/w/lecture', brief: '', steering: '', guardrails: '',
  phases: [
    { id: 'p1', name: 'Research', dependsOn: [], gate: null, branches: [
      { id: 'b1', name: 'Sources', agent: 'pi', agentPersona: null, prdFile: 'prd.md', contextDir: 'c', maxIterations: 5, timeout: 0, delay: 0 },
    ] },
    { id: 'p2', name: 'Write', dependsOn: ['p1'], gate: null, branches: [] },
  ],
  state: {
    workflowId: 'lecture', status: 'halted', startedAt: null, updatedAt: '', currentPhase: 'p1',
    cost: { total: 0, byPhase: {}, budget: null, budgetAction: 'warn' },
    phases: {
      p1: { status: 'running', startedAt: null, gate: { status: 'pending', retries: 0, attempts: [] },
        branches: { b1: { status: 'failed', ralphLoopId: 'loop-9', startedAt: null, completedAt: null, pid: null } } },
    },
  },
  ...over,
});

describe('phaseRowsFromWorkflow', () => {
  it('lists every phase and branch from workflow.json with its run state', () => {
    const rows = phaseRowsFromWorkflow(wf());
    expect(rows.map(r => r.name)).toEqual(['Research', 'Write']);
    expect(rows[0].status).toBe('failed');
    expect(rows[0].branches[0]).toMatchObject({ id: 'b1', name: 'Sources', status: 'failed', loopId: 'loop-9' });
  });

  it('a phase or branch the run never reached is pending', () => {
    const rows = phaseRowsFromWorkflow(wf());
    expect(rows[1].status).toBe('pending');
    const fresh = phaseRowsFromWorkflow(wf({ state: undefined as unknown as WorkflowDetail['state'] }));
    expect(fresh[0].status).toBe('pending');
    expect(fresh[0].branches[0]).toMatchObject({ status: 'pending', loopId: null });
  });
});
