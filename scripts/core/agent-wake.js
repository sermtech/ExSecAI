/**
 * agent-wake.js -- the pure rules for agent wake-ups (plan Phase 3, decision Q1/Q4 in
 * interviews/agents-phase0-decisions.md): what each `wake_` key of an agent.md
 * GENERATES, how a finished run is recorded, and the small text parsers the
 * supervisor and the deadline gate share. No file system, no clock (callers pass `now`).
 *
 * Each wake entry becomes one small arming task in `TASKS/AGENTS/` (marked by an
 * `Agent Wake: <slug>` header), born idle (WAKE_IDLE_STATUS below: never `Pending`, so no
 * sweep runs it off schedule). The scheduler, the trigger daemon, locks and the cost
 * budget fire it unchanged. The task files are written by `agent-wake-sync.js`; the pack
 * is the only place to edit a wake-up.
 */
import { parseTaskField, updateFieldInContent } from './parse-task.js';

/** The TASKS/ project folder every generated arming task lives in. */
export const WAKE_PROJECT = 'AGENTS';
/** The `Gate:` value of a deadline wake-up: a built-in gate, scripts/gates/agent-deadlines.mjs. */
export const DEADLINE_GATE = 'builtin:agent-deadlines';
/** What a generated file name looks like; the sync only ever removes names that match. */
export const WAKE_FILE_RE = /^agent-.+\.md$/;
const MAX_RUNTIME = '30m';
const EMAIL_POLL = '5m';
const DEADLINE_SCHEDULE = 'daily 06:00';
/** The answer that means "nothing to tell the owner". */
export const SILENT = 'SILENT';

/**
 * THE BORN STATE of a generated wake task: `Status: Completed` plus `Last Run: <creation time>`
 * (wakeIdleContent; the sync stamps the time). It is the state a finished recurring task rests
 * in, so every mechanism already knows it, and only the task's own trigger arms it:
 *  - never `Pending`: a bare supervisor sweep runs EVERY Pending task at once
 *    (task-eligibility.js#isBatchEligiblePending), whatever its schedule says;
 *  - not `Paused`/`Cancelled`: the scheduler and the trigger daemon register those inert;
 *  - `Last Run` is the creation time because "never run" counts as DUE
 *    (schedule-parser.js#isScheduleDue): without it a sweep (shouldRunRecurring) and the
 *    scheduler's catch-up would fire a Completed task at once. With it the first slot AFTER
 *    creation is the first that fires: by the scheduler's tick, or by a sweep once it is due;
 *  - an email task has no `Schedule:`, so no sweep ever re-arms it: the trigger daemon fires it;
 *  - a deadline task has a `Gate:`, and a sweep never re-arms a gated task
 *    (shouldRunRecurring): the scheduler runs the gate at the slot and fires on its verdict.
 * Whoever fires it writes `Pending` + `Last Run` and starts `supervisor --task=` in one step.
 */
export const WAKE_IDLE_STATUS = 'Completed';

/**
 * A wake task armed from `nowIso`: idle, and no slot before `nowIso` is owed.
 * @param {string} taskContent @param {string} nowIso
 */
export function wakeIdleContent(taskContent, nowIso) {
  return updateFieldInContent(updateFieldInContent(taskContent, 'Status', WAKE_IDLE_STATUS), 'Last Run', nowIso);
}

/** The comment line that marks a task as generated. @param {string} slug */
export const generatedMark = (slug) =>
  `<!-- Generated from AGENTS/${slug}/agent.md -- do not edit; run node scripts/agent-wake-sync.js -->`;

/** @param {string} slug @param {string} why @param {string} extra */
function instructions(slug, why, extra) {
  return [
    '## Instructions',
    '',
    `You are ${slug}, waking up on your own: ${why}. Work as yourself, in your own voice.`,
    ...(extra ? [extra] : []),
    '',
    '1. Read your Goals (in your role above) and your MEMORY.md (in your prompt).',
    '2. Check what changed since your last run in each project you own; the list is at the end of this prompt. Work in a project through its folder, and put every deliverable in that project\'s `.exsecai/outputs/`.',
    '3. Update your own state with memory_write scope self: your current state, one journal line, and any new dated deadline in section 8 (`- YYYY-MM-DD: what -- source`).',
    '4. END your final message with exactly `SILENT` (nothing worth the owner\'s time) or ONE suggestion for the owner of at most 100 words that names its source. Nothing after it, except the ASK line of step 5.',
    '5. If an action is on your "Ask me first" list, do NOT do it. Put one line `ASK: <one-sentence question>` last in your final message, alone or after your suggestion. The owner answers in your own chat.',
    '',
  ].join('\n');
}

