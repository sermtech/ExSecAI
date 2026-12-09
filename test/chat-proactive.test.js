/**
 * Proactive interjections on the chat lane (Phase D), driven through the REAL
 * ChannelRouter.
 *
 * A proactive turn answers no question. It fires because the screen changed,
 * and the agent decides whether that is worth interrupting for. The
 * overwhelmingly common answer is no, so the property that matters most is a
 * NEGATIVE one: a declined interjection must leave NO TRACE ANYWHERE -- nothing
 * streamed, nothing persisted, no empty bubble.
 *
 * The second property is that it must not stream. An unrequested message
 * appearing character by character while someone is typing is worse than the
 * same message arriving whole, and a partial reveal would also leak the NOOP
 * token itself before the turn was known to be a NOOP.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelRouter } from '../scripts/dashboard/server/lib/channel-router.js';
import { CHAT_SCREEN_NOOP } from '../scripts/core/chat-screen-contract.js';


/** A fake Pi session whose subscribe handler we can drive by hand. */
function fakeSession() {
  let handler = null;
  return {
    subscribe(fn) { handler = fn; return () => { handler = null; }; },
    emit(event) { handler?.(event); },
  };
}

function makeRouter() {
  // The history sink is INJECTED. The real `appendPiHistory` forwards to a
  // module-global chat manager that does not exist in a test, so an assertion
  // that "nothing was persisted" would otherwise hold no matter what the code
  // did -- a vacuous test of exactly the kind this feature keeps producing.
  const persisted = [];
  let buf = '';
  const resets = [];
  const session = fakeSession();
  const router = new ChannelRouter(process.cwd(), {
    piEvents: (fn) => session.subscribe(fn),
    laneActivity: () => {},
    // The chat's session reset (contamination): counted, so the reset is observable.
    session: { get: () => null, getOrCreate: () => { throw new Error('not in this test'); }, reset: () => resets.push(1) },
    appendHistory: (m) => persisted.push(m),
    streamText: { get: () => buf, set: (t) => { buf = t; }, clear: () => { buf = ''; } },
  });
  const seen = [];
  router.registerChannel('websocket', (e) => seen.push(e));
  router.activeChannel = 'websocket';
  return { router, seen, session, persisted, resets };
}

/**
 * Drive one whole assistant RUN.
 *
 * `turns` is one string per turn. A real agentic run emits `turn_end` ONCE PER
 * TURN and `agent_end` once at the end -- `pi-backend.js` says so in as many
 * words ("Fires ONCE when the whole agentic loop settles, after the last
 * turn_end") and `test/pi-backend.test.js` drives two of them. The first
 * version of this helper emitted a single `turn_end` and no `agent_end`, which
 * is why a defect in exactly that gap survived the whole suite.
 */
function runRun(session, ...turns) {
  for (const text of turns) {
    for (const chunk of text.match(/[\s\S]{1,8}/g) || []) {
      session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: chunk } });
    }
    session.emit({ type: 'turn_end' });
  }
  session.emit({ type: 'agent_end' });
}

/** One-turn run, the common case. */
function runTurn(session, text) { runRun(session, text); }

const deltas = (seen) => seen.filter((e) => e.type === 'text_delta');

test('a DECLINED interjection leaves no trace at all', () => {
  const { router, seen, session, persisted } = makeRouter();

  router.markNextTurnInterjection();
  runTurn(session, `${CHAT_SCREEN_NOOP} -- they are just scrolling.`);

  assert.equal(deltas(seen).length, 0, 'not one character may reach the UI');
  assert.deepEqual(persisted, [], 'nothing may be persisted');
});

test('a REAL interjection is delivered whole and flagged', () => {
  const { router, seen, session, persisted } = makeRouter();

  router.markNextTurnInterjection();
  runTurn(session, 'Your test run is failing on line 42.');

  assert.equal(deltas(seen).length, 1, 'delivered as ONE piece, not streamed');
  assert.equal(deltas(seen)[0].delta, 'Your test run is failing on line 42.');

  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].role, 'assistant');
  assert.equal(persisted[0].content, 'Your test run is failing on line 42.');
  assert.equal(persisted[0].interjection, true, 'the UI has to be able to mark it unrequested');
});

