/**
 * FAILURE TRIAGE -- the generic `On Error:` target, as a graph.
 *
 * TEMPLATE. Copy it with
 * `node scripts/new-automation.js failure-triage <name>`.
 *
 * ---------------------------------------------------------------------------
 * IT GATHERS, AND IT DIAGNOSES
 * ---------------------------------------------------------------------------
 *
 * The live task does two things: GATHER (read the failed task file, read the tail
 * of its `task.log`, read the last few `MEMORY/dead-letter.jsonl` records) and
 * then DIAGNOSE in three to five sentences -- what failed, the most likely root
 * cause, one concrete fix. The gathering is mechanical and `file:read` does it
 * exactly. The diagnosis is judgement, and `llm.ask` is now the instrument for it:
 * ONE turn, no tools, no session, on the evidence this run actually read.
 *
 * THE ESCAPE HATCH IS THE LOAD-BEARING PART, not a politeness. The live task
 * spends a whole sentence of step 3 on it, and the reason is worth keeping in
 * front of whoever edits the prompt below: a triage that always names a cause
 * trains the reader to believe it, so the third confident wrong answer at 3am is
 * the one that costs an hour. The prompt therefore demands "root cause unclear"
 * plus what else would be needed, in those words, whenever the evidence does not
 * support a conclusion -- and `failure-triage.test.ts` asserts both that the
 * prompt demands it and that an answer taking it survives into the report intact.
 *
 * A MODEL FAILURE FAILS THE RUN. Catching it and sending the evidence with an
 * apology attached is the kinder-looking and worse trade: it silently restores
 * the state this replaced, and nobody would ever learn that triage had stopped
 * thinking. A failed triage is recorded by the supervisor in the dead-letter
 * ledger, so the failure is visible; a report quietly missing its last section is
 * not. Note what that costs -- a provider outage means no triage message at all
 * for that failure, and the supervisor's own canned notification is what is left.
 *
 * Even the reporting half earns its place: the canned `[Task FAILED]` Telegram
 * message the supervisor already sends carries a bare status line, drops
 * `attempts` and the error text entirely, and only fires for High-priority tasks.
 *
 * ---------------------------------------------------------------------------
 * DECOMPOSED FROM `TASKS/SELF/failure-triage.md`
 * ---------------------------------------------------------------------------
 *
 * How a task points at it -- unchanged, and the whole reason this shape matters:
 *
 *     On Error: SELF/<your copy>.md
 *
 * The supervisor writes a dead-letter record to `MEMORY/dead-letter.jsonl` and
 * fires the named task with a `type: "error"` payload:
 *
 *     { "type": "error", "firedAt": "...",
 *       "messages": [ { "sourceTask": "...", "error": "...", "attempts": 2 } ] }
 *
 * THE DEPTH-1 CHAIN GUARD STILL APPLIES and is not this file's job: if this task
 * fails, the supervisor records it and fires nothing further. Do not give the
 * copy an `On Error:` of its own.
 *
 * WHY THE COPY'S TASK IS `Status: Completed`. It is fired-only. A Completed status
 * means the supervisor's scan never picks it up; the fire path flips it to Pending
 * for one run and it settles back. It has no `Schedule:` and no `Trigger:`.
 */

import { ctxOf, requireInput, step, trigger, workflow } from '../graph/authoring.ts';
import { defineAutomation } from '../graph/define.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'failure-triage';

// --- the editable chips -----------------------------------------------------

/** How much of the error string to carry into a chat message. */
const ERROR_CHARS = 400;

/** Where tasks live, RELATIVE TO YOUR DATA ROOT. `sourceTask` is a name under it. */
const TASKS_DIR = 'TASKS';

/**
 * The project name that means "no subfolder". `core/task-scanner.js` resolves
 * `General/x.md` to `TASKS/x.md` and everything else to `TASKS/<project>/x.md`;
 * this mirrors that, because an automation cannot import from `scripts/`.
 */
const DEFAULT_PROJECT = 'General';

/** The supervisor's own record of every exhausted task. */
const DEAD_LETTER = 'MEMORY/dead-letter.jsonl';

/** How many lines of the failing task's log to carry. The tail is where the error is. */
const LOG_TAIL_LINES = 20;

