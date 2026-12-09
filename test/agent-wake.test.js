// The pure wake-up rules (scripts/core/agent-wake.js): what each wake_ key generates,
// and the parsers the supervisor and the deadline gate share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAgentFile } from '../scripts/core/agent-file.js';
import { parseTaskField, headerOf } from '../scripts/core/parse-task.js';
import { assertSchedule } from '../scripts/core/schedule-parser.js';
import { parseTriggerConfig } from '../scripts/core/trigger-parser.js';
import {
  wakeTasksFor, wakeKind, parseDeadlines, daysUntil, finalAnswer, isSilent, isoWeekKey,
  indexLine, runsThisWeek, ownedProjectsBlock, askOf, DEADLINE_GATE, WAKE_FILE_RE,
} from '../scripts/core/agent-wake.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = parseAgentFile(fs.readFileSync(path.join(ROOT, 'test/fixtures/agent-packs/studies-career/agent.md'), 'utf8')).frontmatter;
const NONE = { wake_schedule: '', wake_email: '', wake_email_account: '', wake_deadline_within: '' };

test('wakeTasksFor: no wake_ key makes no task', () => {
  assert.deepEqual(wakeTasksFor('x', NONE), []);
});

test('wakeTasksFor: one task per wake_schedule entry, each with its own Schedule line', () => {
  const tasks = wakeTasksFor('studies-career', { ...NONE, wake_schedule: 'daily 07:00; weekly sunday 18:00' });
  assert.deepEqual(tasks.map((t) => t.fileName), ['agent-studies-career-schedule-1.md', 'agent-studies-career-schedule-2.md']);
  assert.equal(parseTaskField(tasks[0].text, 'Schedule'), 'daily 07:00');
  assert.equal(parseTaskField(tasks[1].text, 'Schedule'), 'weekly sunday 18:00');
  for (const t of tasks) assertSchedule(parseTaskField(t.text, 'Schedule'));
});

test('wakeTasksFor: scheduled wake-ups never catch up (no surprise run when created or after downtime); the deadline task may', () => {
  const tasks = wakeTasksFor('x', { ...NONE, wake_schedule: 'weekly sunday 17:00', wake_deadline_within: '3d' });
  assert.equal(parseTaskField(tasks.find((t) => t.fileName.includes('schedule')).text, 'Catch Up'), 'no');
  assert.equal(parseTaskField(tasks.find((t) => t.fileName.includes('deadline')).text, 'Catch Up'), null);
});

test('wakeTasksFor: a single schedule entry has no number in its file name', () => {
  const [t] = wakeTasksFor('x', { ...NONE, wake_schedule: 'daily 07:00' });
  assert.equal(t.fileName, 'agent-x-schedule.md');
});

test('wakeTasksFor: wake_email makes an email trigger the trigger parser accepts', () => {
  const [t] = wakeTasksFor('studies-career', { ...NONE, wake_email: 'from:(examplecollege.edu)', wake_email_account: 'owner@example.com' });
  assert.equal(t.fileName, 'agent-studies-career-email.md');
  assert.equal(parseTaskField(t.text, 'Trigger'), 'email');
  assert.equal(parseTaskField(t.text, 'Trigger Account'), 'owner@example.com');
  assert.equal(parseTaskField(t.text, 'Trigger Match'), 'from:(examplecollege.edu)');
  const trigger = parseTriggerConfig(t.text);
  assert.equal(trigger.type, 'email');
});

test('wakeTasksFor: wake_email without an account is a bug, not a silent task', () => {
  assert.throws(() => wakeTasksFor('x', { ...NONE, wake_email: 'from:(a.edu)' }), /wake_email_account/);
});

test('wakeTasksFor: wake_deadline_within makes a daily task gated by the built-in deadline gate', () => {
  const [t] = wakeTasksFor('x', { ...NONE, wake_deadline_within: '3d' });
  assert.equal(t.fileName, 'agent-x-deadline.md');
  assert.equal(parseTaskField(t.text, 'Schedule'), 'daily 06:00');
  assert.equal(parseTaskField(t.text, 'Gate'), DEADLINE_GATE);
  assert.equal(wakeKind(t.text), 'deadline');
});