/** The extra instruction of an owner's weekly review (plan step 23): list the week's suggestions, ask for a rating. */
const WEEKLY_REVIEW = 'This is your weekly review. List your last 7 days of suggestions: the non-SILENT lines of the last 7 days in your runs/INDEX.md. '
  + 'Then END your final message with the line `ASK: Rate me 1-5 for this week, and which of these N suggestions did you use?` (N is the number you listed).';

/**
 * One generated task's text.
 * @param {string} slug
 * @param {string} title
 * @param {string[]} fields header lines after the common ones
 * @param {string} why
 * @param {string} [extra]
 */
function taskText(slug, title, fields, why, extra = '') {
  return [
    `# ${title}`,
    `Status: ${WAKE_IDLE_STATUS}`,
    `Agent: ${slug}`,
    `Agent Wake: ${slug}`,
    `Max Runtime: ${MAX_RUNTIME}`,
    ...fields,
    '',
    generatedMark(slug),
    '',
    instructions(slug, why, extra),
  ].join('\n');
}

/**
 * The arming tasks one agent.md asks for: one per `wake_schedule` entry, one for
 * `wake_email`, one for `wake_deadline_within`. A blank key makes none. The caller
 * has already validated the pack (agent-pack-validate.js), so a bad value is a bug here.
 * @param {string} slug
 * @param {Record<string, string>} frontmatter parsed agent.md frontmatter
 * @returns {Array<{ fileName: string, text: string }>}
 */
export function wakeTasksFor(slug, frontmatter) {
  const fm = frontmatter || {};
  const out = [];
  const entries = (fm.wake_schedule || '').split(';').map((s) => s.trim()).filter(Boolean);
  entries.forEach((entry, i) => {
    out.push({
      fileName: `agent-${slug}-schedule${entries.length > 1 ? `-${i + 1}` : ''}.md`,
      text: taskText(slug, `Wake ${slug}: ${entry}`, [`Schedule: ${entry}`, 'Catch Up: no'], `your schedule says ${entry}`,
        fm.kind === 'owner' && /^weekly\b/i.test(entry) ? WEEKLY_REVIEW : ''),
    });
  });
  if (fm.wake_email) {
    if (!fm.wake_email_account) throw new Error(`agent "${slug}": wake_email is set but wake_email_account is blank`);
    out.push({
      fileName: `agent-${slug}-email.md`,
      text: taskText(slug, `Wake ${slug}: new mail`, [
        'Trigger: email',
        `Trigger Account: ${fm.wake_email_account}`,
        `Trigger Match: ${fm.wake_email}`,
        `Trigger Poll: ${EMAIL_POLL}`,
      ], 'mail you watch for just arrived', 'The new mail is in the Trigger Event section of this prompt; read it first and act on what it means for your goals.'),
    });
  }
  if (fm.wake_deadline_within) {
    out.push({
      fileName: `agent-${slug}-deadline.md`,
      text: taskText(slug, `Wake ${slug}: deadline near`, [
        `Schedule: ${DEADLINE_SCHEDULE}`,
        `Gate: ${DEADLINE_GATE}`,
      ], `a deadline in your MEMORY.md section 8 is within ${fm.wake_deadline_within}`,
      'The deadlines that woke you are in the Trigger Event section of this prompt.'),
    });
  }
  return out;
}

/**
 * The block appended to a wake run's prompt: the projects the agent owns, from the
 * workspace registry (workspace-owners.js#ownedWorkspaces output). Read per run, so a
 * changed owner needs no regeneration.
 * @param {Array<{ name?: string, id?: string, directory?: string }>} owned
 * @returns {string}
 */
export function ownedProjectsBlock(owned) {
  const lines = ['', '--- Projects you own ---'];
  if (!owned.length) lines.push('(none: no project names you as its owner)');
  for (const w of owned) lines.push(`- ${w.name} (workspace ${w.id}): ${w.directory}`);
  return lines.join('\n');
}

/** The kind a run started by the owner's "Run now" is recorded as (run.md `Trigger:`, INDEX.md). */
export const MANUAL_KIND = 'manual';

/**
 * The file of an agent's one-off "Run now" task, in TASKS/AGENTS/. It does NOT match
 * WAKE_FILE_RE on purpose: the sync removes, and pause/play read, only generated `agent-*.md`.
 * @param {string} slug
 */
export const runNowFileName = (slug) => `run-now-${slug}.md`;