/** How many characters of any single gathered file to carry. Keeps a message readable. */
const EVIDENCE_CHARS = 900;

/**
 * WHAT THE MODEL IS ASKED, verbatim from the live task's step 3 -- including the
 * escape hatch, which is the one line here that must not be softened in a copy.
 * "root cause unclear" is quoted so the answer is greppable in the owner's chat
 * history, and "do not invent a cause" is the half that makes the escape usable:
 * without it a model reads "say when unclear" as advice and still guesses.
 */
const DIAGNOSIS_INSTRUCTIONS = [
  'A task in an automation system failed after exhausting its retries.',
  'Everything below is the evidence that was gathered for it: the failure record',
  'the supervisor wrote, the failing task file\'s frontmatter, the tail of its run',
  'log, and how often this same task has landed in the dead-letter ledger before.',
  '',
  'Write 3 to 5 sentences of plain ASCII text -- no markdown, no headings, no',
  'bullet list -- covering, in this order:',
  '  1. WHAT failed.',
  '  2. The MOST LIKELY root cause.',
  '  3. ONE concrete suggested fix.',
  '',
  'Be truthful above all. If the evidence below does not support a conclusion,',
  'say "root cause unclear" and state what additional information would settle it.',
  'Do not invent a cause, and do not describe evidence that is not below.',
].join('\n');

interface Failure {
  readonly sourceTask?: string;
  readonly error?: string;
  readonly attempts?: number;
}

/** One failure with everything the gather step could find about it. */
interface Evidence {
  readonly failure: Failure;
  readonly task: { at: string; text: string } | null;
  readonly log: { at: string; text: string } | null;
  readonly seenBefore: string;
}

/** `SELF/foo.md` -> `TASKS/SELF/foo.md`; `General/foo.md` -> `TASKS/foo.md`. */
function taskPathOf(name: string): string {
  const parts = name.replace(/\\/g, '/').split('/');
  if (parts.length === 1) return `${TASKS_DIR}/${parts[0]}`;
  const project = parts[0] ?? '';
  const rest = parts.slice(1).join('/');
  return project === DEFAULT_PROJECT ? `${TASKS_DIR}/${rest}` : `${TASKS_DIR}/${project}/${rest}`;
}

/** `TASKS/SELF/foo.md` -> `TASKS/SELF/foo_output`, matching `getTaskOutputDir`. */
function outputDirOf(name: string): string {
  return taskPathOf(name).replace(/\.md$/, '_output');
}

/** A task's dated run directories, newest last. Ignores `STATE.md` and `runs.jsonl`. */
const DATED = /^\d{4}-\d{2}-\d{2}$/;

/** The last N lines of a text blob, trimmed to a budget. */
function tail(text: string, lines: number, chars: number): string {
  const kept = text.split('\n').filter((l) => l.trim() !== '').slice(-lines).join('\n');
  return kept.length > chars ? `...${kept.slice(-chars)}` : kept;
}

/**
 * The frontmatter of a task file -- the flat `Key: Value` block before the first
 * blank line after the title. Not the body: a task's description can be pages
 * long, and what triage needs is which agent, which schedule, which priority.
 */
function frontmatter(text: string): string {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (/^#{1,2}\s/.test(line)) continue;
    if (/^[A-Za-z][A-Za-z ]*:\s/.test(line)) out.push(line.trim());
    else if (out.length > 0 && line.trim() === '') break;
  }
  return out.join('\n');
}

/**
 * How many times this task appears in the dead-letter ledger, and when it last
 * did. A COUNT, not a diagnosis -- but "this is the ninth time" is the single
 * most useful fact triage can carry, and it is the one nobody has when they read
 * a failure notification in isolation.
 */
function history(jsonl: string, task: string): string {
  const hits: string[] = [];
  for (const line of jsonl.split('\n')) {
    if (line.trim() === '' || !line.includes(task)) continue;
    try {
      const record = JSON.parse(line) as { task?: string; sourceTask?: string; at?: string; firedAt?: string };
      // Matched on the FIELD rather than on the raw line: a task named in some
      // other record's error text is not a failure of that task.
      if (record.task !== task && record.sourceTask !== task) continue;
      hits.push(record.at ?? record.firedAt ?? '(no timestamp)');
    } catch {
      // A malformed line is skipped rather than failing triage. This ledger is
      // append-only from several writers and a torn last line is normal; refusing
      // to report a failure because its history file has a bad line would be the
      // instrument breaking the report.
      continue;
    }
  }
  if (hits.length === 0) return 'no earlier dead-letter record for this task';
  return `${hits.length} earlier dead-letter record(s), most recent ${hits[hits.length - 1]}`;
}

