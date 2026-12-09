import { test } from 'node:test';
import assert from 'node:assert';
import { createPiBackend } from '../scripts/dashboard/server/lib/backends/pi-backend.js';

/**
 * A tiny fake Pi session: a one-subscriber-list event emitter exposing the
 * surface PiBackend relies on (.subscribe / .prompt / .abort / .isStreaming).
 * Tests push Pi events through `emit`.
 */
function makeFakePiSession() {
  const subs = new Set();
  return {
    isStreaming: false,
    promptCalls: [],
    aborted: false,
    subscribe(handler) {
      subs.add(handler);
      return () => subs.delete(handler);
    },
    emit(event) {
      for (const h of subs) h(event);
    },
    async prompt(text, options) {
      this.promptCalls.push({ text, options });
    },
    abort() {
      this.aborted = true;
    },
    // The real SDK session always has this; pi-backend reads its cost per turn.
    getSessionStats() {
      return { cost: 0 };
    },
  };
}

/** Let the backend's one-microtask hold on a failed turn settle (see the auto-retry tests). */
const flush = () => new Promise((r) => setImmediate(r));

function makeFakeChatManager(session) {
  return {
    reloadCalls: [],
    historyValue: [{ role: 'user', content: 'hi' }],
    async getOrCreateSession() {
      return session;
    },
    // The real manager's stream follows every session it builds; this fake has one.
    onPiEvent(handler) {
      return session.subscribe(handler);
    },
    async reloadModel(spec) {
      this.reloadCalls.push(spec);
    },
    getMessageHistory() {
      return this.historyValue;
    },
  };
}

test('text_delta Pi event becomes backend text_delta', async () => {
  const session = makeFakePiSession();
  const chatManager = makeFakeChatManager(session);
  const backend = createPiBackend({ chatManager });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'Hello' } });

  assert.deepEqual(events, [{ type: 'text_delta', delta: 'Hello' }]);
});

// stepId is the SDK's own toolCallId (pi-translate.js). It used to be an
// invented 's-N' counter with ONE "current step", which mislabelled parallel
// tools: the P0 fixture starts bash and ls 1ms apart, so ls's end closed bash.
test('tool_execution_start/end become tool_start/tool_end keyed by toolCallId', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  session.emit({ type: 'tool_execution_start', toolCallId: 'call_a', toolName: 'read', args: { path: 'x' } });
  session.emit({ type: 'tool_execution_end', toolCallId: 'call_a', result: { content: [{ type: 'text', text: 'hi' }] }, isError: false });

  assert.deepEqual(events, [
    { type: 'tool_start', stepId: 'call_a', tool: 'read', input: { path: 'x' } },
    { type: 'tool_end', stepId: 'call_a', outcome: 'ok', output: 'hi' },
  ]);
});

test('thinking and tool_update events reach backend subscribers', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } });
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'hmm' } });
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_end', content: 'hmm' } });
  session.emit({ type: 'tool_execution_update', toolCallId: 'c1', partialResult: { content: [{ type: 'text', text: 'part' }] } });
  session.emit({ type: 'turn_end' });

  assert.deepEqual(events.slice(0, 4), [
    { type: 'thinking_start' },
    { type: 'thinking_delta', delta: 'hmm' },
    { type: 'thinking_end' },
    { type: 'tool_update', stepId: 'c1', output: 'part' },
  ]);
  // Thinking text is NOT answer text.
  assert.equal(events[4].type, 'turn_end');
  assert.equal(events[4].text, '');
});

test('turn_end emits backend turn_end with accumulated trimmed text', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: '  Hello ' } });
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'world  ' } });
  session.emit({ type: 'turn_end' });

  const turnEnd = events.find((e) => e.type === 'turn_end');
  assert.ok(turnEnd);
  assert.equal(turnEnd.text, 'Hello world');
});

test('turn_end resets accumulated text for the next turn', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'first' } });
  session.emit({ type: 'turn_end' });
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'second' } });
  session.emit({ type: 'turn_end' });

  const turns = events.filter((e) => e.type === 'turn_end');
  assert.deepEqual(turns.map((t) => t.text), ['first', 'second']);
});

