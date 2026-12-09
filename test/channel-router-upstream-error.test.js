/**
 * A TRANSPORT FAILURE IS NOT AN EMPTY COMPLETION.
 *
 * `_runPrompt` guards against a model that returns nothing by re-prompting once.
 * That is right for a cold start. It is exactly wrong for an upstream error:
 * `_sawOutputThisRun` is set only by a non-empty `text_delta` or a
 * `tool_execution_end`, so a run that died mid-stream leaves it false and the
 * guard fires an immediate, zero-delay re-prompt at an upstream that just said
 * it was unavailable -- doubling the cost of every failed turn against a per-IP
 * free quota, and telling the user "empty response" about a failure that had a
 * known cause and had already been reported.
 *
 * It cannot be caught by the retry ladder either. `_promptWithRetry`'s catch
 * needs a throw, and the pi agent loop does not throw here: on
 * `stopReason: 'error'` it emits turn_end/agent_end and RETURNS
 * (node_modules/@mariozechner/pi-agent-core/dist/agent-loop.js:105-109,
 * verified 2026-08-24). `session.prompt()` resolves normally.
 *
 * Measured cause of the errors these runs carry: the bridge's own failover was
 * gated on 429 while the default model produced only 5xx. Fixed upstream in
 * ocbridge 1892d39; this file is about ExSecAI not making it worse.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelRouter } from '../scripts/dashboard/server/lib/channel-router.js';

const UPSTREAM_503 = 'Upstream HTTP 503: {"error":{"message":"Endpoint is unavailable."}}';

/**
 * A fake Pi session that RESOLVES normally while emitting whatever the scenario
 * needs -- which is the whole point: nothing throws, so nothing the catch-based
 * ladder does can help.
 *
 * `script` is one function per expected prompt() call, receiving the subscribe
 * handler. Extra calls beyond the script emit nothing, so an unwanted retry
 * still shows up in `calls` rather than crashing the test.
 */
function fakeSession(...script) {
  let handler = null;
  const session = {
    calls: 0,
    subscribe(fn) { handler = fn; return () => { handler = null; }; },
    async prompt() {
      const step = script[session.calls];
      session.calls += 1;
      step?.(handler);
    },
  };
  return session;
}

/** Emit the shape a run that died upstream actually produces. */
const emitUpstreamError = (h) => {
  h?.({
    type: 'message_end',
    message: { role: 'assistant', stopReason: 'error', errorMessage: UPSTREAM_503 },
  });
  h?.({ type: 'agent_end' });
};

/** A cold-start style empty completion: a clean run that said nothing. */
const emitNothing = (h) => { h?.({ type: 'agent_end' }); };

/** A normal answer. */
const emitText = (text) => (h) => {
  h?.({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
  h?.({ type: 'turn_end' });
  h?.({ type: 'agent_end' });
};

function makeRouter(session) {
  let buf = '';
  const router = new ChannelRouter(process.cwd(), {
    piEvents: (fn) => session.subscribe(fn),
    laneActivity: () => {},
    appendHistory: () => {},
    streamText: { get: () => buf, set: (t) => { buf = t; }, clear: () => { buf = ''; } },
  });
  const seen = [];
  router.registerChannel('websocket', (e) => seen.push(e));
  router.activeChannel = 'websocket';
  return { router, seen };
}

const emptyNotices = (seen) => seen.filter((e) => e.type === 'api_error' && e.stopReason === 'empty');
const apiErrors = (seen) => seen.filter((e) => e.type === 'api_error' && e.stopReason === 'error');

test('an upstream error is NOT re-prompted as an empty completion', async () => {
  const session = fakeSession(emitUpstreamError);
  const { router, seen } = makeRouter(session);

  await router._runPrompt(session, 'hello', {});

  assert.equal(session.calls, 1, 'the turn must be attempted exactly once');
  assert.deepEqual(emptyNotices(seen), [], 'a transport failure is not an empty completion');
});

test('the upstream error is still surfaced to the UI', async () => {
  // The gate must suppress the RETRY, not the report. Silently swallowing the
  // error would be a worse bug than the one being fixed.
  const session = fakeSession(emitUpstreamError);
  const { router, seen } = makeRouter(session);

  await router._runPrompt(session, 'hello', {});

  assert.equal(apiErrors(seen).length, 1);
  assert.match(apiErrors(seen)[0].error, /Endpoint is unavailable/);
});

test('a genuinely EMPTY run is still retried once', async () => {
  // The cold-start case the guard exists for. Unchanged.
  const session = fakeSession(emitNothing, emitText('here it is'));
  const { router, seen } = makeRouter(session);

  await router._runPrompt(session, 'hello', {});

  assert.equal(session.calls, 2, 'an empty completion still earns one retry');
  assert.equal(emptyNotices(seen).length, 1, 'and the user is told it is retrying');
});

test('a run that produced text is not retried', async () => {
  const session = fakeSession(emitText('an answer'));
  const { router, seen } = makeRouter(session);

  await router._runPrompt(session, 'hello', {});

  assert.equal(session.calls, 1);
  assert.deepEqual(emptyNotices(seen), []);
});

test('an error on one run does not suppress the retry on the NEXT one', async () => {
  // THE ABSENCE CASE. The gate keys on a flag, so the flag has to be cleared at
  // the start of every run. Left set, one 503 would silently disable the
  // empty-completion guard for the rest of the session -- trading a loud bug
  // for a quiet one.
  const session = fakeSession(emitUpstreamError, emitNothing, emitText('recovered'));
  const { router, seen } = makeRouter(session);

  await router._runPrompt(session, 'first', {});
  assert.equal(session.calls, 1);

  await router._runPrompt(session, 'second', {});
  assert.equal(session.calls, 3, 'the empty second run must still get its retry');
  assert.equal(emptyNotices(seen).length, 1);
});

test('a retry that itself dies upstream is not reported as "empty again"', async () => {
  const session = fakeSession(emitNothing, emitUpstreamError);
  const { router, seen } = makeRouter(session);

  await router._runPrompt(session, 'hello', {});

  assert.equal(session.calls, 2, 'the empty first run earns its one retry');
  const notices = emptyNotices(seen).map((e) => e.error);
  assert.equal(notices.length, 1, 'only the "retrying" notice, not a second "empty again"');
  assert.match(notices[0], /retrying/);
});
