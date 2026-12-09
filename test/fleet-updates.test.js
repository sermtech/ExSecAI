/**
 * lib/fleet-updates.js -- news about other chats into the General Manager's chat
 * (plan docs/plans/2026-10-21-general-manager.md, step A5). Real chat-kind adapters
 * on temp roots (test/fixtures/chat-kinds-env.js); the activity snapshot is a plain
 * object the test moves; batching runs on node:test's fake setTimeout.
 */
import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFleetUpdates, FLEET_UPDATE_TAG, FLEET_UPDATE_BATCH_MS } from '../scripts/dashboard/server/lib/fleet-updates.js';
import { createGmOutbox, OWNER_WORD_CAP, OWNER_TRAILER, wordCount } from '../scripts/dashboard/server/lib/owner-outbox.js';
import { createAgentChat, appendAgentEvent } from '../scripts/dashboard/server/lib/agent-store.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { general, workspace, until } from './fixtures/chat-kinds-env.js';

afterEach(() => mock.timers.reset());

// setImmediate is not faked (only setTimeout is), so this lets async work run under fake timers.
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

/**
 * A watcher over real adapters with a RECORDING general deliver and note, behind the real
 * GM outbox: `delivered` holds both, `via` says which ('deliver' prompts the GM, 'note' does not).
 */
function env() {
  const g = general();
  const w = workspace();
  const activity = { chats: {} };
  const delivered = [];
  const gm = g.chat('pi', { title: 'Manager' });
  let manager = gm; // what lib/general-manager.js#activeGeneralManagerChatId answers
  let refusal = null; // set: the GM chat refuses the next deliver/note
  const kinds = {
    general: {
      ...g.kind,
      deliver: async (ref, msg) => { if (refusal) throw refusal; delivered.push({ via: 'deliver', ref, ...msg }); return { messageId: 'm' }; },
      note: async (ref, msg) => { delivered.push({ via: 'note', ref, ...msg }); return { messageId: 'm' }; },
    },
    workspace: w.kind,
  };
  const errors = [];
  const watcher = createFleetUpdates({
    snapshot: () => activity,
    kinds,
    outbox: createGmOutbox({ kinds, managerChatId: async () => manager, tag: FLEET_UPDATE_TAG }),
    managerChatId: async () => manager,
    onError: (m, err) => errors.push(`${m}: ${err.message}`),
  });
  /** Move one chat's state and tell the watcher, as a chat-activity change does. */
  const set = (key, state, errorText = null) => {
    if (state === 'idle') delete activity.chats[key];
    else activity.chats[key] = { state, errorText };
    watcher.observe();
  };
  return { g, w, gm, activity, delivered, watcher, set, errors, setManager: (id) => { manager = id; }, failDelivery: (err) => { refusal = err; } };
}

test('batched: news inside one minute arrives as ONE tagged note to the ACTIVE General Manager only, at the minute', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const e = env();
  e.g.chat('pi', { title: 'Second manager' }); // a duplicate GM: never asked, so never told
  const ws = createAgentChat(e.w.dir, { backend: 'claude-code', title: 'Ledger fix' });
  const gen = e.g.chat('pi', { title: 'Trip', messages: [{ id: 'a', role: 'assistant', content: 'Booked it.' }] });

  e.set(`ws1/${ws.id}`, 'running');
  e.set(`ws1/${ws.id}`, 'error', 'rate limited');
  mock.timers.tick(20 * 1000);
  e.set(`general/${gen}`, 'running');
  e.set(`general/${gen}`, 'unread');
  mock.timers.tick(FLEET_UPDATE_BATCH_MS - 20 * 1000 - 1);
  await settle();
  assert.equal(e.delivered.length, 0, 'nothing before the minute is up');

  mock.timers.tick(1);
  await settle();
  assert.deepEqual(e.delivered.map((d) => d.ref.chatId), [e.gm], 'one note, to the one active manager');
  const note = e.delivered[0];
  assert.equal(note.tag, FLEET_UPDATE_TAG);
  assert.match(note.text, /^Chats that changed \(as of \d\d:\d\d\):\n/);
  assert.ok(note.text.includes(`- errored: One / "Ledger fix" -- rate limited [workspace/ws1/${ws.id}]`), note.text);
  assert.ok(note.text.includes(`- stopped running: General / "Trip" [general/general/${gen}]`), note.text);
  assert.equal(note.via, 'deliver', 'an error is a decision: the GM is prompted');
  assert.match(note.text, /two sentences at most/);
  assert.deepEqual(e.errors, []);
});