test('agent_end Pi event becomes backend agent_end (fires once at loop end)', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  // A two-turn agentic loop: turn 0 (text) -> tool -> turn 1 (final text) -> agent_end.
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'thinking' } });
  session.emit({ type: 'turn_end' });
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'final answer' } });
  session.emit({ type: 'turn_end' });
  session.emit({ type: 'agent_end', messages: [] });

  const types = events.map((e) => e.type);
  assert.deepEqual(types.filter((t) => t === 'turn_end' || t === 'agent_end'), ['turn_end', 'turn_end', 'agent_end']);
  assert.equal(types.filter((t) => t === 'agent_end').length, 1, 'exactly one agent_end');
});

test('prompt drives the session prompt with the text', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  await backend.prompt({ text: 'do the thing' });

  assert.equal(session.promptCalls.length, 1);
  assert.equal(session.promptCalls[0].text, 'do the thing');
  assert.deepEqual(session.promptCalls[0].options, {});
});

test('prompt forwards images in the session prompt options', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const images = [{ data: 'base64data', mimeType: 'image/png' }];
  await backend.prompt({ text: 'what is in this image', images });

  assert.equal(session.promptCalls.length, 1);
  assert.equal(session.promptCalls[0].text, 'what is in this image');
  assert.deepEqual(session.promptCalls[0].options.images, images);
});

test('prompt omits images option when no images are given', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  await backend.prompt({ text: 'plain' });
  assert.equal('images' in session.promptCalls[0].options, false);
});

test('prompt passes streamingBehavior followUp when already streaming', async () => {
  const session = makeFakePiSession();
  session.isStreaming = true;
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  await backend.prompt({ text: 'steer' });

  assert.equal(session.promptCalls[0].options.streamingBehavior, 'followUp');
});

test('abort calls the session abort', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  await backend.getOrCreateSession();
  backend.abort();
  assert.equal(session.aborted, true);
});

test('setModel proxies to chatManager.reloadModel and getMessageHistory proxies', async () => {
  const session = makeFakePiSession();
  const chatManager = makeFakeChatManager(session);
  const backend = createPiBackend({ chatManager });
  await backend.setModel('x/y');
  assert.deepEqual(chatManager.reloadCalls, ['x/y']);
  assert.deepEqual(backend.getMessageHistory(), [{ role: 'user', content: 'hi' }]);
});

// reloadModel answers `{ error }` for a spec the registry lacks; it never throws.
// Discarding that answer let workspace-agent-manager#setModel persist an
// unresolvable spec onto the chat record (2026-10-18).
test('setModel throws when reloadModel answers { error }', async () => {
  const session = makeFakePiSession();
  const chatManager = makeFakeChatManager(session);
  chatManager.reloadModel = async () => ({ changed: false, error: 'Model "hub/gone" is not in the model registry.' });
  const backend = createPiBackend({ chatManager });
  await assert.rejects(backend.setModel('hub/gone'), /hub\/gone/);
});

test('seedTranscript forwards the transcript to chatManager.seedPiTranscript', async () => {
  const session = makeFakePiSession();
  const chatManager = makeFakeChatManager(session);
  const seeded = [];
  chatManager.seedPiTranscript = (msgs) => seeded.push(msgs);
  const backend = createPiBackend({ chatManager });
  const transcript = [
    { role: 'user', content: 'turn one' },
    { role: 'assistant', content: 're:turn one' },
  ];
  backend.seedTranscript(transcript);
  assert.equal(seeded.length, 1, 'seedPiTranscript called once');
  assert.deepEqual(seeded[0], transcript);
});

test('seedTranscript is a safe no-op when chatManager lacks seedPiTranscript', () => {
  const backend = createPiBackend({ chatManager: makeFakeChatManager(makeFakePiSession()) });
  assert.doesNotThrow(() => backend.seedTranscript([{ role: 'user', content: 'x' }]));
});

test('capabilities are images+toolStreaming, no nativeResume', () => {
  const backend = createPiBackend({ chatManager: makeFakeChatManager(makeFakePiSession()) });
  // activity: what Pi reports as agent activity (measured P0, pi-translate.js).
  assert.deepEqual(backend.capabilities, {
    images: true, toolStreaming: true, nativeResume: false,
    activity: { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true },
  });
  assert.equal(backend.name, 'pi');
});