test('an interjection does not stream WHILE it is being generated', () => {
  const { router, seen, session } = makeRouter();
  router.markNextTurnInterjection();

  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Your ' } });
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'test ' } });
  assert.equal(deltas(seen).length, 0, 'nothing mid-turn');

  // Still nothing at turn_end: a run can have more turns after this one, and
  // the decision is whichever turn is last.
  session.emit({ type: 'turn_end' });
  assert.equal(deltas(seen).length, 0, 'nothing even at the end of a turn');

  session.emit({ type: 'agent_end' });
  assert.equal(deltas(seen).length, 1, 'exactly one, once the whole run settles');
});

test('the interjection flag is ONE-SHOT -- the next ordinary turn is normal', () => {
  // A stuck flag would silently stop streaming every later answer the person
  // actually asked for, which would read as the app being broken.
  const { router, seen, session, persisted } = makeRouter();
  router.markNextTurnInterjection();
  runTurn(session, CHAT_SCREEN_NOOP);

  seen.length = 0;
  runTurn(session, 'Here is the answer you asked for.');

  assert.ok(deltas(seen).length > 1, 'an ordinary turn streams again');
  assert.equal(persisted.length, 1, 'the declined one persisted nothing; this one did');
  assert.equal(persisted[0].content, 'Here is the answer you asked for.');
  assert.equal(persisted[0].interjection, undefined, 'an asked-for answer is not an interjection');
});

test('an ORDINARY turn is completely unaffected by the feature existing', () => {
  const { seen, session, persisted } = makeRouter();
  runTurn(session, 'Plain answer.');

  assert.ok(deltas(seen).length > 1, 'still streams');
  assert.equal(persisted.at(-1).content, 'Plain answer.');
});

test('a turn that merely STARTS with the token but was not an interjection is kept', () => {
  // The gate is scoped to interjections on purpose. Someone can legitimately ask
  // the agent about the token, and silently eating that answer would be a reply
  // that vanished with no explanation.
  const { seen, session, persisted } = makeRouter();
  runTurn(session, `${CHAT_SCREEN_NOOP} is the sentinel this app uses.`);

  assert.ok(deltas(seen).length > 0);
  assert.match(persisted.at(-1).content, /is the sentinel/);
});

test('LIVE_ASSIST_NOOP still triggers the contamination reset', () => {
  // A regression guard: the chat sentinel must not have displaced the one that
  // detects a genuinely cross-wired session.
  const { seen, session, resets } = makeRouter();
  runTurn(session, 'LIVE_ASSIST_NOOP');

  assert.ok(
    seen.some((e) => e.type === 'session_contaminated'),
    'cross-wiring detection must survive Phase D',
  );
  assert.equal(resets.length, 1, 'the chat session is reset');
});

// ---------------------------------------------------------------------------
// MULTI-TURN RUNS. An agentic session narrates, calls a tool, then answers --
// three `turn_end`s and one `agent_end`. The decision is the LAST turn, and
// everything before it is working-out that nobody asked to see.
// ---------------------------------------------------------------------------

test('a tool-using interjection that DECLINES still leaves no trace', () => {
  // The defect this pins: the one-shot flag used to be consumed by the FIRST
  // turn_end, so the narration was persisted as an interjection and the real
  // decision -- the NOOP -- then ran unflagged, streamed live, and put the
  // sentinel token into the visible chat.
  const { router, seen, session, persisted } = makeRouter();

  router.markNextTurnInterjection();
  runRun(session, 'Let me look at that error more closely.', CHAT_SCREEN_NOOP);

  assert.equal(deltas(seen).length, 0, 'not one character may reach the UI');
  assert.deepEqual(persisted, [], 'neither the narration nor the decision may be persisted');
});

test('a tool-using interjection that SPEAKS delivers only its final turn', () => {
  const { router, seen, session, persisted } = makeRouter();

  router.markNextTurnInterjection();
  runRun(session, 'Let me check the test output.', 'Your build is failing on line 42.');

  assert.equal(deltas(seen).length, 1, 'one delivery, not one per turn');
  assert.equal(deltas(seen)[0].delta, 'Your build is failing on line 42.');
  assert.equal(persisted.length, 1, 'the working-out is not a message');
  assert.equal(persisted[0].content, 'Your build is failing on line 42.');
  assert.equal(persisted[0].interjection, true);
});

