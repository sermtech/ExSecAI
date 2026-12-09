/**
 * Agent activity on the MAIN CHAT's Pi lane (plan docs/plans/2026-09-28-agent-activity.md,
 * P4). The real P0 fixture is replayed through a real ChannelRouter:
 *   - live: `{type:'activity', harness:'pi', reported, event}` broadcasts, capped;
 *   - saved: at agent_end the run's record, filtered by `chat_activity_save`, is
 *     attached to the assistant message THIS run persisted (by its id);
 *   - a proactive interjection run records and saves nothing;
 *   - getActivitySnapshot is the reconnect seed (null outside a run).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ChannelRouter } from '../scripts/dashboard/server/lib/channel-router.js';
import { PI_ACTIVITY_CAPABILITIES } from '../scripts/dashboard/server/lib/backends/pi-translate.js';

const FIX = path.join(import.meta.dirname, 'fixtures', 'agent-activity', 'pi');
const rawEvents = (name) => readFileSync(path.join(FIX, name), 'utf8')
  .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l).event);

function makeRouter(settings = {}) {
  let buf = '';
  let handler = null;
  const appended = [];
  const attached = [];
  const router = new ChannelRouter(process.cwd(), {
    piEvents: (fn) => { handler = fn; return () => {}; },
    laneActivity: () => {},
    appendHistory: (m) => appended.push(m),
    attachActivity: (id, record) => attached.push({ id, record }),
    readSettings: () => settings,
    streamText: { get: () => buf, set: (t) => { buf = t; }, clear: () => { buf = ''; } },
  });
  const seen = [];
  router.registerChannel('websocket', (e) => seen.push(e));
  router.activeChannel = 'websocket';
  return { router, seen, appended, attached, emit: (e) => handler(e) };
}

test('live: activity broadcasts carry harness, reported and the capped event', () => {
  const { seen, emit } = makeRouter();
  for (const e of rawEvents('multi-tool-run.jsonl')) emit(e);
  const activity = seen.filter((e) => e.type === 'activity');
  assert.ok(activity.length > 0);
  for (const a of activity) {
    assert.equal(a.harness, 'pi');
    assert.deepEqual(a.reported, PI_ACTIVITY_CAPABILITIES);
  }
  const types = new Set(activity.map((a) => a.event.type));
  for (const t of ['thinking_start', 'thinking_delta', 'thinking_end', 'tool_start', 'tool_update', 'tool_end']) {
    assert.ok(types.has(t), `an activity ${t} was broadcast`);
  }
  assert.equal(activity.filter((a) => a.event.type === 'tool_start').length, 4);
});

test("saved at the default ('steps'): attached to the message this run persisted, without tool output", () => {
  const { appended, attached, emit } = makeRouter();
  for (const e of rawEvents('multi-tool-run.jsonl')) emit(e);
  assert.equal(attached.length, 1, 'one record per run');
  assert.equal(attached[0].id, appended.at(-1).id, 'on the run\'s last persisted assistant message');
  const tools = attached[0].record.items.filter((i) => i.kind === 'tool');
  assert.equal(tools.length, 4);
  assert.ok(tools.every((t) => t.output === undefined), 'no output saved at the default level');
  assert.ok(tools.some((t) => t.outputOmitted === true));
  assert.ok(attached[0].record.items.some((i) => i.kind === 'thinking' && i.text.length > 0), 'thinking text kept');
});

test("saved at 'full' keeps output; at 'none' nothing is attached", () => {
  const full = makeRouter({ chat_activity_save: 'full' });
  for (const e of rawEvents('multi-tool-run.jsonl')) full.emit(e);
  assert.ok(full.attached[0].record.items.some((i) => i.kind === 'tool' && typeof i.output === 'string' && i.output.length > 0));

  const none = makeRouter({ chat_activity_save: 'none' });
  for (const e of rawEvents('multi-tool-run.jsonl')) none.emit(e);
  assert.equal(none.attached.length, 0);
});

test('a proactive interjection run records and saves nothing', () => {
  const { router, seen, attached, emit } = makeRouter();
  router._interjection = true;
  let midRunSnapshot = 'never sampled';
  for (const e of rawEvents('multi-tool-run.jsonl')) {
    emit(e);
    if (e.type === 'tool_execution_end' && midRunSnapshot === 'never sampled') midRunSnapshot = router.getActivitySnapshot();
  }
  // Not even the reconnect seed may show it: a declined interjection leaves no trace.
  assert.equal(midRunSnapshot, null, 'no record is kept mid-interjection');
  assert.equal(seen.filter((e) => e.type === 'activity').length, 0);
  assert.equal(attached.length, 0);
});

test('reconnect seed: a record mid-run, null after agent_end, fresh on the next agent_start', () => {
  const { router, emit } = makeRouter();
  const raw = rawEvents('multi-tool-run.jsonl');
  assert.equal(router.getActivitySnapshot(), null);
  const firstEnd = raw.findIndex((e) => e.type === 'tool_execution_end');
  for (const e of raw.slice(0, firstEnd + 1)) emit(e);
  assert.ok(router.getActivitySnapshot().items.length > 0);
  for (const e of raw.slice(firstEnd + 1)) emit(e);
  assert.equal(router.getActivitySnapshot(), null);
  emit({ type: 'agent_start' });
  emit(raw.find((e) => e.type === 'tool_execution_start'));
  assert.equal(router.getActivitySnapshot().items.length, 1, 'the next run starts empty');
});
