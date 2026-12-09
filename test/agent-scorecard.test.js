// The agent scorecard (plan step 23): the pure counting in scripts/core/agent-scorecard.js
// and the command scripts/agent-scorecard.js. Fixture packs only, in a temp data root.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scoreAgent, weekWindow } from '../scripts/core/agent-scorecard.js';
import { indexLine, isoWeekKey } from '../scripts/core/agent-wake.js';
import { writePack } from './helpers/agent-pack-fixture.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'agent-scorecard.js');
// Wednesday 2026-11-18 = ISO week 2026-W47. Every fixture line sits on a Wednesday at noon UTC.
const NOW = new Date('2026-11-18T12:00:00Z');
const INDEX = [
  '- 2026-11-18T12:00:00.000Z | schedule | Completed | Move the CRS201 essay to Friday -- from Canvas',
  '- 2026-11-11T12:00:00.000Z | schedule | Completed | SILENT',
  '- 2026-11-11T13:00:00.000Z | schedule | Completed | ASK: Which class first?',
  '- 2026-11-04T12:00:00.000Z | email | Failed | ',
  '- 2026-10-28T12:00:00.000Z | schedule | skipped: budget | over budget_runs_per_week',
  '- 2026-10-21T12:00:00.000Z | schedule | Completed | An old suggestion outside four weeks',
].join('\n');
const score = (over = {}) => scoreAgent({ slug: 'boss', indexText: INDEX, ratingsText: null, now: NOW, weeks: 4, ...over });

test('weekWindow: the last N ISO weeks including this one', () => {
  assert.equal(isoWeekKey(NOW), '2026-W47');
  assert.deepEqual(weekWindow(NOW, 4), ['2026-W44', '2026-W45', '2026-W46', '2026-W47']);
  assert.deepEqual(weekWindow(NOW, 1), ['2026-W47']);
  assert.deepEqual(weekWindow(new Date('2027-01-06T12:00:00Z'), 2), ['2026-W53', '2027-W01']);
});

test('scoreAgent: counts runs, suggestions, ASKs, skipped and failed inside the window only', () => {
  const text = score().lines.join('\n');
  assert.match(text, /^boss/m);
  assert.match(text, /wake runs: 4\b/);
  assert.match(text, /suggestions: 1\b/);
  assert.match(text, /ASKs: 1\b/);
  assert.match(text, /skipped by budget: 1\b/);
  assert.match(text, /failed: 1\b/);
});

test('scoreAgent: --weeks narrows the window', () => {
  const text = score({ weeks: 1 }).lines.join('\n');
  assert.match(text, /wake runs: 1\b/);
  assert.match(text, /suggestions: 1\b/);
  assert.match(text, /ASKs: 0\b/);
  assert.match(text, /skipped by budget: 0\b/);
  assert.match(text, /failed: 0\b/);
});

test('scoreAgent: no ratings means "no answers yet" and no REVIEW line', () => {
  const r = score();
  assert.match(r.lines.join('\n'), /acted-on: no answers yet/);
  assert.equal(r.review, null);
  assert.ok(!r.lines.some((l) => l.startsWith('REVIEW:')));
  assert.match(score({ ratingsText: '# Ratings\n- 2026-W47 | rating 4 | used 0/0 | nothing to use' }).lines.join('\n'), /acted-on: no answers yet/, 'total 0 is no answer');
});

test('scoreAgent: ratings and used/total give the rate and the mean', () => {
  const ratingsText = '# Ratings\n- 2026-W47 | rating 4 | used 2/3 | ok\n- 2026-W46 | rating 5 | used 1/1 | -\n- 2026-W30 | rating 1 | used 0/9 | outside the window';
  const r = score({ ratingsText });
  const text = r.lines.join('\n');
  assert.match(text, /2026-W47 rating 4 used 2\/3/);
  assert.match(text, /2026-W46 rating 5 used 1\/1/);
  assert.doesNotMatch(text, /W30/);
  assert.match(text, /acted-on: 3\/4 = 75%/);
  assert.match(text, /mean rating: 4\.5/);
  assert.equal(r.review, null);
});

test('scoreAgent: REVIEW when acted-on is under 50% with at least 4 answered suggestions', () => {
  const r = score({ ratingsText: '- 2026-W47 | rating 4 | used 1/3 | -\n- 2026-W46 | rating 4 | used 1/2 | -' });
  assert.equal(r.lines.at(-1), r.review);
  assert.match(r.review, /^REVIEW: boss -- /);
  assert.match(r.review, /acted-on 2\/5/);
});