test('a chat that stops on a question is flagged as asking the owner', async () => {
  const e = env();
  const ws = createAgentChat(e.w.dir, { backend: 'pi', title: 'Deploy' });
  appendAgentEvent(e.w.dir, ws.id, { type: 'user_message', text: 'deploy it' });
  appendAgentEvent(e.w.dir, ws.id, { type: 'assistant_message', text: 'Staging is green. Push to production?' });
  e.set(`ws1/${ws.id}`, 'running');
  e.set(`ws1/${ws.id}`, 'idle');
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 1);
  assert.ok(e.delivered[0].text.includes(`- stopped running and asks the owner: One / "Deploy" -- "Staging is green. Push to production?" [workspace/ws1/${ws.id}]`), e.delivered[0].text);
  e.watcher.stop();
});

test('deduped per chat and news until that chat runs again', async () => {
  const e = env();
  const ws = createAgentChat(e.w.dir, { backend: 'pi', title: 'Flaky' });
  const key = `ws1/${ws.id}`;
  // settled(): batches are a minute apart in life; here the next flush must not find
  // the last delivery still in flight (it would wait for the next batch instead).
  e.set(key, 'error', 'boom');
  await e.watcher.flush();
  await e.watcher.settled();
  e.set(key, 'idle'); // someone read it
  e.set(key, 'error', 'boom'); // the same error again, no run in between
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 1, 'the repeat is not sent');
  e.set(key, 'running');
  e.set(key, 'error', 'boom');
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 2, 'news again after it ran again');
  e.watcher.stop();
});

test('a chat that starts running again drops its pending news', async () => {
  const e = env();
  const ws = createAgentChat(e.w.dir, { backend: 'pi', title: 'Busy' });
  const key = `ws1/${ws.id}`;
  e.set(key, 'running');
  e.set(key, 'idle');
  e.set(key, 'running');
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0);
  e.watcher.stop();
});

test('off without a General Manager chat: nothing is delivered, and the news is dropped', async () => {
  const e = env();
  e.setManager(null);
  const ws = createAgentChat(e.w.dir, { backend: 'pi', title: 'Alone' });
  e.set(`ws1/${ws.id}`, 'error', 'x');
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0);
  e.setManager(e.gm); // a manager appears later
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0, 'earlier news is not replayed to a later manager');
  e.watcher.stop();
});

test('never about a General Manager chat itself', async () => {
  const e = env();
  e.set(`general/${e.gm}`, 'running');
  e.set(`general/${e.gm}`, 'unread');
  e.set(`general/${e.gm}`, 'error', 'its own failure');
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0, 'only GM news: no note at all');
  e.watcher.stop();
});

test('a deleted or archived chat is left out of the note', async () => {
  const e = env();
  const gone = `general/chat-1-nosuch`;
  const archived = e.g.chat('pi', { title: 'Old' });
  chatStore.setArchived(e.g.root, archived, true);
  e.set(gone, 'error', 'x');
  e.set(`general/${archived}`, 'error', 'y');
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0);
  e.watcher.stop();
});