test('getOrCreateSession subscribes only once across repeated calls', async () => {
  const session = makeFakePiSession();
  let subscribeCount = 0;
  const realSubscribe = session.subscribe.bind(session);
  session.subscribe = (h) => { subscribeCount++; return realSubscribe(h); };
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  await backend.getOrCreateSession();
  await backend.getOrCreateSession();
  assert.equal(subscribeCount, 1);
});

test('fan-out: multiple backend subscribers all receive events; unsubscribe stops one', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const a = [];
  const b = [];
  const unsubA = backend.subscribe((e) => a.push(e));
  backend.subscribe((e) => b.push(e));
  await backend.getOrCreateSession();

  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'x' } });
  unsubA();
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'y' } });

  assert.equal(a.length, 1);
  assert.equal(b.length, 2);
});

test('dispose unsubscribes from the Pi session and clears backend subscribers', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();
  await backend.dispose();

  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'z' } });
  assert.equal(events.length, 0);
});

// Incident 2026-10-17: a 401 from the provider ends the turn with
// stopReason 'error'. Translated as an ordinary turn_end it became an EMPTY
// assistant reply and the error was never shown. It must be an `error`, and the
// agent_end that follows must not also report the run as a normal finish.
test('a turn that ended in a provider error becomes an error event, not an empty turn_end', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  const message = { role: 'assistant', stopReason: 'error', errorMessage: 'Token refresh failed: 401', content: [] };
  session.emit({ type: 'turn_end', message, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [message] });
  await flush();

  assert.deepEqual(events.map((e) => e.type), ['error']);
  assert.match(events[0].error, /401/);

  // The next, healthy run reports normally again.
  session.emit({ type: 'turn_end', message: { role: 'assistant', stopReason: 'stop', content: [] } });
  session.emit({ type: 'agent_end', messages: [] });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['error', 'turn_end', 'agent_end']);
});

// pi's auto-retry (agent-session.js#_processAgentEvent) runs AFTER agent_end: it
// emits agent_end to listeners, then in the SAME call stack -- before its first
// await -- emits auto_retry_start, or auto_retry_end {success:false} when retries
// are exhausted, and nothing at all when the error is not retryable or retry is
// off. So the backend holds a failed turn until one microtask after agent_end: a
// retry event in that stack cancels or finalises it; silence means the run ended.
// Before 2026-10-18 the FIRST failed attempt was reported as the terminal error,
// so a reply that succeeded on retry showed as failed in workspace chats and
// failed automation pi steps.
test('a failed turn the SDK retries is never reported; the recovered attempt is', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  const failed = { role: 'assistant', stopReason: 'error', errorMessage: '429 rate limit', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  session.emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage: '429 rate limit' });
  await flush();
  assert.deepEqual(events, [], 'a retried attempt is not the run end');

  // The retried attempt: auto_retry_end {success:true} comes at its message_end,
  // before its turn_end.
  session.emit({ type: 'auto_retry_end', success: true, attempt: 1 });
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'recovered' } });
  session.emit({ type: 'turn_end', message: { role: 'assistant', stopReason: 'stop', content: [] } });
  session.emit({ type: 'agent_end', messages: [] });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['text_delta', 'turn_end', 'agent_end']);
  assert.equal(events[1].text, 'recovered');
});

test('retries exhausted: one error carrying the final failure, and no agent_end', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  const failed = { role: 'assistant', stopReason: 'error', errorMessage: '503 service unavailable', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  session.emit({ type: 'auto_retry_end', success: false, attempt: 3, finalError: '503 service unavailable' });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['error']);
  assert.match(events[0].error, /503/);
});

// agent-session.js#_handleRetryableError (:1957-1971): an abort during the
// retry's backoff sleep emits auto_retry_end {success:false, finalError:'Retry
// cancelled'}. The hold was already released by auto_retry_start, so this event
// is the ONLY terminal signal the run gets. When the abort was NOT this
// backend's (an extension's abort, a manual compact -- :1235, :1744), the run
// failed and must say so; the user's own Stop is the test after this one.
test('a retry cancelled by something other than this backend ends the run with one error', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  const failed = { role: 'assistant', stopReason: 'error', errorMessage: '502 bad gateway', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  session.emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1000, errorMessage: '502 bad gateway' });
  await flush();
  session.emit({ type: 'auto_retry_end', success: false, attempt: 1, finalError: 'Retry cancelled' });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['error']);
  assert.match(events[0].error, /Retry cancelled/);
});

