/**
 * memory-edit.js: the pure text edits behind memory_write scope self/project.
 * Every function takes the text and an injected `now`; none touches the disk.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendEntry, rewriteSection, addDeadline, removeDeadline, remember,
  newTopic, appendTopicEntry, closeTopic, indexTopic, removeTopicIndex,
  rolloverJournal, journalFileText,
} from '../scripts/core/memory-edit.js';
import { newAgentMemoryText, validateAgentMemory } from '../scripts/core/agent-memory.js';

const NOW = new Date(2026, 10, 17, 9, 5); // 2026-11-17 09:05 local
const base = () => newAgentMemoryText('boss', 'Runs things.', '2026-11-17');
const lines = (t) => t.split(/\r?\n/);
/** The lines of section `n` (heading excluded), blanks dropped. */
function section(text, n) {
  const ls = lines(text);
  const at = ls.findIndex((l) => l.startsWith(`## ${n}. `));
  const rest = ls.slice(at + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end === -1 ? rest : rest.slice(0, end)).filter(Boolean);
}

test('appendEntry puts the newest entry first, dated', () => {
  let t = appendEntry(base(), 3, 'first lesson', new Date(2026, 10, 1));
  t = appendEntry(t, 3, 'second lesson', NOW);
  assert.deepEqual(section(t, 3), ['- 2026-11-17: second lesson', '- 2026-11-01: first lesson']);
  assert.deepEqual(validateAgentMemory(t), []);
});

test('appendEntry in section 7 stamps date and time', () => {
  const t = appendEntry(base(), 7, 'ran the check -- ok', NOW);
  assert.deepEqual(section(t, 7), ['- 2026-11-17 09:05: ran the check -- ok']);
});

test('a dated entry refuses text that already starts with a date (it is stamped for you)', () => {
  for (const text of ['2026-11-18: lesson', '2026-11-18 -- lesson', ' 2026-11-18 lesson', '2026-11-18']) {
    assert.throws(() => appendEntry(base(), 3, text, NOW), /starts with a date/);
    assert.throws(() => appendEntry(base(), 7, text, NOW), /starts with a date/);
  }
  const topic = newTopic('t1', 'A topic', 'what it is', NOW);
  assert.throws(() => appendTopicEntry(topic, '2026-11-18: x', NOW), /starts with a date/);
  // a date later in the text is fine
  assert.deepEqual(section(appendEntry(base(), 3, 'moved the deadline to 2026-12-01', NOW), 3),
    ['- 2026-11-17: moved the deadline to 2026-12-01']);
});

test('appendEntry refuses a section that has its own op, and a bad number', () => {
  assert.throws(() => appendEntry(base(), 2, 'x', NOW), /rewrite_state/);
  assert.throws(() => appendEntry(base(), 6, 'x', NOW), /remember/);
  assert.throws(() => appendEntry(base(), 8, 'x', NOW), /add_deadline/);
  assert.throws(() => appendEntry(base(), 5, 'x', NOW), /open_topic/);
  assert.throws(() => appendEntry(base(), 9, 'x', NOW), /section/);
  assert.throws(() => appendEntry(base(), 3, 'two\nlines', NOW), /one line/);
  assert.throws(() => appendEntry(base(), 3, '  ', NOW), /empty/);
});