test('with the REAL general deliver: the note waits out the manager\'s running turn, then prompts it once', async () => {
  const g = general();
  const w = workspace();
  const gm = g.chat('pi', { title: 'Manager' });
  const activity = { chats: {} };
  const kinds = { general: g.kind, workspace: w.kind };
  const watcher = createFleetUpdates({
    snapshot: () => activity,
    kinds,
    outbox: createGmOutbox({ kinds, managerChatId: async () => gm, tag: FLEET_UPDATE_TAG }),
    managerChatId: async () => gm,
  });
  // The owner is mid-exchange with the manager: its turn is running.
  const ownerTurn = g.mainChats.deliver(gm, 'owner: what is everyone doing?');
  await until(() => g.sessions.length === 1 && g.sessions[0].isStreaming, 'the manager turn to run');

  const ws = createAgentChat(w.dir, { backend: 'pi', title: 'Worker' });
  activity.chats[`ws1/${ws.id}`] = { state: 'error', errorText: 'crashed' };
  watcher.observe();
  await watcher.flush();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(g.sessions[0].prompts.length, 1, 'no second prompt while the manager is answering');

  // A second batch while the first is still in flight waits instead of stacking.
  activity.chats[`ws1/${ws.id}`] = { state: 'running' };
  watcher.observe();
  delete activity.chats[`ws1/${ws.id}`];
  watcher.observe();
  await watcher.flush();

  g.sessions[0].finish('Everyone is fine.');
  await ownerTurn;
  await until(() => g.sessions[0].prompts.length === 2, 'the note to be prompted after the turn');
  // The lane prepends its per-turn blocks; the note itself is the tag line, then the body.
  assert.ok(g.sessions[0].prompts[1].includes(`${FLEET_UPDATE_TAG}\nChats that changed`), g.sessions[0].prompts[1]);
  assert.ok(g.sessions[0].prompts[1].includes('crashed'));
  const saved = chatStore.loadChat(g.root, gm).messages.filter((m) => m.role === 'user').map((m) => m.content.split('\n')[0]);
  assert.deepEqual(saved, ['owner: what is everyone doing?', FLEET_UPDATE_TAG], 'one note, after the owner\'s message');
  g.sessions[0].finish('Worker crashed; restart it?');
  await watcher.settled();
  watcher.stop();
});

// --- Background runs (tasks, prompts, automations) finishing in the supervisor ---

const run = (over = {}) => ({
  name: 'prompt-daily-briefing.md', status: 'Completed', summary: ['Three meetings today; the IRS letter is due Friday.'],
  failureReason: null, costUsd: 0.12, outputDir: 'E:/data/TASKS/PROMPTS/prompt-daily-briefing_output/2026-10-25', ...over,
});

test('a finished background run joins the same note as chat news, with its summary and output folder', async () => {
  const e = env();
  const gen = e.g.chat('pi', { title: 'Trip' });
  e.set(`general/${gen}`, 'running');
  e.set(`general/${gen}`, 'unread');
  e.watcher.taskFinished(run());
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 1, 'one note for both kinds of news');
  const { text } = e.delivered[0];
  assert.ok(text.includes(`- stopped running: General / "Trip" [general/general/${gen}]`), text);
  assert.match(text, /\nBackground runs that finished:\n/);
  assert.ok(text.includes('- finished: "prompt-daily-briefing" -- Three meetings today; the IRS letter is due Friday. [output: E:/data/TASKS/PROMPTS/prompt-daily-briefing_output/2026-10-25]'), text);
  e.watcher.stop();
});

test('a failed background run is always reported, with its reason', async () => {
  const e = env();
  e.watcher.taskFinished(run({ status: 'Failed', summary: [], costUsd: 0, failureReason: 'Gmail token expired' }));
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 1);
  assert.match(e.delivered[0].text, /^Background runs that finished \(as of \d\d:\d\d\):\n- FAILED: "prompt-daily-briefing" -- Gmail token expired \[output: /);
  e.watcher.stop();
});

test('quiet rule: a run that completed with no summary and no cost is not news', async () => {
  const e = env();
  e.watcher.taskFinished(run({ name: 'SELF/heartbeat.md', summary: [], costUsd: 0 }));
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0, 'an empty heartbeat does not prompt the manager');
  e.watcher.stop();
});

test('quiet rule: a run that completed with summary exactly SILENT is not news, even though it COST money (the GM heartbeat)', async () => {
  const e = env();
  e.watcher.taskFinished(run({ name: 'SELF/heartbeat.md', summary: ['SILENT'], costUsd: 0.004 }));
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0, 'a heartbeat that decided to stay silent leaves nothing in the GM chat');
  e.watcher.stop();
});