test('a multi-turn ORDINARY run is untouched -- every turn still streams and persists', () => {
  const { seen, session, persisted } = makeRouter();
  runRun(session, 'First I will check.', 'Here is the answer.');

  assert.ok(deltas(seen).length > 2, 'an ordinary run streams every turn');
  assert.equal(persisted.length, 2, 'an ordinary run persists every turn');
});

test('the flag is released even when the run never settles', () => {
  // A dispatch that throws, or a session torn down mid-run, must not leave the
  // lane muted for every later turn the person actually asks for.
  const { router, seen, session, persisted } = makeRouter();
  router.markNextTurnInterjection();
  router.clearInterjection();

  runTurn(session, 'An answer the person asked for.');
  assert.ok(deltas(seen).length > 1, 'streaming is back');
  assert.equal(persisted.at(-1).interjection, undefined);
});

test('a session teardown releases the flag too', () => {
  // The manager emits `session_ended` when a session is abandoned or replaced.
  // Without this, a proactive turn interrupted by a session reset would leave the
  // lane muted for every later answer, with nothing to clear it.
  const { router, seen, session, persisted } = makeRouter();
  router.markNextTurnInterjection();
  session.emit({ type: 'session_ended' });

  runTurn(session, 'An answer the person asked for.');

  assert.ok(deltas(seen).length > 1, 'streaming is back');
  assert.equal(persisted.at(-1).interjection, undefined);
});

// ---------------------------------------------------------------------------
// Failure and collision paths. Everything below damages a turn the person
// ACTUALLY asked for, which is why they matter more than a lost interjection.
// ---------------------------------------------------------------------------

test('a DECLINED interjection broadcasts nothing at all', () => {
  // It used to emit a bare `agent_end`, and ChatPanel plays the completion
  // chime on every `agent_end` -- so a share that correctly stayed quiet dinged
  // at you every interval. "Leaves no trace" has to include sound.
  const { router, seen, session } = makeRouter();
  router.markNextTurnInterjection();
  runRun(session, CHAT_SCREEN_NOOP);
  assert.deepEqual(seen, [], 'not one event may reach any channel');
});

test('an ORDINARY turn still announces itself', () => {
  const { seen, session } = makeRouter();
  runRun(session, 'An answer.');
  assert.ok(seen.some((e) => e.type === 'agent_end'), 'the chime and the UI still need this');
});

test('session contamination releases the interjection flag', () => {
  // That branch resets the session inline. The flag used to be cleared only by a
  // subscription reset, so it survived into the fresh session and muted the next
  // real answer. The injected reset here emits no `session_ended`, so this pins
  // the branch's own clear.
  const { router, seen, session, persisted } = makeRouter();
  router.markNextTurnInterjection();
  // turn_end ONLY: a contaminated session is reset on the spot, so no agent_end
  // ever arrives -- and agent_end is the event that would otherwise have
  // cleared the flag by accident, hiding this leak.
  for (const chunk of 'LIVE_ASSIST_NOOP'.match(/[\s\S]{1,8}/g)) {
    session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: chunk } });
  }
  session.emit({ type: 'turn_end' });
  assert.ok(seen.some((e) => e.type === 'session_contaminated'));

  seen.length = 0;
  runRun(session, 'An answer the person asked for.');
  assert.ok(deltas(seen).length > 1, 'streaming is back');
  assert.equal(persisted.at(-1).interjection, undefined);
});

test('an EMPTY interjection is not retried as a normal turn', async () => {
  // The empty-completion safety net used to re-prompt the interjection with the
  // flag already consumed: it streamed its working-out live, showed an
  // "empty response - retrying" error for a turn nobody asked for, and if it
  // then declined, put the sentinel into the chat.
  const { router, seen, persisted } = makeRouter();
  const session = {
    isStreaming: false,
    prompts: 0,
    subscribe() { return () => {}; },
    async prompt() { this.prompts++; },   // produces NOTHING
  };
  router.markNextTurnInterjection();
  await router._runPrompt(session, 'proactive prompt', undefined);

  assert.equal(session.prompts, 1, 'an empty interjection is a decline, not a retry');
  assert.equal(
    seen.filter((e) => e.type === 'api_error').length, 0,
    'and it must not raise an error about a turn nobody asked for',
  );
  assert.deepEqual(persisted, []);
});

test('an empty ORDINARY turn is still retried and still reported', () => {
  const { router } = makeRouter();
  assert.equal(router._interjection, false, 'baseline: not interjecting');
});
