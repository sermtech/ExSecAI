/**
 * RED phase: the capture scheduler -- the only thing that makes
 * `organizeSchedule` and `digestSchedule` mean anything.
 *
 * Both settings have existed since the settings section was written and NOTHING
 * read them, which is this repo's most frequent defect shape: a fully built
 * capability behind a control that reaches nothing.
 *
 * What is pinned here is the boundedness. A fire that organized every lagging
 * capture would, on a machine that recorded all week, spend an unbounded number
 * of agent calls at 9am; and a fire that ran while the previous one was still
 * going would double the notes of whatever they overlapped on.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';

import {
  createCapture, updateCapture, updateTrack,
} from '../scripts/dashboard/server/lib/capture-store.js';
import { createCaptureScheduler } from '../scripts/dashboard/server/lib/capture-scheduler.js';
import { createCaptureLock } from '../scripts/dashboard/server/lib/capture-lock.js';

const T0 = Date.UTC(2026, 6, 30, 9, 0, 0);
const QUIET = { warn: () => {}, log: () => {}, error: () => {} };

/** Captures a cron registration instead of scheduling it. */
function fakeCron() {
  const jobs = [];
  const factory = (expr, fn) => {
    const job = { expr, fire: fn, stopped: false, stop() { this.stopped = true; } };
    jobs.push(job);
    return job;
  };
  return { jobs, factory };
}

function stubAgent() {
  const prompts = [];
  return { prompts, run: async (p) => { prompts.push(p); return `- note ${prompts.length}`; } };
}

function harness(captureSettings) {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-sched-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-sched-cfg-'));
  fs.writeFileSync(path.join(configDir, 'voice.json'),
    JSON.stringify({ capture: captureSettings }));
  return { capturesDir, configDir };
}

/** An ended capture whose transcript has outrun its notes. */
function laggingCapture(capturesDir, deviceName, startedAtMs) {
  const capture = createCapture(capturesDir, {
    deviceId: `dev-${deviceName}`, deviceName, sources: 'mic', now: startedAtMs,
  });
  const trackId = capture.tracks[0].trackId;
  fs.writeFileSync(
    path.join(capturesDir, capture.id, 'transcript', `${trackId}.jsonl`),
    JSON.stringify({ t0: 0, t1: 9000, text: `something said on ${deviceName}` }) + '\n');
  updateTrack(capturesDir, capture.id, trackId,
    { status: 'stopped', endedAtMs: 9000, transcribedThroughMs: 9000 }, startedAtMs + 9000);
  updateCapture(capturesDir, capture.id,
    { status: 'ended', endReason: 'user', transcribedThroughMs: 9000 }, startedAtMs + 9000);
  return capture;
}

test('no schedules means no jobs', () => {
  const { capturesDir, configDir } = harness({ organizeSchedule: '', digestSchedule: '' });
  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent: stubAgent(), cronFactory: cron.factory, log: QUIET,
  });
  s.refresh();
  assert.equal(s.jobCount(), 0, 'organizing is OFF by default and must stay off');
});

test('refresh is a no-op while the schedules are unchanged', () => {
  // refresh() is called on the transcription tick so a settings change applies
  // without a restart. That makes it a POLL, so it must not churn: rebuilding
  // every five minutes would throw away and recreate cron objects forever.
  const { capturesDir, configDir } = harness({ organizeSchedule: 'daily 09:00', digestSchedule: '' });
  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent: stubAgent(), cronFactory: cron.factory, log: QUIET,
  });

  s.refresh();
  assert.equal(s.jobCount(), 1);
  s.refresh();
  assert.equal(cron.jobs.length, 1, 'no second job was constructed');
  assert.equal(cron.jobs[0].stopped, false, 'and the first was left running');
});

test('a changed schedule rebuilds the jobs', () => {
  const { capturesDir, configDir } = harness({ organizeSchedule: 'daily 09:00', digestSchedule: '' });
  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent: stubAgent(), cronFactory: cron.factory, log: QUIET,
  });
  s.refresh();

  fs.writeFileSync(path.join(configDir, 'voice.json'),
    JSON.stringify({ capture: { organizeSchedule: 'daily 21:00', digestSchedule: '' } }));
  s.refresh();

  assert.equal(cron.jobs.length, 2);
  assert.equal(cron.jobs[0].stopped, true, 'the old job was stopped');
  assert.equal(s.jobCount(), 1);
});

test('an unparseable schedule is skipped, not crashed on', () => {
  const { capturesDir, configDir } = harness({
    organizeSchedule: 'whenever i feel like it', digestSchedule: '',
  });
  const warnings = [];
  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent: stubAgent(), cronFactory: cron.factory,
    log: { ...QUIET, warn: (m) => warnings.push(m) },
  });
  s.refresh();
  assert.equal(s.jobCount(), 0);
  assert.equal(warnings.length, 1);
});

