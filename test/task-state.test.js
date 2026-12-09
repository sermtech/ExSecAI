/**
 * Cross-run persistent state for scheduled tasks (scripts/supervisor/task-state.js).
 *
 * The design point under test: TWO writers. The agent owns STATE.md and the
 * supervisor owns runs.jsonl, so a model that skips its housekeeping still
 * leaves the next run a truthful record of what happened.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  loadTaskState,
  appendRunRecord,
  promoteRunState,
  readRecentRuns,
  STATE_INJECT_CAP,
  RUNS_TAIL,
} from '../scripts/supervisor/task-state.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'task-state-'));

test('first run: says so plainly and still demands housekeeping', () => {
  const dir = tmp();
  const block = loadTaskState(dir);
  assert.match(block, /## Persistent Task State/);
  assert.match(block, /first run of this task/);
  assert.match(block, /no recorded runs yet/);
  // Absence must still carry the instruction, or STATE.md is never created.
  assert.match(block, /write a file named STATE\.md/i);
  assert.match(block, /Write the WHOLE file fresh/);
  assert.ok(block.includes(dir), 'the write target must be named in the prompt');
});

test('existing STATE.md is injected verbatim when under the cap', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'STATE.md'), '## Goal\nCount to five\n## Done so far\n1, 2\n');
  const block = loadTaskState(dir);
  assert.match(block, /Count to five/);
  assert.match(block, /1, 2/);
});

test('an empty STATE.md is reported as empty, not as missing', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'STATE.md'), '   \n\n');
  assert.match(loadTaskState(dir), /exists but is empty/);
});

test('oversized STATE.md is cut LOUDLY, never silently middle-dropped', () => {
  const dir = tmp();
  const head = 'HEAD-MARKER\n';
  fs.writeFileSync(path.join(dir, 'STATE.md'), head + 'x'.repeat(STATE_INJECT_CAP + 5000));
  const block = loadTaskState(dir);
  assert.match(block, /HEAD-MARKER/, 'the head must survive');
  assert.match(block, /TRUNCATED/, 'truncation must be announced to the model');
  assert.match(block, /Rewrite it shorter/, 'and must tell the agent to fix it');
});

test('appendRunRecord writes one parseable line per run and creates the dir', () => {
  const dir = path.join(tmp(), 'not-created-yet');
  assert.equal(appendRunRecord(dir, { status: 'Completed', durationMs: 1200, costUsd: 0.01, summary: 'did a thing' }), true);
  assert.equal(appendRunRecord(dir, { status: 'Failed', summary: 'blew up' }), true);
  const lines = fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  const parsed = lines.map(l => JSON.parse(l));
  assert.equal(parsed[0].status, 'Completed');
  assert.equal(parsed[1].status, 'Failed');
  assert.ok(parsed[0].at, 'each record is timestamped');
});

test('run history is capped at the tail and stays oldest-first', () => {
  const dir = tmp();
  for (let i = 1; i <= RUNS_TAIL + 5; i++) {
    appendRunRecord(dir, { status: 'Completed', summary: `run ${i}` });
  }
  const runs = readRecentRuns(dir);
  assert.equal(runs.length, RUNS_TAIL);
  assert.match(runs[0].summary, /run 6/, 'oldest kept run is the 6th of 15');
  assert.match(runs[runs.length - 1].summary, /run 15/, 'newest is last');
  const block = loadTaskState(dir);
  assert.match(block, /run 15/);
  assert.doesNotMatch(block, /run 1 /, 'evicted runs must not reappear');
});

test('a malformed history line is skipped, not fatal', () => {
  const dir = tmp();
  appendRunRecord(dir, { status: 'Completed', summary: 'good' });
  fs.appendFileSync(path.join(dir, 'runs.jsonl'), 'not json at all\n');
  const runs = readRecentRuns(dir);
  assert.equal(runs.length, 1);
  assert.match(loadTaskState(dir), /good/);
});

/**
 * MEASURED 2026-08-31, Ornith-1.5-9B: told to write STATE.md to the flat dir,
 * the model wrote a well-formed one into the RUN dir instead, because the base
 * prompt says every generated file MUST go in the run dir. Promotion removes
 * the conflict rather than fighting it.
 */
test('promoteRunState carries a run-dir STATE.md up to the stable dir', () => {
  const base = tmp();
  const flat = path.join(base, 'task_output');
  const run = path.join(flat, '2026-08-31');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'STATE.md'), '## Goal\ncount\n## Done so far\n- 1\n');

  assert.equal(promoteRunState(run, flat), true);
  assert.match(fs.readFileSync(path.join(flat, 'STATE.md'), 'utf8'), /- 1/);
  // and the NEXT run therefore sees it
  assert.match(loadTaskState(flat, { runOutputDir: run }), /## Done so far/);
});

test('promoteRunState overwrites the previous state (rewrite, not append)', () => {
  const base = tmp();
  const flat = path.join(base, 'task_output');
  const run = path.join(flat, '2026-09-01');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(flat, 'STATE.md'), 'OLD STATE\n');
  fs.writeFileSync(path.join(run, 'STATE.md'), 'NEW STATE\n');
  promoteRunState(run, flat);
  const body = fs.readFileSync(path.join(flat, 'STATE.md'), 'utf8');
  assert.match(body, /NEW STATE/);
  assert.doesNotMatch(body, /OLD STATE/);
});

test('promoteRunState is a no-op when the agent wrote nothing or wrote blank', () => {
  const base = tmp();
  const flat = path.join(base, 'task_output');
  const run = path.join(flat, '2026-09-02');
  fs.mkdirSync(run, { recursive: true });
  assert.equal(promoteRunState(run, flat), false, 'no STATE.md written');
  fs.writeFileSync(path.join(run, 'STATE.md'), '   \n');
  assert.equal(promoteRunState(run, flat), false, 'blank STATE.md must not clobber good state');
});

test('promoteRunState refuses to copy a dir onto itself (unscheduled task)', () => {
  const base = tmp();
  const flat = path.join(base, 'task_output');
  fs.mkdirSync(flat, { recursive: true });
  fs.writeFileSync(path.join(flat, 'STATE.md'), 'x\n');
  assert.equal(promoteRunState(flat, flat), false);
});

test('the housekeeping instruction names the RUN dir, not the flat dir', () => {
  const flat = tmp();
  const run = path.join(flat, '2026-08-31');
  const block = loadTaskState(flat, { runOutputDir: run });
  assert.ok(block.includes(run), 'must point at the same dir the base prompt names');
  assert.match(block, /carries it forward/, 'and must promise the carry-forward');
});

test('failure records survive so the next run learns the task is broken', () => {
  const dir = tmp();
  appendRunRecord(dir, { status: 'Failed', summary: 'timeout: model never returned' });
  assert.match(loadTaskState(dir), /Failed/);
  assert.match(loadTaskState(dir), /timeout: model never returned/);
});