/**
 * The Status a "Run now" task is born with. ONLY `supervisor --task=` accepts it: it is not
 * `Pending`, so no sweep (task-eligibility.js#isBatchEligiblePending) and no recovery ever runs it.
 */
export const RUN_NOW_STATUS = 'Queued';
/**
 * How long a Queued task counts as "about to run". The dashboard cancels a task its supervisor
 * never took; this bound is for the case where the dashboard itself died, so a lost Queued task
 * stops blocking the agent's next Run now and its scheduled wake-ups.
 */
export const RUN_NOW_QUEUE_STALE_MS = 10 * 60 * 1000;

/**
 * The one-off task of "Run now" (core/agent-run-now.js writes it): a wake run by its
 * `Agent Wake:` header -- same instructions, budget, run record and report as a scheduled
 * wake -- with no `Schedule:` or `Trigger:`, so nothing re-arms or fires it again.
 * @param {string} slug @param {Date} queuedAt
 */
export function runNowTaskText(slug, queuedAt) {
  return updateFieldInContent(
    taskText(slug, `Run ${slug} now`, [`Wake Kind: ${MANUAL_KIND}`, `Queued At: ${queuedAt.toISOString()}`], 'the owner asked you to run now'),
    'Status', RUN_NOW_STATUS);
}

/** Is this task text a "Run now" task (an agent wake of kind manual)? @param {string} taskContent */
export function isRunNowTask(taskContent) {
  return /^Agent Wake:[ \t]*\S/m.test(taskContent) && wakeKind(taskContent) === MANUAL_KIND;
}

/** Is this a Queued "Run now" task young enough to still be about to run? @param {string} taskContent @param {Date} now */
export function runNowQueuedFresh(taskContent, now) {
  if (!/^Status:[ \t]*Queued[ \t]*$/m.test(taskContent)) return false;
  const m = taskContent.match(/^Queued At:[ \t]*(\S+)[ \t]*$/m);
  const at = m ? Date.parse(m[1]) : NaN;
  return !Number.isNaN(at) && now.getTime() - at < RUN_NOW_QUEUE_STALE_MS;
}

/** A "Run now" task that will not run: `Status: Cancelled` and ONE `Failure Reason:` line saying why. @param {string} taskContent @param {string} reason */
export function cancelRunNowContent(taskContent, reason) {
  const body = taskContent.replace(/^Status:.*$/m, 'Status: Cancelled').replace(/\n?^Failure Reason:.*$/gm, '');
  return `${body.trimEnd()}\nFailure Reason: Run now did not run: ${reason}\n`;
}

/**
 * Which wake-up a task is: `manual` (Run now), `email`, `deadline` or `schedule`, from its own header.
 * @param {string} taskContent
 */
export function wakeKind(taskContent) {
  if (/^Wake Kind:[ \t]*manual\b/mi.test(taskContent)) return MANUAL_KIND;
  if (/^Trigger:[ \t]*email\b/mi.test(taskContent)) return 'email';
  if (new RegExp(`^Gate:[ \\t]*${DEADLINE_GATE}\\b`, 'mi').test(taskContent)) return 'deadline';
  return 'schedule';
}

/**
 * Section 8 of an agent's MEMORY.md: lines `- YYYY-MM-DD: what -- source`. Lines of
 * any other shape are ignored (the section may hold prose).
 * @param {string} memoryText
 * @returns {Array<{ date: string, what: string }>}
 */