test('a held failure does not leak into the next session: session_ended clears it', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  session.emit({ type: 'turn_end', message: { role: 'assistant', stopReason: 'error', errorMessage: '500', content: [] }, toolResults: [] });
  // Torn down mid-run (rewind, new session): the manager synthesises this.
  session.emit({ type: 'session_ended' });
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'fresh' } });
  session.emit({ type: 'turn_end', message: { role: 'assistant', stopReason: 'stop', content: [] } });
  session.emit({ type: 'agent_end', messages: [] });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['text_delta', 'turn_end', 'agent_end']);
});

// The user's own Stop during a retry's backoff: backend.abort() -> session.abort()
// (agent-session.js:1028) -> abortRetry (:1992) -> the sleep rejects -> the same
// auto_retry_end 'Retry cancelled' (:1963). That is the user's decision, not a
// failure: workspace-agent-manager#abort and automation-agent's onAbort both end
// the turn themselves, so the backend reports nothing at all -- the shape
// claude-backend#abort already has. Matching the SDK's wording is not how it is
// told apart; the backend knows its own abort() was called.
test('a retry the user stops through backend.abort() is not reported as an error', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  const failed = { role: 'assistant', stopReason: 'error', errorMessage: '502 bad gateway', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  session.emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1000, errorMessage: '502 bad gateway' });
  await flush();
  backend.abort();
  session.emit({ type: 'auto_retry_end', success: false, attempt: 1, finalError: 'Retry cancelled' });
  await flush();
  assert.equal(session.aborted, true);
  assert.deepEqual(events, []);
});

// The abort belongs to the run it stopped. It is cleared at the NEXT run's
// agent_start, not at prompt(): the SDK serialises its event processing
// (agent-session.js:236, _agentEventQueue), so the cancelled retry's
// auto_retry_end is always delivered before the next run's agent_start, while a
// prompt() can be called before that late event arrives.
test('a user abort does not hide the NEXT run\'s failure', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  backend.abort();
  session.emit({ type: 'auto_retry_end', success: false, attempt: 1, finalError: 'Retry cancelled' });
  await flush();
  assert.deepEqual(events, []);

  session.emit({ type: 'agent_start' });
  const failed = { role: 'assistant', stopReason: 'error', errorMessage: 'Token refresh failed: 401', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['error']);
  assert.match(events[0].error, /401/);
});

// A context overflow is NOT retried (agent-session.js#_isRetryableError :1912).
// After agent_end, _processAgentEvent calls _checkCompaction (:342) in the same
// call stack, which compacts and continues: _runAutoCompaction emits
// compaction_start {reason:'overflow'} before its first await (:1440), then
// compaction_end {reason:'overflow', result, aborted:false, willRetry:true}
// (:1543) and agent.continue() 100ms later (:1550) -- a fresh run that reports
// itself. Reporting the held failure here showed an error row and released the
// workspace turn lock while the recovered answer streamed in.
test('a context overflow the SDK compacts and continues is never reported; the continued run is', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  const failed = { role: 'assistant', stopReason: 'error', errorMessage: 'prompt is too long: 210000 tokens > 200000 maximum', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  session.emit({ type: 'compaction_start', reason: 'overflow' });
  await flush();
  assert.deepEqual(events, [], 'a compacting overflow is not the run end');

  session.emit({ type: 'compaction_end', reason: 'overflow', result: { summary: 's' }, aborted: false, willRetry: true });
  await flush();
  assert.deepEqual(events, [], 'a successful compaction is not the run end either');

  session.emit({ type: 'agent_start' });
  session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'recovered' } });
  session.emit({ type: 'turn_end', message: { role: 'assistant', stopReason: 'stop', content: [] } });
  session.emit({ type: 'agent_end', messages: [] });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['text_delta', 'turn_end', 'agent_end']);
  assert.equal(events[1].text, 'recovered');
});

// _runAutoCompaction's catch (:1569-1579): compaction itself failed, so the SDK
// emits compaction_end {willRetry:false, errorMessage} and does not continue.
test('an overflow whose compaction fails ends the run with the compaction\'s error', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  const failed = { role: 'assistant', stopReason: 'error', errorMessage: 'prompt is too long', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  session.emit({ type: 'compaction_start', reason: 'overflow' });
  await flush();
  session.emit({ type: 'compaction_end', reason: 'overflow', result: undefined, aborted: false, willRetry: false, errorMessage: 'Context overflow recovery failed: 500' });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['error']);
  assert.match(events[0].error, /Context overflow recovery failed: 500/);
});

