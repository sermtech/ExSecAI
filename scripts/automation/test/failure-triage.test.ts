/**
 * `failure-triage` -- the behavioural test it never had, written when the
 * template stopped GATHERING evidence and started DIAGNOSING it.
 *
 * `test/automation-templates.test.js` proves it copies, loads and plans --
 * structure. `example-automations.test.ts` proves the other decomposed templates
 * behave the way the owner's live tasks describe. This file does that job for
 * triage, and the claim it has to carry is narrower and sharper than "it sends a
 * message": the live task
 * (`TASKS/SELF/failure-triage.md` step 3) demands a diagnosis that says
 * "root cause unclear" WHEN THE EVIDENCE DOES NOT SUPPORT ONE. A triage that
 * always names a cause is worse than no triage, because after the third confident
 * wrong answer at 3am the reader stops reading. So the escape hatch is asserted
 * twice over -- that the prompt demands it, and that an answer taking it survives
 * into the report unchanged.
 *
 * NO REAL MODEL CALL HAPPENS HERE. `llm` is injected and RECORDS its prompts, so
 * every assertion below is about wiring and about what reached the model.
 * `test/manual/live-automation-llm.mjs --real` is what proves the capability.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { execute } from '../src/run/execute.ts';
import type { AutomationCapabilities, NotifyResult } from '../src/graph/define.ts';
import type { Workflow } from '../src/graph/authoring.ts';

import triage from '../src/automations/failure-triage.declared.ts';

const TASK = 'Work/foo.md';
const TASK_FILE = 'TASKS/Work/foo.md';
const LOG_FILE = 'TASKS/Work/foo_output/task.log';
const DEAD_LETTER = 'MEMORY/dead-letter.jsonl';

/** Distinctive enough that finding it in a prompt cannot be a coincidence. */
const ERROR_TEXT = 'spawn uv ENOENT';
const LOG_LINE = 'connect ECONNREFUSED 127.0.0.1:11434';
const FRONTMATTER_LINE = 'Agent: RESEARCHER';

const FILES: Record<string, string> = {
  [TASK_FILE]: [
    '# Task: Foo',
    '',
    'Status: Failed',
    'Priority: High',
    FRONTMATTER_LINE,
    '',
    '## Instructions',
    '',
    'Body prose that triage has no business carrying into a prompt.',
  ].join('\n'),
  [LOG_FILE]: [
    '[10:00:01] starting',
    `[10:00:02] ${LOG_LINE}`,
    '[10:00:03] giving up',
  ].join('\n'),
  [DEAD_LETTER]: [
    JSON.stringify({ task: TASK, at: '2026-09-01T00:00:00.000Z' }),
    JSON.stringify({ task: 'Other/bar.md', at: '2026-09-02T00:00:00.000Z' }),
    JSON.stringify({ task: TASK, at: '2026-09-08T00:00:00.000Z' }),
  ].join('\n'),
};

const errorEvent = (over: Record<string, unknown> = {}) => ({
  id: 'err:foo:1',
  at: '2026-09-11T10:00:04.000Z',
  payload: {
    type: 'error',
    firedAt: '2026-09-11T10:00:04.000Z',
    messages: [{ sourceTask: TASK, error: ERROR_TEXT, attempts: 2, ...over }],
  },
});

/**
 * A capability set that RECORDS -- prompts included, which is the whole point:
 * asserting on the composed report alone cannot tell "the model was given the
 * log" from "the model was given the task name and made something up".
 */
function harness(options: { answer?: string | (() => never); files?: Record<string, string> } = {}) {
  const notified: { key: string; text: string }[] = [];
  const written: { key: string; summary: string }[] = [];
  const prompts: string[] = [];
  const spentKeys = new Set<string>();
  const files = new Map<string, string>(Object.entries(options.files ?? FILES));

  const caps: AutomationCapabilities = {
    account: null,
    google: async () => { throw new Error('triage makes no google call'); },
    sink: async (key, summary) => {
      if (spentKeys.has(`sink:${key}`)) return;
      spentKeys.add(`sink:${key}`);
      written.push({ key, summary });
    },
    notify: async (key, text): Promise<NotifyResult> => {
      if (spentKeys.has(`notify:${key}`)) return { sent: false, reason: 'already-notified' };
      spentKeys.add(`notify:${key}`);
      notified.push({ key, text });
      return { sent: true };
    },
    state: {
      read: async () => ({}),
      write: async () => { throw new Error('triage remembers nothing across runs'); },
    },
    file: {
      read: async (relPath) => {
        const found = files.get(relPath);
        if (found === undefined) throw new Error(`ENOENT: no such file, open '${relPath}'`);
        return found;
      },
      write: async () => { throw new Error('triage declares file:read only'); },
      list: async (relDir) => {
        const prefix = relDir === '' || relDir === '.' ? '' : `${relDir}/`;
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (!key.startsWith(prefix)) continue;
          const first = key.slice(prefix.length).split('/')[0];
          if (first !== undefined && first !== '') names.add(first);
        }
        if (names.size === 0 && prefix !== '') throw new Error(`ENOENT: no such directory, scandir '${relDir}'`);
        return [...names].sort();
      },
    },
    agent: async () => { throw new Error('triage runs no agent session'); },
    table: {
      read: async () => { throw new Error('table not expected'); },
      lookup: async () => { throw new Error('table not expected'); },
      append: async () => { throw new Error('table not expected'); },
      upsert: async () => { throw new Error('table not expected'); },
    },
    publish: async () => { throw new Error('publish not expected'); },
    http: { request: async () => { throw new Error('http not expected'); } },
    ask: async () => { throw new Error('ask not expected'); },
    llm: {
      ask: async (prompt: string) => {
        prompts.push(prompt);
        const answer = options.answer ?? 'The task failed because uv is not on PATH. Install it.';
        if (typeof answer === 'function') return answer();
        return answer;
      },
      choose: async () => { throw new Error('triage asks an open question, not a closed one') },
    },
  };

  return { caps, notified, written, prompts, files };
}

