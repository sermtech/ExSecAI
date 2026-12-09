import { describe, it, expect } from 'vitest';
import { describeHalt, gateStatusLabel, HALT_REASONS } from './workflow-halt';

describe('gateStatusLabel', () => {
  it('reads an evaluator error as no verdict, never as a failure', () => {
    expect(gateStatusLabel('error')).toBe('no verdict');
  });

  it('leaves a real verdict alone', () => {
    expect(gateStatusLabel('failed')).toBe('failed');
    expect(gateStatusLabel('passed')).toBe('passed');
    expect(gateStatusLabel('evaluating')).toBe('evaluating');
  });

  it('falls back to pending for a missing status', () => {
    expect(gateStatusLabel(undefined)).toBe('pending');
    expect(gateStatusLabel(null)).toBe('pending');
  });
});

describe('describeHalt', () => {
  it('returns null when nothing halted the workflow', () => {
    expect(describeHalt(null)).toBeNull();
    expect(describeHalt(undefined)).toBeNull();
    expect(describeHalt('')).toBeNull();
  });

  it('reads gate_evaluator_failed as no verdict, not as a failure', () => {
    const out = describeHalt('gate_evaluator_failed', {
      phaseId: 'phase-2',
      gateId: 'gate-2',
      error: 'no_json',
      attempts: 3,
      reasoning: 'the evaluator printed prose',
    })!;
    expect(out.title).toBe('No verdict obtained');
    // The distinction that matters: this is NOT a judgement about the work.
    expect(out.detail).toMatch(/not a judgement about the work/i);
    expect(out.detail).toMatch(/could not be run or read/i);
    expect(out.detail).toMatch(/3 attempts/);
    // "failed" would read as a quality verdict, which is exactly what is absent.
    expect(out.title.toLowerCase()).not.toContain('fail');
    expect(out.tone).toBe('unknown');
    expect(out.reason).toBe('gate_evaluator_failed');
  });

  it('names the phase and gate when the details carry them', () => {
    const out = describeHalt('gate_evaluator_failed', { phaseId: 'phase-2', gateId: 'gate-2' })!;
    expect(out.context).toContain('phase-2');
    expect(out.context).toContain('gate-2');
  });

  it('reads gate_exhausted as a genuine rejection after N retries', () => {
    const out = describeHalt('gate_exhausted', { phaseId: 'phase-1', gateId: 'gate-1', retries: 2 })!;
    expect(out.title).toBe('Gate rejected the work');
    expect(out.detail).toMatch(/2 retr/i);
    expect(out.tone).toBe('rejected');
  });

  it('reads gate_exhausted without a retry count', () => {
    const out = describeHalt('gate_exhausted')!;
    expect(out.title).toBe('Gate rejected the work');
    expect(out.detail).toMatch(/every retry/i);
  });

  it('reports the budget numbers for budget_exceeded', () => {
    const out = describeHalt('budget_exceeded', { total: 27.4, budget: 25 })!;
    expect(out.title).toBe('Budget exceeded');
    expect(out.detail).toContain('$27.40');
    expect(out.detail).toContain('$25.00');
    expect(out.tone).toBe('stopped');
  });

  it('copes with budget_exceeded details that are missing or not numbers', () => {
    const out = describeHalt('budget_exceeded', { total: 'oops' })!;
    expect(out.title).toBe('Budget exceeded');
    expect(out.detail).not.toContain('NaN');
  });

  it('names the failed phases for phase_failed', () => {
    const out = describeHalt('phase_failed', { failedPhases: ['phase-2'], skippedPhases: ['phase-3'] })!;
    expect(out.title).toBe('A phase failed');
    expect(out.context).toContain('phase-2');
    expect(out.detail).toMatch(/phase-3/);
    expect(out.tone).toBe('failed');
  });

  it('names the single phase for phase_failed from the per-phase branch', () => {
    const out = describeHalt('phase_failed', { phaseId: 'phase-4' })!;
    expect(out.context).toContain('phase-4');
  });

  it('describes steering_halt as deliberate', () => {
    const out = describeHalt('steering_halt')!;
    expect(out.title).toBe('Halted by steering');
    expect(out.detail).toMatch(/steering/i);
    expect(out.tone).toBe('stopped');
  });

  it('describes user_stopped', () => {
    const out = describeHalt('user_stopped')!;
    expect(out.title).toBe('Stopped by you');
    expect(out.tone).toBe('stopped');
  });

  it('renders an unknown reason verbatim rather than swallowing it', () => {
    const out = describeHalt('some_new_reason_2027', { extra: 1 })!;
    expect(out.title).toContain('some_new_reason_2027');
    expect(out.detail).toMatch(/does not recognise|not recognised/i);
    expect(out.tone).toBe('unknown');
    expect(out.reason).toBe('some_new_reason_2027');
  });

  it('never returns a halt with no explanation', () => {
    for (const reason of [...HALT_REASONS, 'anything_else']) {
      const out = describeHalt(reason)!;
      expect(out).not.toBeNull();
      expect(out.title.trim().length).toBeGreaterThan(0);
      expect(out.detail.trim().length).toBeGreaterThan(0);
    }
  });

  it('survives details that are not an object', () => {
    expect(describeHalt('gate_exhausted', null)!.title).toBe('Gate rejected the work');
    expect(describeHalt('phase_failed', undefined)!.title).toBe('A phase failed');
  });
});