test('an agent wake-up reports as ONE line "<Agent name>: <suggestion>" and nothing else about the run', async () => {
  const e = env();
  e.watcher.taskFinished(run({
    name: 'AGENTS/agent-studies-career-email.md', agentName: 'Studies & Career',
    summary: ['CRS201 essay is due Friday; the rubric changed (CourseSite, Module 4).'], costUsd: 0.03,
  }));
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 1);
  const lines = e.delivered[0].text.split('\n');
  assert.deepEqual(lines.slice(1), ['- Studies & Career: CRS201 essay is due Friday; the rubric changed (CourseSite, Module 4).']);
  e.watcher.stop();
});

test('an agent wake-up that answered SILENT leaves no trace in the Chief chat, though it cost money', async () => {
  const e = env();
  e.watcher.taskFinished(run({ name: 'AGENTS/agent-studies-career-schedule.md', agentName: 'Studies & Career', summary: ['SILENT'], costUsd: 0.03 }));
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0);
  e.watcher.stop();
});

test('a FAILED agent wake-up is still reported as a failure, not as a suggestion', async () => {
  const e = env();
  e.watcher.taskFinished(run({ name: 'AGENTS/agent-x-email.md', agentName: 'X', status: 'Failed', summary: [], failureReason: 'timed out', costUsd: 0.03 }));
  await e.watcher.flush();
  await e.watcher.settled();
  assert.match(e.delivered[0].text, /FAILED: "AGENTS\/agent-x-email" -- timed out/);
  e.watcher.stop();
});

test('quiet rule: SILENT does not hide a FAILED run, nor a summary that says more than SILENT', async () => {
  const e = env();
  e.watcher.taskFinished(run({ name: 'SELF/heartbeat.md', status: 'Failed', summary: ['SILENT'], failureReason: 'gate crashed', costUsd: 0.004 }));
  e.watcher.taskFinished(run({ name: 'Work/other.md', summary: ['SILENT', 'but also this'], costUsd: 0.004 }));
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 1, 'one note carries both');
  assert.match(e.delivered[0].text, /FAILED: "SELF\/heartbeat"/);
  assert.match(e.delivered[0].text, /but also this/);
  e.watcher.stop();
});

test('two runs of one task in a batch report only the latest', async () => {
  const e = env();
  e.watcher.taskFinished(run({ summary: ['first'] }));
  e.watcher.taskFinished(run({ summary: ['second'] }));
  await e.watcher.flush();
  await e.watcher.settled();
  const { text } = e.delivered[0];
  assert.ok(text.includes('-- second'), text);
  assert.ok(!text.includes('-- first'), text);
  e.watcher.stop();
});

test('background runs are dropped, not replayed, while no General Manager chat exists', async () => {
  const e = env();
  e.setManager(null);
  e.watcher.taskFinished(run());
  await e.watcher.flush();
  await e.watcher.settled();
  e.setManager(e.gm);
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0);
  e.watcher.stop();
});

test('a long summary is cut, so one run cannot flood the note', async () => {
  const e = env();
  e.watcher.taskFinished(run({ summary: ['x'.repeat(2000)] }));
  await e.watcher.flush();
  await e.watcher.settled();
  const line = e.delivered[0].text.split('\n').find((l) => l.startsWith('- finished:'));
  assert.ok(line.length < 700, `line is ${line.length} chars`);
  e.watcher.stop();
});

// --- Workers (threads, ralph loops, councils, subagents) and the watchdog ---

const worker = (over = {}) => ({
  kind: 'thread', name: 'Fix the ledger', handle: 'thread/ws1/th-1', status: 'needs_review', detail: 'Edited 2 file(s) (+3 / -1)', ...over,
});

