import { approvalState, type ApprovalState } from '../../lib/arming';
import type { ArmingDoc, ArmingTask } from '../../lib/types';

/**
 * ONE VOCABULARY FOR "MAY THIS TASK RUN THIS AUTOMATION" (BUILD-07 / BUILD-14, calm
 * redesign 2026-10-27), shared by the When tab, the Plan tab and the list cards, each
 * drawn with `StatusWord` (icon + sentence-case word, never colour alone). The When
 * tab said "never approved" while the Plan tab said "Never approved".
 */
export interface StatusText { status: string; label: string; title: string }

export const APPROVAL_WORD: Record<ApprovalState, StatusText> = {
  approved: { status: 'complete', label: 'Plan approved', title: 'Its Approved Plan matches the current plan' },
  changed: {
    status: 'halted', label: 'Changed since approval',
    title: 'The automation changed after this task approved it; it will refuse to run until approved again',
  },
  never: { status: 'halted', label: 'Never approved', title: 'It will refuse to run until the plan is approved' },
};

/** A task's own Status: `Pending` is armed, `Paused` is not; anything else is shown as written. */
export function armingWord(task: ArmingTask): StatusText {
  const raw = (task.fields.Status ?? '').trim();
  if (raw === 'Pending') return { status: 'ok', label: 'Armed', title: 'Status: Pending -- it fires when its trigger does' };
  if (raw === '') return { status: 'idle', label: 'No status', title: 'The task has no Status line' };
  return { status: raw.toLowerCase(), label: raw[0].toUpperCase() + raw.slice(1), title: `Status: ${raw}` };
}

/**
 * The one word a list card shows for an automation: whether anything can fire it.
 * Armed AND approved is the only state that runs; armed but unapproved is refused.
 */
export function automationWord(doc: ArmingDoc): StatusText {
  const n = doc.tasks.length;
  if (n === 0) return { status: 'idle', label: 'Not armed', title: 'No task arms it yet (When tab)' };
  const armed = doc.tasks.filter((t) => (t.fields.Status ?? '').trim() === 'Pending');
  if (armed.length === 0) return { status: 'paused', label: 'Paused', title: `${n === 1 ? 'Its trigger is' : `All ${n} triggers are`} paused` };
  const runnable = armed.filter((t) => approvalState(t.fields['Approved Plan'], doc.planHash) === 'approved');
  if (runnable.length === 0) {
    return { status: 'halted', label: 'Needs approval', title: 'Armed, but the plan is not approved for it, so it refuses to run (Plan tab)' };
  }
  return { status: 'ok', label: 'Armed', title: `${runnable.length} of ${n} ${n === 1 ? 'trigger' : 'triggers'} armed and approved` };
}