/**
 * One failure's evidence as plain lines. Every field is stated as ABSENT rather
 * than defaulted -- a missing `attempts` reported as 0 would say the task never
 * ran, which is a different failure, and a model told that would diagnose it.
 *
 * ONE renderer, used TWICE on purpose: the model reads exactly the bytes the
 * owner reads. A second, richer rendering for the prompt is how the report and
 * the diagnosis start disagreeing about what the log said.
 */
function evidenceLines(f: Evidence): string[] {
  const lines = [
    `task:     ${f.failure.sourceTask ?? '(not named in the event)'}`,
    `attempts: ${typeof f.failure.attempts === 'number' ? f.failure.attempts : '(not recorded)'}`,
    `error:    ${(f.failure.error ?? '(no error text)').slice(0, ERROR_CHARS)}`,
    `history:  ${f.seenBefore}`,
  ];
  if (f.task) {
    lines.push('', `-- ${f.task.at}`, f.task.text || '(no frontmatter found)');
  }
  if (f.log) {
    lines.push('', `-- ${f.log.at} (last ${LOG_TAIL_LINES} lines)`, f.log.text || '(empty)');
  }
  return lines;
}

export default defineAutomation({
  id: ID,
  label: 'Failure triage',

  // `llm:pi` is the backend the evidence below is SHIPPED TO, which is the only
  // thing that declaration bounds and the reason it is not just "llm": the error
  // text and log tail of the owner's own tasks leave this machine on this line.
  uses: ['file:read', 'notify', 'llm:pi'],

  build({ file, notify, sink, llm }) {
    /**
     * READ IT IF IT IS THERE, and say so when it is not.
     *
     * The only place in these templates where a caught read is right, and the
     * reason is specific to this automation: its job is to REPORT A FAILURE, and
     * losing that report because a log was rotated or a task file was renamed
     * would be the instrument breaking the very message it exists to send. So
     * every piece of evidence is optional and its absence is printed, exactly as
     * `daily-brief` prints "calendar unavailable" per account rather than aborting.
     */
    const maybe = (relPath: string) => file.read(relPath).then(
      (text) => ({ text, why: '' }),
      (err: Error) => ({ text: '', why: `not readable (${String(err.message).slice(0, 80)})` }),
    );

    /** The newest `task.log` a task has, dated run directory or flat. */
    const latestLog = async (sourceTask: string) => {
      const dir = outputDirOf(sourceTask);
      const entries = await file.list(dir).catch(() => [] as string[]);
      const dated = entries.filter((e) => DATED.test(e)).sort();
      const newest = dated[dated.length - 1];
      // A SCHEDULED task's log is in today's dated subdir; an unscheduled task's
      // output dir IS its run dir, so the log sits flat. Try the specific case
      // first and fall back to the general one -- and report which was read, so
      // "the log was empty" and "there was no log" stay different answers.
      if (newest !== undefined) {
        const found = await maybe(`${dir}/${newest}/task.log`);
        if (found.why === '') return { ...found, from: `${dir}/${newest}/task.log` };
      }
      const flat = await maybe(`${dir}/task.log`);
      return { ...flat, from: `${dir}/task.log` };
    };

    return workflow(ID, 'Failure triage', [
      trigger('task-failed'),

      // 1. READ THE DEAD LETTER, and refuse anything that is not one.
      //
      //    A scheduled or manual fire arrives with a null payload. Reporting a
      //    failure that did not happen is worse than reporting nothing, so this
      //    stops at the first node and the run is recorded as Failed with the
      //    reason in `result.json`.
      step('read', { after: ['task-failed'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const payload = c.event.payload as { type?: string; messages?: Failure[] } | null;
        if (!payload || payload.type !== 'error') {
          throw new Error(
            `${ID} expects an error branch event, but this run fired with ` +
            `${payload === null ? 'no payload at all' : `type "${payload.type}"`}. ` +
            'Point a task at it with `On Error: <this task>` rather than scheduling it.',
          );
        }
        const failures = Array.isArray(payload.messages) ? payload.messages : [];
        if (failures.length === 0) {
          throw new Error(`${ID} fired on an error event carrying no failure record.`);
        }
        return failures;
      }),

      // 2. GATHER THE EVIDENCE the live task's steps 1 and 2 describe: the failing
      //    task's own frontmatter, the tail of its most recent log, and how often
      //    it has landed in the dead-letter ledger before. Every read is optional
      //    -- see `maybe` above for why that is right HERE and nowhere else.
      step('investigate', { after: ['read'] }, async (ctx) => {
        const failures = requireInput(ctx, 'read') as Failure[];
        const ledger = await maybe(DEAD_LETTER);
        return Promise.all(failures.map(async (f) => {
          if (!f.sourceTask) {
            return { failure: f, task: null, log: null, seenBefore: 'no task name in the event' };
          }
          const [taskFile, log] = await Promise.all([
            maybe(taskPathOf(f.sourceTask)),
            latestLog(f.sourceTask),
          ]);
          return {
            failure: f,
            task: taskFile.why === ''
              ? { at: taskPathOf(f.sourceTask), text: frontmatter(taskFile.text) }
              : { at: taskPathOf(f.sourceTask), text: taskFile.why },
            log: { at: log.from, text: log.why === '' ? tail(log.text, LOG_TAIL_LINES, EVIDENCE_CHARS) : log.why },
            seenBefore: ledger.why === '' ? history(ledger.text, f.sourceTask) : `${DEAD_LETTER} ${ledger.why}`,
          };
        }));
      }),

      // 3. DIAGNOSE -- the live task's step 3, as ONE model turn.
      //
      //    ONE call per RUN, not one per failure: a dead-letter event usually
      //    carries a single record, and batching the rare multiple keeps the
      //    spend and the ninety-second bound proportional to the event rather
      //    than to how badly the night went.
      //
      //    The prompt is bounded by the gather step, not here: the error is
      //    already cut to ERROR_CHARS and the log to LOG_TAIL_LINES /
      //    EVIDENCE_CHARS. Widen those and you widen what leaves this machine.
      step('diagnose', { after: ['investigate'] }, async (ctx) => {
        const found = requireInput(ctx, 'investigate') as Evidence[];
        const prompt = [
          DIAGNOSIS_INSTRUCTIONS,
          ...found.flatMap((f) => ['', ...evidenceLines(f)]),
        ].join('\n');
        // NOT CAUGHT. See the header: a caught model failure would send the
        // evidence with the diagnosis quietly missing, which is the state this
        // step exists to end, and nothing would report that it had come back.
        const diagnosis = await llm.ask(prompt);
        return diagnosis.trim();
      }),

      // 4. REPORT: the same evidence the model read, then what it made of it.
      //    Printed in that order so the reader can check the verdict against the
      //    facts without leaving the message.
      step('compose', { after: ['investigate', 'diagnose'] }, async (ctx) => {
        const found = requireInput(ctx, 'investigate') as Evidence[];
        const diagnosis = requireInput(ctx, 'diagnose') as string;

        const lines = ['[exsecai triage] a task failed after its retries.'];
        for (const f of found) {
          lines.push('');
          lines.push(...evidenceLines(f));
        }
        lines.push('');
        // VERBATIM, and labelled as a model's reading rather than as a finding.
        // The answer may say "root cause unclear" -- that is a correct outcome
        // the prompt asks for by name, so nothing here may dress it up.
        lines.push('-- diagnosis (one model turn over the evidence above)');
        lines.push(diagnosis);
        return lines.join('\n');
      }),

      // 5. RECORD, THEN TELL. Keyed on the event, whose id is a hash of the
      //    payload including `firedAt` -- so two failures of the same task an hour
      //    apart are two events, and a re-fire of one is not.
      step('record', { after: ['compose'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const report = requireInput(ctx, 'compose') as string;
        await sink(c.key('triage'), report);
        return report;
      }),

      step('tell-me', { after: ['record'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const report = requireInput(ctx, 'record') as string;
        const result = await notify(c.key('triage'), report);
        return result.sent ? 'sent' : `not sent: ${result.reason}`;
      }),
    ]);
  },
});