test('every function throws on a missing section', () => {
  const noSeven = base().replace(/## 7\. [^\n]*\n/, '');
  assert.throws(() => appendEntry(noSeven, 7, 'x', NOW), /section 7/);
  const noEight = base().replace(/## 8\. [^\n]*\n/, '');
  assert.throws(() => addDeadline(noEight, '2026-12-01', 'x', 'y'), /section 8/);
  assert.throws(() => removeDeadline(noEight, '2026-12-01', 'x'), /section 8/);
  const noSix = base().replace(/## 6\. [^\n]*\n/, '');
  assert.throws(() => remember(noSix, 'x', NOW), /section 6/);
  const noTwo = base().replace(/## 2\. [^\n]*\n/, '');
  assert.throws(() => rewriteSection(noTwo, 2, 'x'), /section 2/);
  const noFive = base().replace(/## 5\. [^\n]*\n/, '');
  assert.throws(() => indexTopic(noFive, 'a', 'b', 'active', NOW), /section 5/);
  assert.throws(() => removeTopicIndex(noFive, 'a'), /section 5/);
  assert.throws(() => rolloverJournal(noSeven), /section 7/);
});

test('rewriteSection replaces section 2 only, and leaves the rest alone', () => {
  let t = appendEntry(base(), 3, 'keep me', NOW);
  t = rewriteSection(t, 2, 'Goal A: on track.\nGoal B: blocked.');
  assert.deepEqual(section(t, 2), ['Goal A: on track.', 'Goal B: blocked.']);
  assert.deepEqual(section(t, 3), ['- 2026-11-17: keep me']);
  const again = rewriteSection(t, 2, 'only one now');
  assert.deepEqual(section(again, 2), ['only one now']);
  assert.deepEqual(validateAgentMemory(again), []);
});

test('rewriteSection throws for any section but 2', () => {
  for (const n of [1, 3, 4, 5, 6, 7, 8]) assert.throws(() => rewriteSection(base(), n, 'x'), /only section 2/);
});

test('addDeadline keeps section 8 sorted soonest first', () => {
  let t = addDeadline(base(), '2026-12-15', 'final exam', 'CourseSite');
  t = addDeadline(t, '2026-11-20', 'essay', 'owner said');
  t = addDeadline(t, '2027-01-02', 'renew', 'email');
  t = addDeadline(t, '2026-12-15', 'second exam thing', 'calendar');
  assert.deepEqual(section(t, 8), [
    '- 2026-11-20: essay -- owner said',
    '- 2026-12-15: final exam -- CourseSite',
    '- 2026-12-15: second exam thing -- calendar',
    '- 2027-01-02: renew -- email',
  ]);
});

test('addDeadline rejects an invalid date and a missing source', () => {
  assert.throws(() => addDeadline(base(), '2026-02-30', 'x', 'y'), /date/);
  assert.throws(() => addDeadline(base(), 'tomorrow', 'x', 'y'), /date/);
  assert.throws(() => addDeadline(base(), '2026-12-01', 'x', ''), /source/);
  assert.throws(() => addDeadline(base(), '2026-12-01', 'a\nb', 'y'), /one line/);
});

test('removeDeadline removes the matching line, and throws when none matches', () => {
  let t = addDeadline(base(), '2026-12-15', 'final exam', 'CourseSite');
  t = addDeadline(t, '2026-11-20', 'essay', 'owner said');
  t = removeDeadline(t, '2026-12-15', 'final exam');
  assert.deepEqual(section(t, 8), ['- 2026-11-20: essay -- owner said']);
  assert.throws(() => removeDeadline(t, '2026-12-15', 'final exam'), /no deadline/);
  assert.throws(() => removeDeadline(t, '2026-13-01', 'x'), /date/);
});

test('remember writes the owner words, quoted and dated, newest first', () => {
  let t = remember(base(), 'I do not eat pork', new Date(2026, 10, 1));
  t = remember(t, 'call me Owner', NOW);
  assert.deepEqual(section(t, 6), ['- 2026-11-17: "call me Owner"', '- 2026-11-01: "I do not eat pork"']);
});

test('CRLF input keeps CRLF, with no bare LF added', () => {
  const crlf = base().replace(/\n/g, '\r\n');
  const outs = [
    appendEntry(crlf, 3, 'x', NOW),
    rewriteSection(crlf, 2, 'a\nb'),
    addDeadline(crlf, '2026-12-01', 'x', 'y'),
    remember(crlf, 'w', NOW),
    indexTopic(crlf, 'a', 'b', 'active', NOW),
  ];
  for (const t of outs) {
    assert.ok(t.includes('\r\n'));
    assert.ok(!/[^\r]\n/.test(t), 'a bare LF crept in');
  }
  const topic = newTopic('t1', 'T', 'sum', NOW).replace(/\n/g, '\r\n');
  for (const t of [appendTopicEntry(topic, 'e', NOW), closeTopic(topic, 'done', NOW)]) {
    assert.ok(!/[^\r]\n/.test(t), 'a bare LF crept into a topic file');
  }
});

test('topic lifecycle: new, entries newest first, close, index line follows', () => {
  let topic = newTopic('crs102-fall', 'CRS201 fall 2026', 'Course notes.', new Date(2026, 10, 3), '2026-12-15');
  assert.match(topic, /^---\ntopic: crs102-fall\nstatus: active\nopened: 2026-11-03\nupdated: 2026-11-03\ncloses: 2026-12-15\n---\n# CRS201 fall 2026\n/);
  assert.match(topic, /## Summary[^\n]*\nCourse notes\./);
  topic = appendTopicEntry(topic, 'read ch 1', new Date(2026, 10, 4));
  topic = appendTopicEntry(topic, 'read ch 2', NOW);
  const ls = lines(topic);
  const at = ls.findIndex((l) => l.startsWith('## Entries'));
  assert.equal(ls[at + 1], '- 2026-11-17: read ch 2');
  assert.equal(ls[at + 2], '- 2026-11-04: read ch 1');
  assert.match(topic, /updated: 2026-11-17/);
  topic = closeTopic(topic, 'Passed.', NOW);
  assert.match(topic, /status: closed/);
  assert.match(topic, /## Outcome[^\n]*\nPassed\./);
  assert.throws(() => appendTopicEntry(topic, 'late', NOW), /closed/);
  assert.throws(() => closeTopic(topic, 'again', NOW), /closed/);

  let mem = indexTopic(base(), 'crs102-fall', 'CRS201 fall 2026', 'active', new Date(2026, 10, 3));
  assert.deepEqual(section(mem, 5), ['- 2026-11-03: `MEMORY/crs102-fall.md` -- active -- CRS201 fall 2026']);
  mem = indexTopic(mem, 'crs102-fall', null, 'closed', NOW);
  assert.deepEqual(section(mem, 5), ['- 2026-11-17: `MEMORY/crs102-fall.md` -- closed -- CRS201 fall 2026']);
  mem = indexTopic(mem, 'other', 'Other thing', 'active', NOW);
  assert.equal(section(mem, 5).length, 2);
  mem = removeTopicIndex(mem, 'crs102-fall');
  assert.deepEqual(section(mem, 5), ['- 2026-11-17: `MEMORY/other.md` -- active -- Other thing']);
  assert.throws(() => removeTopicIndex(mem, 'crs102-fall'), /no section 5 line/);
  assert.throws(() => indexTopic(base(), 'new', null, 'active', NOW), /one-line/);
});

test('topic names must be plain segments; bad dates and statuses throw', () => {
  for (const bad of ['../x', 'a/b', 'a b', '', '..', 'x\\y']) {
    assert.throws(() => newTopic(bad, 'T', 's', NOW), /topic/);
    assert.throws(() => indexTopic(base(), bad, 'l', 'active', NOW), /topic/);
    assert.throws(() => removeTopicIndex(base(), bad), /topic/);
  }
  assert.throws(() => newTopic('ok', 'T', 's', NOW, '2026-02-31'), /date/);
  assert.throws(() => indexTopic(base(), 'ok', 'l', 'paused', NOW), /status/);
  assert.throws(() => appendTopicEntry('no frontmatter', 'x', NOW), /frontmatter|Entries/);
});

test('rolloverJournal moves entries past the tenth (the oldest) into per-month groups', () => {
  let t = base();
  for (let i = 1; i <= 12; i++) {
    t = appendEntry(t, 7, `run ${i}`, new Date(2026, i <= 2 ? 9 : 10, i, 8, 0));
  }
  const { text, moved } = rolloverJournal(t);
  assert.equal(section(text, 7).length, 10);
  assert.equal(section(text, 7)[0], '- 2026-11-12 08:00: run 12');
  assert.deepEqual(moved, [
    { month: '2026-10', lines: ['- 2026-10-02 08:00: run 2', '- 2026-10-01 08:00: run 1'] },
  ]);
  assert.deepEqual(rolloverJournal(text).moved, []);
});

test('journalFileText creates a month file or adds to the top of one', () => {
  const made = journalFileText(null, '2026-10', ['- 2026-10-02 08:00: run 2', '- 2026-10-01 08:00: run 1']);
  assert.match(made, /^# Journal -- 2026-10\n\n- 2026-10-02 08:00: run 2\n- 2026-10-01 08:00: run 1\n$/);
  const more = journalFileText(made, '2026-10', ['- 2026-10-03 08:00: run 3']);
  assert.deepEqual(lines(more).filter((l) => l.startsWith('- ')), [
    '- 2026-10-03 08:00: run 3', '- 2026-10-02 08:00: run 2', '- 2026-10-01 08:00: run 1',
  ]);
});
