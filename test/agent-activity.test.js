/**
 * `scripts/core/agent-activity.js` -- the ActivityRecorder (P3, plan
 * docs/plans/2026-09-28-agent-activity.md section 10 "the frozen contract").
 *
 * The fixture-driven tests below are the DRIFT GUARD half: the exact same
 * `test/fixtures/agent-activity/normalized/*.json` files are asserted by the
 * client mirror (`scripts/dashboard/client/src/lib/agent-activity.test.ts`),
 * so a change to the structural rule that is not made in both places fails
 * here or there.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  ACTIVITY_CAPS, SAVE_LEVELS, DEFAULT_SAVE_LEVEL,
  isActivityEvent, reduceActivity, capActivityEvent, createActivityRecorder,
  uiEnvelope, extractUiBlocks,
} from '../scripts/core/agent-activity.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'agent-activity', 'normalized');

const REPORTED = { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true };

function loadFixtures() {
  return fs.readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, f), 'utf8')));
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const key of Object.keys(obj)) deepFreeze(obj[key]);
  }
  return obj;
}

// --- shared normalized fixtures (drift guard against the client mirror) -------

for (const fixture of loadFixtures()) {
  test(`reduceActivity fixture: ${fixture.name}`, () => {
    const record = fixture.events.reduce(
      (rec, ev) => reduceActivity(rec, ev, fixture.ctx),
      null,
    );
    assert.deepStrictEqual(record, fixture.expected);
  });
}

// --- constants ------------------------------------------------------------

test('SAVE_LEVELS and DEFAULT_SAVE_LEVEL', () => {
  assert.deepEqual(SAVE_LEVELS, ['none', 'steps', 'full']);
  assert.equal(DEFAULT_SAVE_LEVEL, 'steps');
});

test('isActivityEvent recognizes the six activity event types and nothing else', () => {
  for (const type of ['thinking_start', 'thinking_delta', 'thinking_end', 'tool_start', 'tool_update', 'tool_end']) {
    assert.equal(isActivityEvent({ type }), true, type);
  }
  for (const type of ['text_delta', 'turn_end', 'agent_end', 'error']) {
    assert.equal(isActivityEvent({ type }), false, type);
  }
  assert.equal(isActivityEvent(null), false);
});

// --- reduceActivity purity --------------------------------------------------

test('reduceActivity never mutates its input record', () => {
  const before = reduceActivity(
    null,
    { type: 'tool_start', stepId: 't1', tool: 'bash', input: 'ls' },
    { harness: 'pi', reported: REPORTED, now: 1 },
  );
  deepFreeze(before);
  const after = reduceActivity(
    before,
    { type: 'tool_end', stepId: 't1', outcome: 'ok', output: 'done' },
    { harness: 'pi', reported: REPORTED, now: 2 },
  );
  assert.notEqual(after, before);
  assert.equal(before.items[0].status, 'running', 'the frozen original was left untouched');
  assert.equal(after.items[0].status, 'done');
});

test('reduceActivity returns the record unchanged (same reference) for a non-activity event', () => {
  const record = reduceActivity(
    null,
    { type: 'tool_start', stepId: 't1', tool: 'bash', input: 'ls' },
    { harness: 'pi', reported: REPORTED, now: 1 },
  );
  const unchanged = reduceActivity(record, { type: 'turn_end', text: 'done' }, { harness: 'pi', reported: REPORTED, now: 2 });
  assert.equal(unchanged, record);
});

// --- capActivityEvent --------------------------------------------------------

test('tool input over inputChars becomes its serialized head, with truncated.input set', () => {
  const runState = { thinkingCharsUsed: 0 };
  const bigInput = { command: 'x'.repeat(9000) };
  const serializedLen = JSON.stringify(bigInput).length;
  const capped = capActivityEvent({ type: 'tool_start', stepId: 't1', tool: 'bash', input: bigInput }, runState);
  assert.equal(typeof capped.input, 'string');
  assert.equal(capped.input.length, ACTIVITY_CAPS.inputChars);
  assert.equal(capped.truncated.input, serializedLen - ACTIVITY_CAPS.inputChars);

  const record = reduceActivity(null, capped, { harness: 'pi', reported: REPORTED, now: 0 });
  assert.equal(record.items[0].input, capped.input);
  assert.deepEqual(record.items[0].truncated, { input: capped.truncated.input });
});

test('tool output over outputChars becomes its head, with truncated.output set (tool_update and tool_end)', () => {
  const runState = { thinkingCharsUsed: 0 };
  const bigOutput = 'y'.repeat(20000);

  const cappedUpdate = capActivityEvent({ type: 'tool_update', stepId: 't1', output: bigOutput }, runState);
  assert.equal(cappedUpdate.output.length, ACTIVITY_CAPS.outputChars);
  assert.equal(cappedUpdate.truncated.output, bigOutput.length - ACTIVITY_CAPS.outputChars);

  const cappedEnd = capActivityEvent({ type: 'tool_end', stepId: 't1', outcome: 'ok', output: bigOutput }, runState);
  assert.equal(cappedEnd.output.length, ACTIVITY_CAPS.outputChars);
  assert.equal(cappedEnd.truncated.output, bigOutput.length - ACTIVITY_CAPS.outputChars);
});

test('a small input/output passes through capActivityEvent unchanged', () => {
  const runState = { thinkingCharsUsed: 0 };
  const startEv = { type: 'tool_start', stepId: 't1', tool: 'bash', input: { command: 'ls' } };
  assert.equal(capActivityEvent(startEv, runState), startEv);
  const endEv = { type: 'tool_end', stepId: 't1', outcome: 'ok', output: 'fine' };
  assert.equal(capActivityEvent(endEv, runState), endEv);
});

test('thinking is capped at ACTIVITY_CAPS.thinkingChars for the WHOLE run, across blocks', () => {
  const runState = { thinkingCharsUsed: 0 };
  const first = capActivityEvent({ type: 'thinking_delta', delta: 'a'.repeat(ACTIVITY_CAPS.thinkingChars - 10) }, runState);
  assert.equal(first.delta.length, ACTIVITY_CAPS.thinkingChars - 10);
  assert.equal(first.truncated, undefined);

  const second = capActivityEvent({ type: 'thinking_delta', delta: 'b'.repeat(50) }, runState);
  assert.equal(second.delta.length, 10, 'only the remaining budget is kept');
  assert.equal(second.truncated, 40);

  const third = capActivityEvent({ type: 'thinking_delta', delta: 'more text, entirely dropped' }, runState);
  assert.equal(third.delta, '');
  assert.equal(third.truncated, 'more text, entirely dropped'.length);
});

// --- createActivityRecorder --------------------------------------------------

test('recorder.apply throttles tool_update (latest still applied to the record); tool_end is never throttled', () => {
  let t = 0;
  const recorder = createActivityRecorder({ harness: 'pi', reported: REPORTED, now: () => t, updateIntervalMs: 250 });
  assert.ok(recorder.apply({ type: 'tool_start', stepId: 't1', tool: 'bash', input: 'ls' }));

  const first = recorder.apply({ type: 'tool_update', stepId: 't1', output: 'a' });
  assert.ok(first, 'the first update for a stepId is never throttled');

  t = 100; // within updateIntervalMs of the first update
  const second = recorder.apply({ type: 'tool_update', stepId: 't1', output: 'ab' });
  assert.equal(second, null, 'throttled: within updateIntervalMs of the last broadcast update');
  assert.equal(recorder.snapshot().items[0].output, 'ab', 'the record still reflects the latest output');

  const ended = recorder.apply({ type: 'tool_end', stepId: 't1', outcome: 'ok', output: 'abc' });
  assert.ok(ended, 'tool_end is always returned, throttle or not');
});

test('recorder.apply returns null for a non-activity event and does not touch the record', () => {
  const recorder = createActivityRecorder({ harness: 'pi', reported: REPORTED, now: () => 1 });
  assert.equal(recorder.apply({ type: 'turn_end', text: 'hi' }), null);
  assert.equal(recorder.snapshot(), null);
});

test("finish('none') is always null, even with a full record", () => {
  const recorder = createActivityRecorder({ harness: 'pi', reported: REPORTED, now: () => 1 });
  recorder.apply({ type: 'tool_start', stepId: 't1', tool: 'bash', input: 'ls' });
  recorder.apply({ type: 'tool_end', stepId: 't1', outcome: 'ok', output: 'done' });
  assert.equal(recorder.finish('none'), null);
});

test("finish('steps') strips every tool output; no output text anywhere in the saved JSON", () => {
  const recorder = createActivityRecorder({ harness: 'pi', reported: REPORTED, now: () => 1 });
  recorder.apply({ type: 'thinking_start' });
  recorder.apply({ type: 'thinking_delta', delta: 'thinking is kept at steps level' });
  recorder.apply({ type: 'thinking_end' });
  recorder.apply({ type: 'tool_start', stepId: 't1', tool: 'bash', input: 'ls' });
  recorder.apply({ type: 'tool_end', stepId: 't1', outcome: 'ok', output: 'a secret value' });

  const record = recorder.finish('steps');
  assert.ok(record);
  const json = JSON.stringify(record);
  assert.ok(!json.includes('a secret value'), 'output text must not appear anywhere in the saved record');
  assert.ok(json.includes('thinking is kept at steps level'), 'thinking is still saved at steps level');
  assert.equal(record.items[1].output, undefined);
  assert.equal(record.items[1].outputOmitted, true);
});

test("finish('full') keeps output, and drops oldest outputs first once the record exceeds recordChars", () => {
  const recorder = createActivityRecorder({ harness: 'pi', reported: REPORTED, now: () => 1 });
  const chunk = 'z'.repeat(ACTIVITY_CAPS.outputChars); // under the per-tool cap: not truncated by capActivityEvent
  const toolCount = Math.ceil(ACTIVITY_CAPS.recordChars / chunk.length) + 3;
  for (let i = 0; i < toolCount; i++) {
    const stepId = `t${i}`;
    recorder.apply({ type: 'tool_start', stepId, tool: 'bash', input: 'x' });
    recorder.apply({ type: 'tool_end', stepId, outcome: 'ok', output: chunk });
  }
  const record = recorder.finish('full');
  assert.ok(record);
  assert.ok(JSON.stringify(record).length <= ACTIVITY_CAPS.recordChars, 'fits under the whole-record cap after dropping');
  assert.equal(record.items[0].output, undefined, 'the oldest tool output was dropped first');
  assert.equal(record.items[0].outputOmitted, true);
  assert.ok(record.items[0].truncated && record.items[0].truncated.output === chunk.length);
  const newest = record.items[record.items.length - 1];
  assert.equal(newest.output, chunk, 'the newest tool output is kept');
  assert.ok(record.truncated > 0, 'record.truncated counts the total dropped');
});

test('finish on an empty record (no activity events applied) is null for steps and full', () => {
  const recorder = createActivityRecorder({ harness: 'pi', reported: REPORTED, now: () => 1 });
  assert.equal(recorder.finish('steps'), null);
  assert.equal(recorder.finish('full'), null);
});

test('finish throws on an unknown save level', () => {
  const recorder = createActivityRecorder({ harness: 'pi', reported: REPORTED, now: () => 1 });
  recorder.apply({ type: 'tool_start', stepId: 't1', tool: 'bash', input: 'ls' });
  assert.throws(() => recorder.finish('everything'), /unknown save level/i);
});

// A backend that omits `input` on tool_start (older fakes do; a future harness
// might) must not crash the recorder INSIDE the event stream -- the contract
// says unknown input is null, so the recorder normalizes it at its boundary.
test('a tool_start without input is recorded with input null, not a crash', () => {
  const rec = createActivityRecorder({ harness: 'pi', reported: { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true }, now: () => 5 });
  const wire = rec.apply({ type: 'tool_start', stepId: 's-0', tool: 'bash' });
  assert.equal(wire.input, null);
  rec.apply({ type: 'tool_end', stepId: 's-0', outcome: 'ok' });
  assert.deepEqual(rec.snapshot().items[0], { kind: 'tool', stepId: 's-0', tool: 'bash', input: null, status: 'done', startedAt: 5, endedAt: 5 });
});

// Capability cards (docs/plans/2026-09-28-chat-capabilities.md 6.5): a card holds ids and
// a title, never tool output, so it is kept at EVERY save level -- a card started from
// chat must still be there after a reload even when activity itself is not saved.
test('finish keeps cards at every level; none returns a cards-only record', () => {
  const reported = { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true };
  const envelope = '<exsecai-card>{"v":1,"id":"card-9","capability":"ralph","kind":"job","title":"Loop"}</exsecai-card>';
  const run = () => {
    const rec = createActivityRecorder({ harness: 'pi', reported, now: () => 1 });
    rec.apply({ type: 'tool_start', stepId: 't', tool: 'ralph', input: { action: 'start' } });
    rec.apply({ type: 'tool_end', stepId: 't', outcome: 'ok', output: `started\n${envelope}` });
    return rec;
  };
  const card = { v: 1, id: 'card-9', capability: 'ralph', kind: 'job', title: 'Loop' };
  assert.deepEqual(run().finish('full').cards, [card]);
  const steps = run().finish('steps');
  assert.deepEqual(steps.cards, [card]);
  assert.equal('output' in steps.items[0], false, 'steps still strips output');
  assert.equal(steps.items[0].outputOmitted, true);
  assert.deepEqual(run().finish('none'), { v: 1, harness: 'pi', reported, items: [], cards: [card] });
  const plain = createActivityRecorder({ harness: 'pi', reported, now: () => 1 });
  plain.apply({ type: 'tool_start', stepId: 'u', tool: 'ls', input: null });
  plain.apply({ type: 'tool_end', stepId: 'u', outcome: 'ok', output: 'x' });
  assert.equal(plain.finish('none'), null, 'no cards -> none still saves nothing');
});

// UI blocks (docs/plans/2026-10-08-generative-ui.md 4.1) carry their content and ARE the
// answer, so like cards they survive every save level.
test('uiEnvelope round-trips through extractUiBlocks, and a source cannot close the tag', () => {
  const block = { id: 'ui-1', title: 'T', source: 'root = Stack([t])\nt = Text("</exsecai-ui> a < b")' };
  const env = uiEnvelope(block);
  assert.equal(env.indexOf('</exsecai-ui>'), env.length - '</exsecai-ui>'.length, 'only the real closing tag');
  assert.deepEqual(extractUiBlocks(`note\n${env}`), [{ v: 1, ...block }]);
});

test('finish keeps ui blocks at every level; none returns a record with only cards and ui', () => {
  const reported = { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true };
  const block = { v: 1, id: 'ui-a', title: 'Stats', source: 'root = Stack([])' };
  const run = () => {
    const rec = createActivityRecorder({ harness: 'pi', reported, now: () => 1 });
    rec.apply({ type: 'tool_start', stepId: 'a', tool: 'show_ui', input: null });
    rec.apply({ type: 'tool_end', stepId: 'a', outcome: 'ok', output: `shown\n${uiEnvelope(block)}` });
    return rec;
  };
  assert.deepEqual(run().finish('full').ui, [block]);
  assert.deepEqual(run().finish('steps').ui, [block]);
  assert.deepEqual(run().finish('none'), { v: 1, harness: 'pi', reported, items: [], ui: [block] });
});