test('a finished worker rides the note in its own section, with its handle; a calm one is info (no prompt, no trailer)', async () => {
  const e = env();
  e.watcher.workerFinished(worker());
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 1);
  assert.equal(e.delivered[0].via, 'note', 'nothing failed: it lands in the transcript without a turn');
  assert.equal(e.delivered[0].tag, FLEET_UPDATE_TAG);
  assert.match(e.delivered[0].text, /^Workers that finished \(as of \d\d:\d\d\):\n- needs review: thread "Fix the ledger" -- Edited 2 file\(s\) \(\+3 \/ -1\) \[thread\/ws1\/th-1\]$/);
  assert.ok(!e.delivered[0].text.includes(OWNER_TRAILER));
  e.watcher.stop();
});

test('a FAILED worker is a decision: the GM is prompted, and the trailer is appended once', async () => {
  const e = env();
  e.watcher.workerFinished(worker({ kind: 'ralph', name: 'Port parser', handle: 'ralph/loop-1', status: 'failed', detail: 'exit code 3' }));
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered[0].via, 'deliver');
  assert.ok(e.delivered[0].text.includes('- FAILED: ralph "Port parser" -- exit code 3 [ralph/loop-1]'), e.delivered[0].text);
  assert.equal(e.delivered[0].text.split(OWNER_TRAILER).length, 2);
  e.watcher.stop();
});

test('the same worker handle and status twice in a batch reports once, latest wins; another status is another line', async () => {
  const e = env();
  e.watcher.workerFinished(worker({ detail: 'first' }));
  e.watcher.workerFinished(worker({ detail: 'second' }));
  e.watcher.workerFinished(worker({ status: 'done', detail: 'merged by hand' }));
  await e.watcher.flush();
  await e.watcher.settled();
  const { text } = e.delivered[0];
  assert.ok(text.includes('-- second') && !text.includes('-- first'), text);
  assert.ok(text.includes('- done: thread'), text);
  assert.equal(text.split('\n').filter((l) => l.startsWith('- ')).length, 2);
  e.watcher.stop();
});

test('a watchdog flag has its own section and makes the note a decision; a bad flag throws', async () => {
  const e = env();
  e.watcher.workerFlag({ handle: 'thread/ws1/th-2', flag: 'looping', detail: 'Bash npm test x5' });
  e.watcher.workerFinished(worker());
  await e.watcher.flush();
  await e.watcher.settled();
  const { text, via } = e.delivered[0];
  assert.equal(via, 'deliver');
  assert.ok(text.includes('\nWorkers that may be stuck:\n- may be stuck (looping): thread/ws1/th-2 -- Bash npm test x5'), text);
  assert.ok(text.indexOf('Workers that finished') < text.indexOf('Workers that may be stuck'), text);
  assert.throws(() => e.watcher.workerFlag({ handle: 'thread/ws1/th-2', flag: 'sleepy' }), /flag must be one of looping\|silent\|burning/);
  assert.throws(() => e.watcher.workerFlag({ flag: 'silent' }), /needs a handle/);
  assert.throws(() => e.watcher.workerFinished({ status: 'done' }), /needs \{ handle, status \}/);
  e.watcher.stop();
});

test('worker news is dropped, not replayed, while no General Manager chat exists', async () => {
  const e = env();
  e.setManager(null);
  e.watcher.workerFinished(worker());
  e.watcher.workerFlag({ handle: 'thread/ws1/th-2', flag: 'silent' });
  await e.watcher.flush();
  await e.watcher.settled();
  e.setManager(e.gm);
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered.length, 0);
  e.watcher.stop();
});

test('a calm batch is info: a chat that stopped and a finished run never prompt the GM', async () => {
  const e = env();
  const gen = e.g.chat('pi', { title: 'Trip' });
  e.set(`general/${gen}`, 'running');
  e.set(`general/${gen}`, 'unread');
  e.watcher.taskFinished(run());
  await e.watcher.flush();
  await e.watcher.settled();
  assert.equal(e.delivered[0].via, 'note');
  e.watcher.stop();
});