// Recovery already spent (_checkCompaction :1388-1397): compaction_end
// {willRetry:false, errorMessage} with NO compaction_start, synchronously after
// agent_end. Its message names the cause; the held 'prompt is too long' does not.
test('an overflow whose one recovery is already spent ends with the SDK\'s explanation', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  const failed = { role: 'assistant', stopReason: 'error', errorMessage: 'prompt is too long', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  session.emit({ type: 'compaction_end', reason: 'overflow', result: undefined, aborted: false, willRetry: false, errorMessage: 'Context overflow recovery failed after one compact-and-retry attempt.' });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['error']);
  assert.match(events[0].error, /after one compact-and-retry/);
});

// A THRESHOLD compaction after a non-retryable failure (_checkCompaction
// :1411-1429, the 'error' branch estimates tokens) does not retry the turn
// (willRetry false), so it must not cancel the held failure.
test('a threshold compaction does not hide a failed run', async () => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  const failed = { role: 'assistant', stopReason: 'error', errorMessage: 'Token refresh failed: 401', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  session.emit({ type: 'compaction_start', reason: 'threshold' });
  await flush();
  assert.deepEqual(events.map((e) => e.type), ['error']);
  assert.match(events[0].error, /401/);
});

// A subscriber that throws must not stop the others, and must never escape:
// the held failure is emitted from a microtask, outside every try/catch, where a
// throw is an uncaughtException and the dashboard's handler exits the process
// (server/index.js). Same contract as ChatSessionManager#_emitPi one layer up:
// isolate each handler and log the throw loudly, naming the event.
test('a throwing subscriber is isolated and logged on every emit path, the microtask included', async (t) => {
  const session = makeFakePiSession();
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args.map(String).join(' ')));
  const uncaught = [];
  const onUncaught = (err) => uncaught.push(err);
  process.on('uncaughtException', onUncaught);
  t.after(() => process.off('uncaughtException', onUncaught));
  backend.subscribe(() => { throw new Error('subscriber boom'); });
  const events = [];
  backend.subscribe((e) => events.push(e));
  await backend.getOrCreateSession();

  // Synchronous path.
  assert.doesNotThrow(() => session.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'x' } }));
  // Microtask path.
  const failed = { role: 'assistant', stopReason: 'error', errorMessage: '401', content: [] };
  session.emit({ type: 'turn_end', message: failed, toolResults: [] });
  session.emit({ type: 'agent_end', messages: [failed] });
  await flush();

  assert.deepEqual(uncaught, []);
  assert.deepEqual(events.map((e) => e.type), ['text_delta', 'error']);
  assert.equal(logged.length, 2);
  assert.match(logged[0], /text_delta/);
  assert.match(logged[0], /subscriber boom/);
  assert.match(logged[1], /error/);
});

// --- Stop (2026-10-18) -----------------------------------------------------
// The SDK's abort() is async (it awaits waitForIdle). A prompt sent before it
// settles saw isStreaming still true and went in as a FOLLOW-UP of the run
// being stopped -- whose loop exits before it reads follow-ups -- so the
// message sat in the SDK queue unanswered.

test('abort returns the settling promise, and a prompt waits for it', async () => {
  const session = makeFakePiSession();
  let release;
  session.abort = function () { this.aborted = true; return new Promise((r) => { release = () => { this.isStreaming = false; r(); }; }); };
  const backend = createPiBackend({ chatManager: makeFakeChatManager(session) });
  await backend.getOrCreateSession();
  session.isStreaming = true;
  const stopping = backend.abort();
  assert.ok(stopping instanceof Promise, 'abort reports when the run has stopped');
  const prompting = backend.prompt({ text: 'next' });
  await flush();
  assert.equal(session.promptCalls.length, 0, 'held until the abort settles');
  release();
  await stopping;
  await prompting;
  assert.equal(session.promptCalls.length, 1);
  assert.equal(session.promptCalls[0].options.streamingBehavior, undefined, 'a fresh run, not a follow-up');
});