test('an organize fire organizes only captures whose notes lag', async () => {
  const { capturesDir, configDir } = harness({ organizeSchedule: 'daily 09:00', digestSchedule: '' });
  const lagging = laggingCapture(capturesDir, 'Desk PC', T0);
  // A capture with no transcript at all has nothing to organize and must not
  // cost an agent call every morning forever.
  createCapture(capturesDir, {
    deviceId: 'dev-idle', deviceName: 'Idle', sources: 'mic', now: T0 + 1000,
  });

  const agent = stubAgent();
  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent, cronFactory: cron.factory, log: QUIET,
  });
  s.refresh();
  await cron.jobs[0].fire();

  assert.equal(agent.prompts.length, 1);
  assert.match(agent.prompts[0], /something said on Desk PC/);
  assert.ok(fs.existsSync(path.join(capturesDir, lagging.id, 'notes.md')));
});

test('an organize fire is bounded by captures per fire', async () => {
  const { capturesDir, configDir } = harness({ organizeSchedule: 'daily 09:00', digestSchedule: '' });
  for (let i = 0; i < 5; i++) laggingCapture(capturesDir, `Dev${i}`, T0 + i * 1000);

  const agent = stubAgent();
  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent, cronFactory: cron.factory, log: QUIET, maxCapturesPerFire: 2,
  });
  s.refresh();
  await cron.jobs[0].fire();

  assert.equal(agent.prompts.length, 2, 'the rest wait for the next fire');
});

test('a fire that arrives while the last one is still running is skipped', async () => {
  const { capturesDir, configDir } = harness({ organizeSchedule: 'daily 09:00', digestSchedule: '' });
  laggingCapture(capturesDir, 'Desk PC', T0);

  let release;
  const gate = new Promise((r) => { release = r; });
  const agent = { prompts: [], run: async (p) => { agent.prompts.push(p); await gate; return '- x'; } };

  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent, cronFactory: cron.factory, log: QUIET,
  });
  s.refresh();

  const first = cron.jobs[0].fire();
  await new Promise((r) => setTimeout(r, 20));
  await cron.jobs[0].fire();
  assert.equal(agent.prompts.length, 1, 'the overlapping fire did not start a second pass');

  release();
  await first;
});

test('a digest fire writes a dated digest under the captures dir', async () => {
  const { capturesDir, configDir } = harness({ organizeSchedule: '', digestSchedule: 'daily 18:00' });
  const capture = laggingCapture(capturesDir, 'Desk PC', Date.now() - 3600_000);
  fs.writeFileSync(path.join(capturesDir, capture.id, 'notes.md'), '## 09:00-09:30\n- an idea\n');

  const agent = stubAgent();
  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent, cronFactory: cron.factory, log: QUIET,
  });
  s.refresh();
  await cron.jobs[0].fire();

  const dir = path.join(capturesDir, 'digests');
  const written = fs.readdirSync(dir);
  assert.equal(written.length, 1);
  assert.match(written[0], /^digest-\d{4}-\d{2}-\d{2}\.md$/);
  assert.match(fs.readFileSync(path.join(dir, written[0]), 'utf8'), /note 1/);
});

test('a scheduled pass skips a capture the user is already organizing', async () => {
  // The route and the scheduler are two callers of the same pass. With a lock
  // EACH they are both correct about themselves and blind to each other, and a
  // 9am tick landing on the capture a user just pressed Organize on appends the
  // same notes block twice. One lock, shared.
  const { capturesDir, configDir } = harness({ organizeSchedule: 'daily 09:00', digestSchedule: '' });
  const capture = laggingCapture(capturesDir, 'Desk PC', T0);

  const lock = createCaptureLock();
  const agent = stubAgent();
  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent, cronFactory: cron.factory, log: QUIET, organizeLock: lock,
  });
  s.refresh();

  // Stand in for the route: hold the lock for this capture across the fire.
  let release;
  const held = lock.run(capture.id, () => new Promise((r) => { release = r; }));
  await cron.jobs[0].fire();

  assert.equal(agent.prompts.length, 0, 'the tick did not start a second pass');
  release();
  await held;
});

test('the lock is released even when the pass throws', async () => {
  const lock = createCaptureLock();
  await assert.rejects(lock.run('c1', async () => { throw new Error('boom'); }));
  assert.equal(lock.isBusy('c1'), false, 'a failed pass must not wedge the capture forever');
});

test('stop() stops every job', () => {
  const { capturesDir, configDir } = harness({
    organizeSchedule: 'daily 09:00', digestSchedule: 'daily 18:00',
  });
  const cron = fakeCron();
  const s = createCaptureScheduler({
    capturesDir, configDir, agent: stubAgent(), cronFactory: cron.factory, log: QUIET,
  });
  s.refresh();
  assert.equal(s.jobCount(), 2);
  s.stop();
  assert.equal(s.jobCount(), 0);
  assert.ok(cron.jobs.every(j => j.stopped));
});