export function parseDeadlines(memoryText) {
  const text = String(memoryText || '').replace(/\r\n/g, '\n');
  const start = text.search(/^## 8\./m);
  if (start < 0) return [];
  const rest = text.slice(start).split('\n').slice(1);
  const body = [];
  for (const line of rest) {
    if (/^## /.test(line)) break;
    body.push(line);
  }
  const out = [];
  for (const line of body) {
    const m = line.match(/^- (\d{4}-\d{2}-\d{2}): (.+)$/);
    if (m) out.push({ date: m[1], what: m[2].trim() });
  }
  return out;
}

/**
 * Whole days from `today` (YYYY-MM-DD) to `date` (YYYY-MM-DD); negative once past.
 * @param {string} today @param {string} date
 */
export function daysUntil(today, date) {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
}

/**
 * The part of a run's final message the owner sees: its last paragraph, trimmed.
 * @param {string} responseText
 * @returns {string} '' when the run said nothing
 */
export function finalAnswer(responseText) {
  const paras = String(responseText || '').replace(/\r\n/g, '\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return paras.length ? paras[paras.length - 1] : '';
}

/**
 * The owner's question of a finished run: its last `ASK: <question>` line (instructions step 5).
 * @param {string} responseText
 * @returns {string | null} null when the run asked nothing
 */
export function askOf(responseText) {
  const lines = String(responseText || '').replace(/\r\n/g, '\n').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^ASK:[ \t]*(\S.*?)\s*$/);
    if (m) return m[1];
  }
  return null;
}

/** @param {string} answer */
export const isSilent = (answer) => String(answer).trim() === SILENT;

/**
 * Monday-based ISO week key `YYYY-Www` of a date (local time).
 * @param {Date} d
 */
export function isoWeekKey(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((t.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/**
 * One INDEX.md line: `- <ISO time> | <kind> | <status> | <SILENT or first 80 chars>`.
 * @param {{ time: string, kind: string, status: string, answer: string }} run
 */
export function indexLine({ time, kind, status, answer }) {
  const text = isSilent(answer) ? SILENT : String(answer).replace(/\s+/g, ' ').trim().slice(0, 80);
  return `- ${time} | ${kind} | ${status} | ${text}`;
}

/** The status of a line that records a run that did NOT run: it does not use budget. */
export const SKIPPED_BUDGET = 'skipped: budget';

/**
 * How many runs INDEX.md records in the ISO week of `now`. A skipped line is not a run.
 * @param {string} indexText @param {Date} now
 */
export function runsThisWeek(indexText, now) {
  const week = isoWeekKey(now);
  let n = 0;
  for (const line of String(indexText || '').split(/\r?\n/)) {
    const m = line.match(/^- (\S+) \| [^|]+ \| ([^|]+?) \|/);
    if (!m || m[2].startsWith('skipped')) continue;
    const at = new Date(m[1]);
    if (!Number.isNaN(at.getTime()) && isoWeekKey(at) === week) n++;
  }
  return n;
}

/**
 * The agent's last RUN, from its runs/INDEX.md: the last line that records a run (a skipped line
 * is not one). This, not a wake task's `Last Run` field, is when the agent last ran: that field
 * is also set when a task is created, played or re-scheduled (WAKE_IDLE_STATUS above).
 * @param {string} indexText
 * @returns {{ at: string, kind: string, status: string } | null} null when it never ran
 */
export function lastRunOf(indexText) {
  const lines = String(indexText || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^- (\S+) \| ([^|]+?) \| ([^|]+?) \|/);
    if (!m || m[3].startsWith('skipped') || Number.isNaN(Date.parse(m[1]))) continue;
    return { at: m[1], kind: m[2], status: m[3] };
  }
  return null;
}

/** The text with ONE `Failure Reason:` line, last. @param {string} taskContent @param {string} reason */
function withFailureReason(taskContent, reason) {
  return `${taskContent.replace(/\n?^Failure Reason:.*$/gm, '').trimEnd()}\nFailure Reason: ${reason}\n`;
}

/**
 * A wake task (`Agent Wake:`) left `In Progress` by a supervisor that is gone. It is NEVER put
 * back to `Pending` (the next sweep would run the agent again, unasked, and again each time it
 * died): a Run now is Cancelled; a scheduled, mail or deadline wake-up ends `Failed` with the
 * reason, and its next slot, mail or deadline fires it like any failed wake-up. `Last Run` is
 * kept (the fire stamped it), or set when missing so the task is not due at once.
 * @param {string} taskContent @param {string} nowIso @param {string} reason
 */
export function deadWakeContent(taskContent, nowIso, reason) {
  if (isRunNowTask(taskContent)) return cancelRunNowContent(taskContent, reason);
  let out = updateFieldInContent(taskContent, 'Status', 'Failed');
  if (!parseTaskField(out, 'Last Run')) out = updateFieldInContent(out, 'Last Run', nowIso);
  return withFailureReason(out, `Wake-up did not finish: ${reason}`);
}

/**
 * A running wake task the owner stopped (the Tasks page's abort). Never `Cancelled` (the
 * scheduler and the trigger daemon register that inert: the wake-up would be off for good) and
 * never `Pending` (a sweep runs it): a Run now is Cancelled with the reason, any other wake-up
 * goes back to its idle state with its slot used.
 * @param {string} taskContent @param {string} nowIso
 */
export function abortedWakeContent(taskContent, nowIso) {
  if (isRunNowTask(taskContent)) return cancelRunNowContent(taskContent, 'the owner stopped it');
  const out = updateFieldInContent(taskContent, 'Status', WAKE_IDLE_STATUS);
  return parseTaskField(out, 'Last Run') ? out : updateFieldInContent(out, 'Last Run', nowIso);
}
