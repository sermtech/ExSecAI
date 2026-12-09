/**
 * Human copy for `WorkflowState.haltReason` / `haltDetails`.
 *
 * The supervisor records exactly why a run stopped; before this existed the UI
 * showed only the word "halted", which flattened five very different outcomes
 * into one. The distinction that matters most is `gate_evaluator_failed`: the
 * evaluator could not be RUN or READ, so no verdict exists at all. That is not a
 * judgement about the work, and it must not read like one.
 *
 * Pure -- no React, no formatting library. Reasons are emitted by
 * scripts/supervisor/workflow-orchestrator.js, gate-evaluator.js and
 * workflow-commands.js.
 */

export const HALT_REASONS = [
  'gate_evaluator_failed',
  'gate_exhausted',
  'budget_exceeded',
  'phase_failed',
  'steering_halt',
  'user_stopped',
] as const;

export type HaltReason = (typeof HALT_REASONS)[number];

/**
 * `unknown`  -- we do not know whether the work is good (no verdict, or a reason
 *               this build has never seen).
 * `rejected` -- a judge looked at the work and said no.
 * `failed`   -- something broke while running.
 * `stopped`  -- a deliberate stop (budget, steering, the user).
 */
export type HaltTone = 'unknown' | 'rejected' | 'failed' | 'stopped';

export interface HaltDescription {
  /** The raw reason string, always carried through. */
  reason: string;
  title: string;
  detail: string;
  /** Optional "phase-2 / gate-2"-style locator, empty when the details carry none. */
  context: string;
  tone: HaltTone;
}

type Details = Record<string, unknown> | null | undefined;

function str(details: Details, key: string): string | null {
  const v = details?.[key];
  return typeof v === 'string' && v.trim() ? v : null;
}

function num(details: Details, key: string): number | null {
  const v = details?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function strList(details: Details, key: string): string[] {
  const v = details?.[key];
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

/** "phase-2 / gate-2", or just the parts that are present. */
function locate(details: Details): string {
  const phases = strList(details, 'failedPhases');
  const phase = str(details, 'phaseId') ?? phases[0] ?? null;
  const gate = str(details, 'gateId');
  return [phase, gate].filter(Boolean).join(' / ');
}

/**
 * Human label for a `PhaseState.gate.status`. Only `'error'` needs translating:
 * the raw word would read as a quality verdict, and there is none.
 */
export function gateStatusLabel(status?: string | null): string {
  if (status === 'error') return 'no verdict';
  return status || 'pending';
}

export function describeHalt(reason?: string | null, details?: Details): HaltDescription | null {
  if (!reason || !reason.trim()) return null;

  const context = locate(details);
  const base = { reason, context };

  switch (reason) {
    case 'gate_evaluator_failed': {
      const attempts = num(details, 'attempts');
      const error = str(details, 'error');
      const reasoning = str(details, 'reasoning');
      const parts = [
        `The gate evaluator could not be run or read after ${attempts ?? 3} attempts, so no verdict was ever produced.`,
        'This is not a judgement about the work -- the work was never assessed.',
      ];
      if (error) parts.push(`Evaluator error: ${error}.`);
      if (reasoning) parts.push(`Last output: ${reasoning}`);
      return { ...base, title: 'No verdict obtained', detail: parts.join(' '), tone: 'unknown' };
    }

    case 'gate_exhausted': {
      const retries = num(details, 'retries');
      const detail = retries != null
        ? `The gate assessed the work and rejected it after ${retries} ${retries === 1 ? 'retry' : 'retries'}. The criteria were not met.`
        : 'The gate assessed the work and rejected it after every retry was used. The criteria were not met.';
      return { ...base, title: 'Gate rejected the work', detail, tone: 'rejected' };
    }

    case 'budget_exceeded': {
      const total = num(details, 'total');
      const budget = num(details, 'budget');
      const detail = total != null && budget != null
        ? `Spend reached ${money(total)} against a budget of ${money(budget)}, so the run stopped after the phase completed.`
        : 'Spend reached the configured budget, so the run stopped after the phase completed.';
      return { ...base, title: 'Budget exceeded', detail, tone: 'stopped' };
    }

    case 'phase_failed': {
      const failed = strList(details, 'failedPhases');
      const skipped = strList(details, 'skippedPhases');
      const single = str(details, 'phaseId');
      const parts: string[] = [];
      if (failed.length) parts.push(`Failed: ${failed.join(', ')}.`);
      else if (single) parts.push(`Phase ${single} failed.`);
      else parts.push('A phase failed.');
      parts.push('Later phases did not run.');
      if (skipped.length) parts.push(`Skipped: ${skipped.join(', ')}.`);
      return { ...base, title: 'A phase failed', detail: parts.join(' '), tone: 'failed' };
    }

    case 'steering_halt':
      return {
        ...base,
        title: 'Halted by steering',
        detail: 'A halt instruction in the steering file stopped the run between phases. Clear it before starting again.',
        tone: 'stopped',
      };

    case 'user_stopped':
      return {
        ...base,
        title: 'Stopped by you',
        detail: 'The run was stopped from the dashboard. Nothing else went wrong.',
        tone: 'stopped',
      };

    default:
      // Never swallow a reason we do not know -- show it verbatim so a new
      // server-side reason is visible rather than silently blank.
      return {
        ...base,
        title: `Halted: ${reason}`,
        detail: 'This dashboard build does not recognise that halt reason. The raw reason is shown above; check the workflow log for the detail.',
        tone: 'unknown',
      };
  }
}
