/**
 * The google-all local store is the email trigger's CHANGE DETECTOR
 * (docs/plans/2026-10-26-email-trigger-local-store.md).
 *
 * Every poll asks the store "anything stored after lastSeq?" first; only a yes
 * runs the live gmail-search with the task's raw Gmail query. These tests drive
 * the daemon through its deps seams: `pollStoreSeq` (the store), `pollEmailSource`
 * (the live search) and `spawnSupervisor` (the fire), so nothing touches the
 * network or starts a supervisor.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTriggerDaemon } from '../scripts/dashboard/server/lib/trigger-daemon.js';
import { getTaskOutputDir } from '../scripts/core/task-scanner.js';
import { triggerInputPath } from '../scripts/core/trigger-parser.js';

const TASK = 'store-trigger.md';
const FRONTMATTER =
  'Status: Pending\nAgent: x\nTrigger: email\nTrigger Account: a@b.com\n'
  + 'Trigger Match: from:(boss@x.com) is:unread\nTrigger Poll: 5m\n\n# Store trigger\n';

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trig-store-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(tasksDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(tasksDir, TASK), FRONTMATTER);
  return { root, tasksDir, configDir };
}

function readState(root) {
  return JSON.parse(fs.readFileSync(path.join(root, 'MEMORY', 'triggers', `${TASK}.state.json`), 'utf8'));
}

/**
 * A fake mailbox: `stored` is what the store holds (seq order), `matching` is
 * what the live Gmail query returns. Counts every call to each seam.
 */
function fakeMailbox() {
  const box = {
    stored: [{ seq: 1, id: 'old-1' }, { seq: 2, id: 'old-2' }],
    matching: [{ id: 'old-2', subject: 'Backlog' }],
    storeCalls: 0,
    searchCalls: 0,
    fires: [],
    storeError: null,
  };
  box.deps = {
    pollStoreSeq: async (_config, afterSeq) => {
      box.storeCalls++;
      if (box.storeError) throw new Error(box.storeError);
      const after = box.stored.filter(m => m.seq > afterSeq);
      return { count: Math.min(after.length, 1), maxSeq: Math.max(0, ...box.stored.map(m => m.seq)) };
    },
    pollEmailSource: async () => { box.searchCalls++; return box.matching.slice(); },
    spawnSupervisor: (taskName) => { box.fires.push(taskName); return null; },
  };
  box.arrive = (seq, id, subject) => {
    box.stored.push({ seq, id });
    box.matching.unshift({ id, subject });
  };
  return box;
}

async function armed(box) {
  const { root, tasksDir, configDir } = project();
  const daemon = createTriggerDaemon(root, tasksDir, configDir, box.deps);
  daemon.start();
  // Priming runs async off start(); wait until it has written lastSeq.
  for (let i = 0; i < 100; i++) {
    const p = path.join(root, 'MEMORY', 'triggers', `${TASK}.state.json`);
    if (fs.existsSync(p) && readState(root).lastPoll) break;
    await new Promise(r => setTimeout(r, 10));
  }
  return { root, daemon };
}

function resetTaskToPending(root) {
  // fireTriggerTask flips the file to Pending; the fake supervisor never runs,
  // so put the task back the way a finished run would leave it.
  fs.writeFileSync(path.join(root, 'TASKS', TASK), FRONTMATTER);
}

test('arming primes lastSeq from the store and seenIds from the live query', async () => {
  const box = fakeMailbox();
  const { root, daemon } = await armed(box);
  try {
    const s = readState(root);
    assert.strictEqual(s.lastSeq, 2, 'lastSeq primed to the store max_seq');
    assert.deepStrictEqual(s.seenIds, ['old-2'], 'backlog primed as seen');
    assert.strictEqual(box.fires.length, 0, 'arming never fires');
  } finally { daemon.stop(); }
});

test('an empty poll makes no gmail-search call', async () => {
  const box = fakeMailbox();
  const { root, daemon } = await armed(box);
  try {
    const before = box.searchCalls;
    await daemon.pollNow(TASK);
    await daemon.pollNow(TASK);
    assert.strictEqual(box.searchCalls, before, 'no live search when the store saw nothing new');
    assert.strictEqual(box.storeCalls >= 3, true, 'the store was asked on every poll');
    assert.ok(readState(root).lastPoll, 'a quiet poll still records lastPoll');
    assert.strictEqual(box.fires.length, 0);
  } finally { daemon.stop(); }
});