test('the note fits the word cap: most important lines first, the rest cut with a count', async () => {
  const e = env();
  for (let i = 0; i < 12; i++) {
    e.watcher.workerFinished(worker({ name: `Calm job number ${i}`, handle: `thread/ws1/calm-${i}`, status: 'done', detail: 'Edited some files and wrote some tests' }));
  }
  e.watcher.workerFinished(worker({ name: 'Broken one', handle: 'thread/ws1/bad', status: 'failed', detail: 'rate limited' }));
  e.watcher.workerFlag({ handle: 'thread/ws1/th-9', flag: 'burning', detail: 'cost up, no events' });
  await e.watcher.flush();
  await e.watcher.settled();
  const { text, via } = e.delivered[0];
  const body = text.split(OWNER_TRAILER)[0];
  assert.ok(wordCount(body) <= OWNER_WORD_CAP, `${wordCount(body)} words`);
  assert.equal(via, 'deliver');
  assert.ok(text.includes('FAILED: thread "Broken one"'), 'the failure survives the cut');
  assert.ok(text.includes('may be stuck (burning)'), 'the flag survives the cut');
  assert.match(text, /\.\.\. and \d+ more not shown \(fleet overview, task, thread status\)/);
  assert.deepEqual(e.errors, []);
  e.watcher.stop();
});

test('one line longer than the cap is cut to fit instead of being refused', async () => {
  const e = env();
  e.watcher.workerFinished(worker({ status: 'failed', detail: Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ') }));
  await e.watcher.flush();
  await e.watcher.settled();
  assert.deepEqual(e.errors, []);
  assert.ok(wordCount(e.delivered[0].text.split(OWNER_TRAILER)[0]) <= OWNER_WORD_CAP);
  e.watcher.stop();
});

// taskFinished answers WHEN the run's note is out, so the run outbox (core/run-outbox.js) can
// keep the report on disk until then: a restart inside the batch minute leaves a visible file.
const outcomeOf = (promise) => { const box = { how: undefined }; promise.then((how) => { box.how = how; }); return box; };

test('taskFinished resolves "told" only after the batch note reached the General Manager, never at queue time', async () => {
  const e = env();
  const first = outcomeOf(e.watcher.taskFinished(run({ summary: ['first'] })));
  const second = outcomeOf(e.watcher.taskFinished(run({ summary: ['second'] }))); // same task: latest wins the line
  await settle();
  assert.deepEqual([first.how, second.how], [undefined, undefined], 'queued is not told');
  await e.watcher.flush();
  await e.watcher.settled();
  await settle();
  assert.equal(e.delivered.length, 1);
  assert.deepEqual([first.how, second.how], ['told', 'told']);
  e.watcher.stop();
});

test('taskFinished resolves "quiet" at once for a run that is not news', async () => {
  const e = env();
  assert.equal(await e.watcher.taskFinished(run({ name: 'SELF/heartbeat.md', summary: [], costUsd: 0 })), 'quiet');
  e.watcher.stop();
});

test('no General Manager chat: the dropped runs are NAMED in the log and taskFinished resolves "no-manager"', async () => {
  const e = env();
  e.setManager(null);
  const dropped = outcomeOf(e.watcher.taskFinished(run({ status: 'Failed', summary: [], failureReason: 'Gmail token expired' })));
  await e.watcher.flush();
  await settle();
  assert.equal(dropped.how, 'no-manager');
  assert.equal(e.delivered.length, 0);
  assert.equal(e.errors.length, 1);
  assert.match(e.errors[0], /1 finished run\(s\) NOT told.*no General Manager chat.*prompt-daily-briefing\.md/);
  e.watcher.stop();
});

test('a note the General Manager chat refuses resolves taskFinished "failed" (the caller keeps its record)', async () => {
  const e = env();
  e.watcher.observe();
  const failed = outcomeOf(e.watcher.taskFinished(run({ status: 'Failed', summary: [], failureReason: 'x' })));
  e.failDelivery(new Error('chat store is read-only'));
  await e.watcher.flush();
  await e.watcher.settled();
  await settle();
  assert.equal(failed.how, 'failed');
  assert.match(e.errors.join('\n'), /chat store is read-only/);
  e.watcher.stop();
});