test('scoreAgent: no REVIEW for a low rate on fewer than 4 answered suggestions', () => {
  const r = score({ ratingsText: '- 2026-W47 | rating 4 | used 0/3 | -' });
  assert.equal(r.review, null);
  assert.match(r.lines.join('\n'), /acted-on: 0\/3 = 0%/);
});

test('scoreAgent: no REVIEW at exactly 50% (the rule is under 50%)', () => {
  assert.equal(score({ ratingsText: '- 2026-W47 | rating 4 | used 2/4 | -' }).review, null);
});

test('scoreAgent: REVIEW when the mean rating is under 3, even with a high acted-on rate', () => {
  const r = score({ ratingsText: '- 2026-W47 | rating 2 | used 3/3 | -\n- 2026-W46 | rating 3 | used 3/3 | -' });
  assert.match(r.review, /^REVIEW: boss -- mean rating 2\.5/);
  assert.doesNotMatch(r.review, /acted-on/);
});

test('scoreAgent: both reasons are named in the one REVIEW line', () => {
  const r = score({ ratingsText: '- 2026-W47 | rating 1 | used 0/5 | -' });
  assert.equal(r.lines.filter((l) => l.startsWith('REVIEW:')).length, 1);
  assert.match(r.review, /acted-on/);
  assert.match(r.review, /mean rating/);
});

test('scoreAgent: a line it cannot read is reported, not skipped silently', () => {
  const r = score({ indexText: `${INDEX}\ngarbage line`, ratingsText: '- 2026-W47 | rating five | used 1/1 | -' });
  const text = r.lines.join('\n');
  assert.match(text, /WARN .*INDEX\.md line 7/);
  assert.match(text, /WARN .*ratings\.md line 1/);
});

test('scoreAgent: an agent with no INDEX at all scores zero', () => {
  const text = scoreAgent({ slug: 'new', indexText: null, ratingsText: null, now: NOW, weeks: 4 }).lines.join('\n');
  assert.match(text, /wake runs: 0\b/);
});

// ---- the command ----

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

function dataRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-scorecard-'));
  made.push(dir);
  const agents = path.join(dir, 'AGENTS');
  const now = new Date();
  writePack(agents, 'happy');
  writePack(agents, 'sad');
  writePack(agents, 'quiet');
  for (const [slug, ratings] of [['happy', '- WEEK | rating 5 | used 3/3 | great'], ['sad', '- WEEK | rating 2 | used 1/5 | poor']]) {
    fs.mkdirSync(path.join(agents, slug, 'runs'), { recursive: true });
    fs.writeFileSync(path.join(agents, slug, 'runs', 'INDEX.md'), `${indexLine({ time: now.toISOString(), kind: 'schedule', status: 'Completed', answer: 'Do the thing -- source' })}\n`);
    fs.writeFileSync(path.join(agents, slug, 'runs', 'ratings.md'), `# Ratings\n${ratings.replace('WEEK', isoWeekKey(now))}\n`);
  }
  return dir;
}

test('command: one block per agent, REVIEW only for the one that needs it, exit 0', () => {
  const r = run([`--data-root=${dataRoot()}`]);
  assert.equal(r.status, 0, r.stderr);
  for (const slug of ['happy', 'sad', 'quiet']) assert.match(r.stdout, new RegExp(`^${slug}\\b`, 'm'));
  assert.match(r.stdout, /acted-on: 3\/3 = 100%/);
  assert.match(r.stdout, /acted-on: 1\/5 = 20%/);
  assert.match(r.stdout, /acted-on: no answers yet/);
  assert.deepEqual(r.stdout.split('\n').filter((l) => l.startsWith('REVIEW:')).map((l) => l.split(' -- ')[0]), ['REVIEW: sad']);
});

test('command: a slug limits it to that agent; --weeks is honoured', () => {
  const dir = dataRoot();
  const r = run(['happy', '--weeks=1', `--data-root=${dir}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^happy\b/m);
  assert.doesNotMatch(r.stdout, /^sad\b/m);
  assert.match(r.stdout, /last 1 week\b/);
});

test('command: usage errors exit 2 on stderr (bad --weeks, unknown flag, two slugs, unknown slug)', () => {
  const dir = dataRoot();
  for (const args of [['--weeks=0'], ['--weeks=x'], ['--weeks=2.5'], ['--nope'], ['happy', 'sad'], ['ghost']]) {
    const r = run([...args, `--data-root=${dir}`]);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}`);
    assert.match(r.stderr, /usage:/);
    assert.equal(r.stdout, '');
  }
});