const run = (h: ReturnType<typeof harness>, event = errorEvent()) =>
  execute(triage.build(h.caps) as Workflow, {}, event, 'r1');

// ---------------------------------------------------------------------------

test('triage: the model\'s diagnosis reaches the report and the owner', async () => {
  const h = harness({ answer: 'The run died before its first tool call. Most likely uv is absent from PATH.' });
  const r = await run(h);

  assert.equal(r.outcomes['diagnose'], 'ok');
  assert.equal(r.outcomes['tell-me'], 'ok');
  assert.equal(h.prompts.length, 1, 'ONE turn per run, not one per piece of evidence');
  assert.match(h.notified[0]!.text, /Most likely uv is absent from PATH\./);
  assert.match(h.written[0]!.summary, /Most likely uv is absent from PATH\./,
    'the durable record carries it too, not just the message');
});

test('triage: the EVIDENCE reaches the model, not just the task name', async () => {
  // The assertion that separates a real diagnosis from a plausible-sounding one.
  // If the prompt carries only "Work/foo.md failed", any answer it gives is
  // invention, and the composed report would read exactly the same.
  const h = harness();
  await run(h);

  const prompt = h.prompts[0]!;
  assert.match(prompt, /Work\/foo\.md/, 'which task');
  assert.match(prompt, /spawn uv ENOENT/, 'the error the supervisor recorded');
  assert.match(prompt, /attempts: 2/, 'how many tries were made');
  assert.match(prompt, /Agent: RESEARCHER/, 'the failing task\'s frontmatter');
  assert.match(prompt, /connect ECONNREFUSED 127\.0\.0\.1:11434/, 'the tail of its log');
  assert.match(prompt, /2 earlier dead-letter record\(s\)/, 'and how often this has happened before');
  assert.doesNotMatch(prompt, /Body prose that triage has no business/,
    'the task BODY is not evidence -- frontmatter only, as the gather step already decided');
});

test('triage: the prompt DEMANDS the "root cause unclear" escape', async () => {
  // Not a nicety. The live task's step 3 spends a whole sentence on it because a
  // triage that always names a cause trains the reader to believe it. A prompt
  // that only asks for "the root cause" gets one every time.
  const h = harness();
  await run(h);

  const prompt = h.prompts[0]!;
  assert.match(prompt, /root cause unclear/, 'the exact words the live task asks for');
  assert.match(prompt, /do not invent/i, 'and the instruction not to fill the gap');
});

test('triage: an UNCLEAR verdict survives into the report unchanged', async () => {
  // The path that must not be quietly upgraded into a confident answer by the
  // composition step wrapping it in "Diagnosis:".
  const h = harness({
    answer: 'The task failed after 2 attempts with "spawn uv ENOENT". Root cause unclear: '
      + 'the log ends before any command ran. The PATH the supervisor spawned with would settle it.',
  });
  const r = await run(h);

  assert.equal(r.outcomes['tell-me'], 'ok');
  assert.match(h.notified[0]!.text, /Root cause unclear: the log ends before any command ran\./);
  assert.match(h.notified[0]!.text, /would settle it\./, 'including what it says is still needed');
});

test('triage: a model that FAILS fails the run -- no triage without a diagnosis', async () => {
  // The alternative -- catching it and sending the evidence with an apology --
  // looks kinder and is the worse trade: it re-creates the exact state this
  // change removed, silently, and nothing would ever fail to tell anyone. A
  // failed triage is recorded in the dead-letter ledger by the supervisor, so
  // the failure is visible; a triage with a missing section is not.
  const h = harness({ answer: () => { throw new Error('llm call timed out after 90000ms (llm:pi)'); } });

  await assert.rejects(() => run(h), /llm call timed out after 90000ms/);
  assert.deepEqual(h.notified, [], 'nothing was sent');
  assert.deepEqual(h.written, [], 'and nothing was recorded as a triage');
});

test('triage: the declaration names the backend the prompt is shipped to', () => {
  assert.deepEqual([...(triage.uses ?? [])], ['file:read', 'notify', 'llm:pi']);
});

test('triage: a non-error fire is still refused before any model is asked', () => {
  // The guard that predates this change, re-asserted because a model call is now
  // downstream of it: a scheduled fire must not spend a turn asking about a
  // failure that did not happen.
  const h = harness();
  return assert.rejects(
    () => execute(triage.build(h.caps) as Workflow, {}, { id: 'tick', at: '2026-09-11T10:00:00.000Z', payload: null }, 'r1'),
    /expects an error branch event/,
  ).then(() => {
    assert.deepEqual(h.prompts, [], 'no turn was spent');
  });
});
