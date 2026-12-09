/**
 * The arming task, as a form.
 *
 * An automation is armed by a TASK (`TASKS/Automations/<name>--<slug>.md`, or any
 * task whose `Automation:` names it). The scheduler, the trigger daemon and
 * `parseTriggerConfig` own what its fields mean; this file only maps those
 * fields to and from the fields of a form, and REFUSES what they would refuse:
 *
 * - a `Trigger: email` task without an account and a Gmail query,
 * - a `Trigger Poll` outside 30 seconds..1 hour (the daemon floors below 30 s and
 *   the panel promised an hour at most),
 * - a `Trigger: webhook` task without a token.
 *
 * A task the form cannot represent (a Schedule AND a Trigger, an unknown trigger
 * type) is reported as unsupported rather than opened and rewritten: saving the
 * form would silently drop the part it has no field for.
 */
import type { ArmingFieldName, ArmingTask } from './types';
import { buildSchedule, parseSchedule, validateSchedule, type ScheduleSpec } from './schedule-builder';

export type TriggerType = 'schedule' | 'email' | 'webhook' | 'manual';

/** A schedule the form can edit, or one it keeps verbatim because the builder has no fields for it. */
export type ScheduleDraft = ScheduleSpec | { kind: 'custom'; text: string };

export type PollUnit = 's' | 'm' | 'h';

export interface WhenForm {
  /** The task's Status as written. `Pending` is armed and `Paused` is not; anything else is shown, not guessed. */
  status: string;
  trigger: TriggerType;
  schedule: ScheduleDraft;
  account: string;
  query: string;
  pollValue: string;
  pollUnit: PollUnit;
  token: string;
  automationAccount: string;
}

export const FIELD = {
  status: 'Status',
  schedule: 'Schedule',
  trigger: 'Trigger',
  account: 'Trigger Account',
  query: 'Trigger Match',
  poll: 'Trigger Poll',
  token: 'Trigger Token',
  automationAccount: 'Automation Account',
} as const satisfies Record<string, ArmingFieldName>;

/** The fields the When form writes -- every one is sent on save so a switch of trigger CLEARS the old one. */
export const MANAGED_FIELDS: readonly ArmingFieldName[] = [
  FIELD.schedule, FIELD.trigger, FIELD.account, FIELD.query, FIELD.poll, FIELD.token, FIELD.automationAccount,
];

export const MIN_POLL_SECONDS = 30;
export const MAX_POLL_SECONDS = 60 * 60;
const UNIT_SECONDS: Record<PollUnit, number> = { s: 1, m: 60, h: 3600 };
/** The daemon's own default, shown pre-filled so "5m" is a visible choice and not a hidden one. */
export const DEFAULT_POLL = { value: '5', unit: 'm' } as const;

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,}$/;

export function newForm(): WhenForm {
  return {
    status: 'Paused',
    trigger: 'schedule',
    schedule: { kind: 'daily', hour: 7, minute: 0 },
    account: '',
    query: '',
    pollValue: DEFAULT_POLL.value,
    pollUnit: DEFAULT_POLL.unit,
    token: '',
    automationAccount: '',
  };
}

const text = (v: string | null | undefined) => (v ?? '').trim();

/** `5m`, `30s`, `1h`, `10` (bare = minutes, the daemon's rule) -> the form's pair; null if unreadable. */
export function readPoll(value: string): { value: string; unit: PollUnit } | null {
  const m = value.trim().match(/^(\d+)\s*(s|sec|secs?|seconds?|m|min|mins?|minutes?|h|hr|hrs?|hours?)?$/i);
  if (!m) return null;
  const unit = (m[2] ?? 'm').toLowerCase();
  return { value: String(parseInt(m[1], 10)), unit: unit.startsWith('s') ? 's' : unit.startsWith('h') ? 'h' : 'm' };
}

export function pollSeconds(form: Pick<WhenForm, 'pollValue' | 'pollUnit'>): number {
  return Number(form.pollValue) * UNIT_SECONDS[form.pollUnit];
}

/** The form for a task, or the reason it cannot be edited here. */
export function formFromTask(task: ArmingTask): { form: WhenForm } | { unsupported: string } {
  const f = task.fields;
  const schedule = text(f[FIELD.schedule]);
  const trigger = text(f[FIELD.trigger]).toLowerCase();
  if (schedule && trigger) {
    return { unsupported: 'It has both a Schedule and a Trigger. The form edits one; change the task file to keep both.' };
  }
  if (trigger && trigger !== 'email' && trigger !== 'webhook') {
    return { unsupported: `Its Trigger is "${text(f[FIELD.trigger])}", which the form does not know (email and webhook only).` };
  }
  const form = newForm();
  form.status = text(f[FIELD.status]) || 'Paused';
  form.automationAccount = text(f[FIELD.automationAccount]);
  if (trigger === 'email') {
    form.trigger = 'email';
    form.account = text(f[FIELD.account]);
    form.query = text(f[FIELD.query]);
    const poll = text(f[FIELD.poll]);
    if (poll) {
      const read = readPoll(poll);
      if (!read) return { unsupported: `Its Trigger Poll "${poll}" is not one the form can read (30s, 2m, 1h, or a bare number of minutes).` };
      form.pollValue = read.value;
      form.pollUnit = read.unit;
    }
  } else if (trigger === 'webhook') {
    form.trigger = 'webhook';
    form.token = text(f[FIELD.token]);
  } else if (schedule) {
    form.trigger = 'schedule';
    form.schedule = parseSchedule(schedule) ?? { kind: 'custom', text: schedule };
  } else {
    form.trigger = 'manual';
  }
  return { form };
}