test('a new matching message fires exactly once, never the backlog', async () => {
  const box = fakeMailbox();
  const { root, daemon } = await armed(box);
  try {
    box.arrive(3, 'new-3', 'Invoice');
    await daemon.pollNow(TASK);
    assert.deepStrictEqual(box.fires, [TASK], 'fired for the new message');
    const payload = JSON.parse(fs.readFileSync(
      triggerInputPath(getTaskOutputDir(path.join(root, 'TASKS'), TASK)), 'utf8'));
    assert.deepStrictEqual(payload.messages.map(m => m.id), ['new-3'], 'the backlog is not in the payload');
    assert.strictEqual(readState(root).lastSeq, 3);

    resetTaskToPending(root);
    await daemon.pollNow(TASK); // the one recheck poll
    await daemon.pollNow(TASK); // quiet
    assert.deepStrictEqual(box.fires, [TASK], 'never fired a second time');
  } finally { daemon.stop(); }
});

test('a change runs exactly one recheck live poll, then polls go quiet', async () => {
  const box = fakeMailbox();
  const { daemon } = await armed(box);
  try {
    box.stored.push({ seq: 3, id: 'unrelated-3' }); // stored, does not match the query
    const before = box.searchCalls;
    await daemon.pollNow(TASK);
    assert.strictEqual(box.searchCalls, before + 1, 'a change runs the live query');
    await daemon.pollNow(TASK);
    assert.strictEqual(box.searchCalls, before + 2, 'the next poll rechecks once (index lag)');
    await daemon.pollNow(TASK);
    assert.strictEqual(box.searchCalls, before + 2, 'then quiet');
    assert.strictEqual(box.fires.length, 0);
  } finally { daemon.stop(); }
});

test('a skipped fire keeps lastSeq so the message fires on a later poll', async () => {
  const box = fakeMailbox();
  const holder = {};
  const realSearch = box.deps.pollEmailSource;
  let race = false;
  box.deps.pollEmailSource = async (c) => {
    // The task starts during the live round trip (the real race), so fire() skips.
    if (race) holder.daemon.setRunningForTest(TASK, true);
    return realSearch(c);
  };
  const { root, daemon } = await armed(box);
  holder.daemon = daemon;
  try {
    box.arrive(3, 'new-3', 'Invoice');
    race = true;
    await daemon.pollNow(TASK);
    race = false;
    assert.strictEqual(box.fires.length, 0, 'skipped while running');
    assert.strictEqual(readState(root).lastSeq, 2, 'a skipped fire must not advance lastSeq');

    daemon.setRunningForTest(TASK, false);
    await daemon.pollNow(TASK);
    assert.deepStrictEqual(box.fires, [TASK], 'the held message fires once the run ends');
  } finally { daemon.stop(); }
});

test('a store error surfaces as the trigger error, with no live-search fallback', async () => {
  const box = fakeMailbox();
  const { daemon } = await armed(box);
  try {
    box.storeError = 'store-mail-recent failed: token revoked';
    const before = box.searchCalls;
    await daemon.pollNow(TASK);
    assert.strictEqual(box.searchCalls, before, 'no fallback to gmail-search');
    const entry = daemon.getStatus().triggers.find(t => t.taskName === TASK);
    assert.match(entry.error || '', /token revoked/);
  } finally { daemon.stop(); }
});

test('a state file armed before the store (no lastSeq) runs live once, then records lastSeq', async () => {
  const box = fakeMailbox();
  const { root, tasksDir, configDir } = project();
  const stateDir = path.join(root, 'MEMORY', 'triggers');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, `${TASK}.state.json`), JSON.stringify({
    seenIds: ['old-2'], lastPoll: '2026-09-26T13:23:53.004Z', lastFired: null, armedAt: '2026-09-26T13:18:51.774Z',
  }));
  const daemon = createTriggerDaemon(root, tasksDir, configDir, box.deps);
  daemon.start();
  try {
    await daemon.pollNow(TASK);
    assert.strictEqual(box.searchCalls, 1, 'absence of lastSeq means look live once');
    assert.strictEqual(readState(root).lastSeq, 2);
    assert.strictEqual(box.fires.length, 0, 'nothing unseen, nothing fired');
  } finally { daemon.stop(); }
});