test('wakeTasksFor: every task has the generated header, the mark and the SILENT contract', () => {
  const tasks = wakeTasksFor('studies-career', FIXTURE);
  assert.equal(tasks.length, 4); // 2 schedules + email + deadline
  for (const { fileName, text } of tasks) {
    assert.match(fileName, WAKE_FILE_RE);
    assert.equal(parseTaskField(text, 'Status'), 'Completed'); // born idle, never Pending: test/agent-wake-born-idle.test.js
    assert.equal(parseTaskField(text, 'Agent'), 'studies-career');
    assert.equal(parseTaskField(text, 'Agent Wake'), 'studies-career');
    assert.ok(parseTaskField(text, 'Max Runtime'));
    assert.match(text, /<!-- Generated from AGENTS\/studies-career\/agent\.md -- do not edit; run node scripts\/agent-wake-sync\.js -->/);
    assert.match(text, /memory_write scope self/);
    assert.match(text, /exactly `SILENT`/);
    assert.match(text, /at most 100 words/);
    assert.match(headerOf(text), /Agent Wake: studies-career/);
  }
});

test('wakeKind: email, deadline or schedule from the task header', () => {
  const t = wakeTasksFor('studies-career', FIXTURE);
  assert.deepEqual(t.map((x) => wakeKind(x.text)), ['schedule', 'schedule', 'email', 'deadline']);
});

test('parseDeadlines: reads only `- YYYY-MM-DD: what` lines of section 8', () => {
  const memory = [
    '## 7. Recent journal', '- 2026-01-01: not a deadline', '',
    '## 8. Deadlines (agents: one per line)', '- 2026-12-01: CRS201 essay -- CourseSite', 'some prose',
    '- 2026-12-15: final exam -- owner said', '', '## 9. Other', '- 2027-01-01: no',
  ].join('\r\n');
  assert.deepEqual(parseDeadlines(memory), [
    { date: '2026-12-01', what: 'CRS201 essay -- CourseSite' },
    { date: '2026-12-15', what: 'final exam -- owner said' },
  ]);
  assert.deepEqual(parseDeadlines('## 1. x'), []);
});

test('daysUntil counts whole days, negative once past', () => {
  assert.equal(daysUntil('2026-11-17', '2026-11-20'), 3);
  assert.equal(daysUntil('2026-11-17', '2026-11-17'), 0);
  assert.equal(daysUntil('2026-11-17', '2026-11-10'), -7);
});

test('finalAnswer takes the last paragraph; SILENT is recognised', () => {
  assert.equal(finalAnswer('I checked.\n\nSILENT\n'), 'SILENT');
  assert.ok(isSilent(finalAnswer('work\n\n  SILENT  ')));
  assert.equal(finalAnswer('a\r\n\r\nCRS201 essay is due Friday (CourseSite).'), 'CRS201 essay is due Friday (CourseSite).');
  assert.equal(finalAnswer(''), '');
  assert.ok(!isSilent('SILENT but not really'));
});

test('indexLine: SILENT stays SILENT, anything else is cut to 80 chars on one line', () => {
  assert.equal(indexLine({ time: 'T', kind: 'email', status: 'Completed', answer: 'SILENT' }), '- T | email | Completed | SILENT');
  const long = indexLine({ time: 'T', kind: 'schedule', status: 'Completed', answer: `a\nb ${'x'.repeat(200)}` });
  assert.equal(long.split('|')[3].trim().length, 80);
  assert.ok(!long.includes('\n'));
});

test('isoWeekKey: Monday starts the week; Jan 1 can belong to the old year', () => {
  assert.equal(isoWeekKey(new Date(2026, 10, 16)), isoWeekKey(new Date(2026, 10, 22))); // Mon..Sun
  assert.notEqual(isoWeekKey(new Date(2026, 10, 22)), isoWeekKey(new Date(2026, 10, 23)));
  assert.equal(isoWeekKey(new Date(2027, 0, 1)), '2026-W53');
});