/** Every reason the form cannot be saved (empty when it can). */
export function whenProblems(form: WhenForm): string[] {
  const problems: string[] = [];
  if (form.trigger === 'schedule') {
    const s = form.schedule;
    if (s.kind === 'custom') {
      if (s.text.trim() === '') problems.push('The schedule is empty.');
    } else {
      const p = validateSchedule(s);
      if (p) problems.push(p);
    }
  }
  if (form.trigger === 'email') {
    if (!form.account.trim()) problems.push('An email trigger needs the Gmail account to watch.');
    if (!form.query.trim()) problems.push('An email trigger needs a Gmail query (for example: from:(a@x.com) is:unread).');
    if (!/^\d+$/.test(form.pollValue.trim())) problems.push('The poll interval must be a whole number.');
    else {
      const secs = pollSeconds(form);
      if (secs < MIN_POLL_SECONDS || secs > MAX_POLL_SECONDS) problems.push('The poll interval must be between 30 seconds and 1 hour.');
    }
  }
  if (form.trigger === 'webhook') {
    if (!form.token.trim()) problems.push('A webhook trigger needs a token.');
    else if (!TOKEN_PATTERN.test(form.token.trim())) {
      problems.push('The token must be at least 16 letters, digits, "_" or "-": it is the only secret guarding the hook URL.');
    }
  }
  return problems;
}

/**
 * The fields to PUT. THROWS if the form has problems (callers disable Save first).
 *
 * Every managed field is present, and the ones this trigger does not use are
 * `null` -- so moving a task from email to schedule removes `Trigger:` rather than
 * leaving a task that has both. `Status` is sent only when it changed: rewriting
 * an `In Progress` status the supervisor set would be a race with no purpose.
 * `Approved Plan` is never sent.
 */
export function fieldsFromForm(form: WhenForm, original: ArmingTask['fields'] = {}): Record<string, string | null> {
  const problems = whenProblems(form);
  if (problems.length > 0) throw new Error(problems.join(' '));

  const fields: Record<string, string | null> = Object.fromEntries(MANAGED_FIELDS.map((k) => [k, null]));
  fields[FIELD.automationAccount] = form.automationAccount.trim() || null;
  if (form.trigger === 'schedule') {
    fields[FIELD.schedule] = form.schedule.kind === 'custom' ? form.schedule.text.trim() : buildSchedule(form.schedule);
  } else if (form.trigger === 'email') {
    fields[FIELD.trigger] = 'email';
    fields[FIELD.account] = form.account.trim();
    fields[FIELD.query] = form.query.trim();
    fields[FIELD.poll] = `${Number(form.pollValue)}${form.pollUnit}`;
  } else if (form.trigger === 'webhook') {
    fields[FIELD.trigger] = 'webhook';
    fields[FIELD.token] = form.token.trim();
  }
  if (form.status !== text(original[FIELD.status])) fields[FIELD.status] = form.status;
  return fields;
}

/** `a-z0-9` and hyphens, starting with a letter: becomes part of a file name. */
export const SLUG_PATTERN = /^[a-z][a-z0-9-]*$/;

export type ApprovalState = 'approved' | 'changed' | 'never';

/** Never approved (no hash), approved (the CURRENT hash), or approved a plan that has since changed. */
export function approvalState(approvedPlan: string | null | undefined, currentHash: string): ApprovalState {
  const approved = text(approvedPlan);
  if (approved === '') return 'never';
  return approved === currentHash ? 'approved' : 'changed';
}

/**
 * A sensible name for a NEW trigger: what kind it is, made unique among this
 * automation's existing arming tasks (`<automation>--<name>.md`) with a numeric suffix.
 */
export function defaultSlug(trigger: TriggerType, tasks: readonly ArmingTask[]): string {
  const base = { schedule: 'schedule', email: 'mail', webhook: 'webhook', manual: 'manual' }[trigger];
  const taken = new Set(tasks.map((t) => /--([^/]+)\.md$/.exec(t.task)?.[1]).filter((n): n is string => n !== undefined));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

/** Letters, digits, `-` and `_` only, so it survives a URL path; 32 hex digits from the browser's CSPRNG. */
export function generateToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hookUrl(origin: string, token: string): string {
  return `${origin}/api/triggers/hook/${token}`;
}
