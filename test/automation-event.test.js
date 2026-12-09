/**
 * Event identity: `_input/event.json` -> `TriggerEvent.id` -> `Ctx.key` -> one write.
 *
 * This is the chain the whole increment exists for. An automation fired by a real
 * email keys its at-most-once writes on the MESSAGE ID -- the same identity
 * `seenIds` already dedups on -- so the same message arriving twice writes once,
 * and two different messages write twice.
 *
 * The end-to-end tests run the real executor against the real filesystem sink
 * rather than asserting on an id string, because the claim is about the whole
 * chain: an id that were right while `Ctx.key` or the sink were wrong would still
 * double-send.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildTriggerEvent, canonical, eventId } from '../scripts/supervisor/automation-event.js';
import { createSink, WRITES_DIR } from '../scripts/supervisor/automation-capabilities.js';
import { triggerInputPath } from '../scripts/core/trigger-parser.js';
import { step, trigger, workflow } from '../scripts/automation/src/graph/authoring.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-evt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Write the payload exactly where `core/task-fire.js:29-32` writes it. */
function fire(eventDir, payload) {
  const file = triggerInputPath(eventDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
}

const emailPayload = (...ids) => ({
  type: 'email',
  firedAt: '2026-09-09T06:00:00.000Z',
  count: ids.length,
  messages: ids.map((id) => ({ id, subject: `about ${id}` })),
});

/** The automation under test: one step that writes through the real sink. */
const oneWrite = (sink) => workflow('notify', 'Notify', [
  trigger('fired'),
  step('tell', { after: ['fired'] }, async (ctx) => {
    await sink(ctx.key('tell'), 'the summary');
    return 'done';
  }),
]);

/** Fire `payloads` in order, each as its own run, and return what landed on disk. */
async function runEach(eventDir, payloads) {
  const writesDir = path.join(eventDir, WRITES_DIR);
  const sink = createSink({ writesDir });
  for (const [i, payload] of payloads.entries()) {
    fire(eventDir, payload);
    const event = buildTriggerEvent({ eventDir, taskName: 'notify', taskContent: '', runId: `run-${i}` });
    await execute(oneWrite(sink), {}, event, `run-${i}`);
  }
  return fs.existsSync(writesDir)
    ? fs.readdirSync(writesDir).map((f) => JSON.parse(fs.readFileSync(path.join(writesDir, f), 'utf8')))
    : [];
}

test('the SAME email message fired twice writes once', async (t) => {
  const dir = tmpdir(t);
  const written = await runEach(dir, [emailPayload('msg-abc'), emailPayload('msg-abc')]);

  assert.equal(written.length, 1, 'one message, one write, across two runs');
  assert.match(written[0].key, /^notify\|email:[0-9a-f]{16}\|tell$/);
});

test('TWO DIFFERENT email messages write twice', async (t) => {
  // The other half of the rule: an identity that never repeats must not
  // deduplicate genuinely new work.
  const dir = tmpdir(t);
  const written = await runEach(dir, [emailPayload('msg-abc'), emailPayload('msg-def')]);

  assert.equal(written.length, 2);
  assert.notEqual(written[0].key, written[1].key);
});

test('the same messages in a different poll order are the same event', () => {
  assert.equal(
    eventId(emailPayload('a', 'b'), 'notify'),
    eventId(emailPayload('b', 'a'), 'notify'),
  );
  assert.notEqual(eventId(emailPayload('a'), 'notify'), eventId(emailPayload('a', 'b'), 'notify'));
});

test('an email event whose message has no id is REFUSED, not keyed on something else', () => {
  // The message id IS the identity. Substituting a timestamp here is precisely
  // the drift this project rejected in Automation1/.
  assert.throws(
    () => eventId({ type: 'email', messages: [{ subject: 'no id' }] }, 'notify'),
    /nothing to key an at-most-once write against/,
  );
});

test('a webhook keys on the CONTENT of the posted body, not on when it arrived', (t) => {
  const dir = tmpdir(t);
  const body = (fields) => ({ type: 'webhook', firedAt: new Date().toISOString(), count: 1, messages: [fields] });

  fire(dir, body({ order: 7, who: 'x' }));
  const a = buildTriggerEvent({ eventDir: dir, taskName: 'hook', taskContent: '', runId: 'r1' });
  fire(dir, body({ who: 'x', order: 7 }));            // same fields, different key order
  const b = buildTriggerEvent({ eventDir: dir, taskName: 'hook', taskContent: '', runId: 'r2' });
  fire(dir, body({ order: 8, who: 'x' }));
  const c = buildTriggerEvent({ eventDir: dir, taskName: 'hook', taskContent: '', runId: 'r3' });

  assert.equal(a.id, b.id, 'key order in the JSON must not change identity');
  assert.notEqual(a.id, c.id);
  assert.match(a.id, /^webhook:[0-9a-f]{16}$/);
});

test('canonical JSON sorts keys at every depth', () => {
  assert.equal(canonical({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } }), canonical({ a: { c: [3, { e: 5, f: 4 }], d: 2 }, b: 1 }));
});

test('with NO event file, a scheduled task keys on its occurrence and a manual run on its runId', (t) => {
  const dir = tmpdir(t);
  const scheduled = 'Status: Pending\nSchedule: 1d\nLast Run: 2026-09-09T06:00:00.000Z\n';

  const first = buildTriggerEvent({ eventDir: dir, taskName: 'morning', taskContent: scheduled, runId: 'run-1' });
  const resumed = buildTriggerEvent({ eventDir: dir, taskName: 'morning', taskContent: scheduled, runId: 'run-2-DIFFERENT' });
  assert.equal(first.id, 'schedule:morning@2026-09-09T06:00:00.000Z');
  assert.equal(resumed.id, first.id, 'the same occurrence re-run after a crash is the same event');

  // A hand-started run of a task that never fired has NO durable identity, so it
  // keys on the run and dedups only within itself. Named as its own case rather
  // than folded into the schedule one, which would make two hand-started runs
  // silently refuse each other's writes.
  const manual = buildTriggerEvent({ eventDir: dir, taskName: 'morning', taskContent: 'Status: Pending\n', runId: 'run-9' });
  assert.equal(manual.id, 'manual:morning@run-9');
});

test('an unreadable event file STOPS the run rather than inventing an identity', (t) => {
  const dir = tmpdir(t);
  const file = triggerInputPath(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ not json', 'utf8');

  assert.throws(
    () => buildTriggerEvent({ eventDir: dir, taskName: 'notify', taskContent: '', runId: 'r' }),
    /this event has no identity/,
  );
});

test('a second write on the same key does not overwrite the first', async (t) => {
  // Counting files cannot see this: with a plain 'w' flag the second write
  // silently replaces the first and the count stays 1. The exclusive create IS
  // the check -- an existsSync test followed by a write would let two processes
  // racing the same key both win.
  const writesDir = path.join(tmpdir(t), WRITES_DIR);
  const sink = createSink({ writesDir });
  await sink('a|b|c', 'the first summary');
  await sink('a|b|c', 'a DIFFERENT summary');

  const files = fs.readdirSync(writesDir);
  assert.equal(files.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(writesDir, files[0]), 'utf8')).summary, 'the first summary');
});

test('the sink refuses a write with no key', async (t) => {
  const sink = createSink({ writesDir: path.join(tmpdir(t), WRITES_DIR) });
  await assert.rejects(() => sink('', 'summary'), /needs an idempotency key/);
});