test('runsThisWeek counts this ISO week only and not skipped lines', () => {
  const now = new Date(2026, 10, 18, 12); // Wed 2026-11-18
  const at = (d, h = 9) => new Date(2026, 10, d, h).toISOString();
  const index = [
    `- ${at(9)} | schedule | Completed | old week`,
    `- ${at(16)} | schedule | Completed | SILENT`,
    `- ${at(17)} | email | Failed | x`,
    `- ${at(17, 10)} | email | skipped: budget | over`,
    'garbage line',
  ].join('\n');
  assert.equal(runsThisWeek(index, now), 2);
  assert.equal(runsThisWeek('', now), 0);
});

test('ownedProjectsBlock lists name, id and folder, or says none', () => {
  assert.match(ownedProjectsBlock([{ name: 'CRS201', id: 'crs102', directory: 'E:/x/psy' }]), /- CRS201 \(workspace crs102\): E:\/x\/psy/);
  assert.match(ownedProjectsBlock([]), /none/);
});

test('wakeTasksFor: every task tells the agent to ASK, not act, on an "Ask me first" item', () => {
  for (const { text } of wakeTasksFor('studies-career', FIXTURE)) {
    assert.match(text, /"Ask me first" list, do NOT do it/);
    assert.match(text, /`ASK: <one-sentence question>`/);
    assert.match(text, /answers in your own chat/);
  }
});

test('askOf: the last ASK: line of a final message, alone or after a suggestion; null without one', () => {
  assert.equal(askOf('ASK: May I email Prof. Lee about the extension?'), 'May I email Prof. Lee about the extension?');
  assert.equal(askOf('Essay due Friday (CourseSite).\nASK: Shall I book the library room?\n'), 'Shall I book the library room?');
  assert.equal(askOf('x\r\nASK:   spaced   \r\n'), 'spaced');
  assert.equal(askOf('ASK: first?\n\nmore work\n\nASK: second?'), 'second?');
  assert.equal(askOf('SILENT'), null);
  assert.equal(askOf(''), null);
  assert.equal(askOf('I will ASK: nothing, this line starts elsewhere'), null);
  assert.equal(askOf('ASK:'), null, 'an empty question is no question');
  assert.equal(askOf(undefined), null);
});

// ---- the weekly review of an OWNER asks for a 1-5 rating (plan step 23) ----

const RATE_ASK = 'ASK: Rate me 1-5 for this week, and which of these N suggestions did you use?';

test('weekly review prompt: an owner\'s weekly entry lists the last 7 days of suggestions and asks for the rating', () => {
  const tasks = wakeTasksFor('x', { ...NONE, kind: 'owner', wake_schedule: 'weekly sunday 18:00' });
  assert.equal(tasks.length, 1);
  assert.ok(tasks[0].text.includes(RATE_ASK), 'the exact ASK line');
  assert.match(tasks[0].text, /last 7 days/);
  assert.match(tasks[0].text, /runs\/INDEX\.md/);
});

test('weekly review prompt: only an owner\'s weekly entry; not daily, not another kind, not other wake keys', () => {
  const entries = (fm) => wakeTasksFor('x', { ...NONE, ...fm }).map((t) => t.text.includes('Rate me 1-5'));
  assert.deepEqual(entries({ kind: 'owner', wake_schedule: 'daily 07:00' }), [false]);
  assert.deepEqual(entries({ kind: 'specialist', wake_schedule: 'weekly sunday 18:00' }), [false]);
  assert.deepEqual(entries({ kind: 'system', wake_schedule: 'weekly sunday 20:00' }), [false]);
  assert.deepEqual(entries({ kind: 'owner', wake_schedule: 'daily 07:00; weekly sunday 18:00' }), [false, true], 'per entry');
  assert.deepEqual(entries({ kind: 'owner', wake_email: 'from:(a.edu)', wake_email_account: 'a@b.co', wake_deadline_within: '3d' }), [false, false]);
});
