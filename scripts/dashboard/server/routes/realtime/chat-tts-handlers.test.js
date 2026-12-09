/**
 * chat-tts-handlers tts_speak behavior (Option B rebuild):
 *  - the whole answer is streamed with NO app-level backpressure,
 *  - a failed segment is retried ONCE on a fresh worker,
 *  - a retry does NOT duplicate the chunks already sent (deterministic re-synth
 *    + dedup by sent-count),
 *  - a segment that fails twice emits tts_error and STOPS (never a silent skip,
 *    never a partial that pretends to be complete via tts_done).
 *
 * Kokoro itself is deterministic for a fixed (text, voice, speed), so a
 * re-synthesis yields the same chunk sequence -- that is what makes the
 * skip-already-sent dedup correct.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTtsState, handleTtsMessage } from './chat-tts-handlers.js';

const OPEN = 1;

/** A fake ws that records every JSON message and binary frame in send order. */
function makeWs() {
  const json = [];
  const binary = [];
  return {
    readyState: OPEN,
    OPEN,
    bufferedAmount: 0,
    send(data, opts) {
      if (opts && opts.binary) binary.push(Buffer.from(data));
      else json.push(JSON.parse(data));
    },
    _json: json,
    _binary: binary,
  };
}

/** One PCM chunk whose bytes encode `tag` so duplicates are detectable. */
function chunk(tag) {
  return { audio: Buffer.from([tag, tag]), sampleRate: 24000, text: 't' + tag, isFinal: false };
}

/**
 * Fake ttsService.synthesizeStream driven by a scripted list of behaviors, one
 * per call (call 0 = first segment, ...). Each behavior yields its `chunks`
 * then, if `throwAfter` is set, throws after emitting that many chunks.
 */
function makeTtsService(script) {
  let call = 0;
  return {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async start() {},
    async *synthesizeStream() {
      const behavior = script[call++] || { chunks: [] };
      let sent = 0;
      for (const c of behavior.chunks) {
        if (behavior.throwAfter != null && sent >= behavior.throwAfter) {
          throw new Error('synth blew up (scripted)');
        }
        yield c;
        sent++;
      }
      if (behavior.throwAfter != null && sent >= behavior.throwAfter) {
        throw new Error('synth blew up (scripted)');
      }
    },
    _calls: () => call,
  };
}

const deps = (ttsService) => ({ ttsService, sttConnectionId: 'test', profile: { event() {} } });

/** Two sentences per segment cap of 200 chars: craft text into N segments. */
function textForSegments(n) {
  // Each sentence is short; segmentTextForTts packs up to 200 chars, so make
  // each sentence long enough that it lands in its own segment.
  const long = 'x'.repeat(180);
  return Array.from({ length: n }, (_, i) => `${long} s${i}.`).join(' ');
}

async function speak(ws, ttsService, text) {
  const ttsState = createTtsState();
  ttsState.active = true;
  await handleTtsMessage(
    { type: 'tts_speak', text, messageId: 'm1', ttsSessionId: 'sess-1' },
    ws,
    ttsState,
    deps(ttsService),
  );
  // The synth loop runs in a detached async IIFE; let microtasks/timers drain.
  await new Promise((r) => setTimeout(r, 50));
}

test('happy path: every segment is streamed and tts_done is sent', async () => {
  const ws = makeWs();
  const svc = makeTtsService([
    { chunks: [chunk(1), chunk(2)] },
    { chunks: [chunk(3)] },
  ]);
  await speak(ws, svc, textForSegments(2));

  const audioTags = ws._binary.map((b) => b[0]);
  assert.deepEqual(audioTags, [1, 2, 3], 'all chunks delivered in order');
  assert.ok(ws._json.some((m) => m.type === 'tts_done'), 'tts_done sent');
  assert.ok(!ws._json.some((m) => m.type === 'tts_error'), 'no tts_error');
});

test('a segment that fails once is retried and its already-sent chunks are NOT duplicated', async () => {
  const ws = makeWs();
  // Segment 1 sends chunk 1, then throws before chunk 2. Retry re-synthesizes
  // the SAME sequence [1,2]; chunk 1 must be skipped (already sent), chunk 2 sent.
  const svc = makeTtsService([
    { chunks: [chunk(1), chunk(2)], throwAfter: 1 }, // attempt 1: send 1, throw
    { chunks: [chunk(1), chunk(2)] },                // retry: full sequence
    { chunks: [chunk(3)] },                          // segment 2
  ]);
  await speak(ws, svc, textForSegments(2));

  const audioTags = ws._binary.map((b) => b[0]);
  assert.deepEqual(audioTags, [1, 2, 3], 'chunk 1 appears exactly once (dedup on retry)');
  assert.ok(ws._json.some((m) => m.type === 'tts_done'), 'tts_done sent after recovery');
  assert.ok(!ws._json.some((m) => m.type === 'tts_error'), 'recovered failure is not surfaced as error');
});

test('a retry whose chunks are cut DIFFERENTLY (pocket) skips by audio sent, never repeating it', async () => {
  // Found by the independent review, 2026-10-30: pocket's chunks follow network
  // reads, so a retry is not cut like the first attempt. Skipping by chunk COUNT
  // would replay or drop audio; skipping by BYTES sent cannot repeat any.
  const ws = makeWs();
  const audio = (bytes) => ({ audio: Buffer.from(bytes), sampleRate: 24000, text: 't', isFinal: false });
  const svc = makeTtsService([
    { chunks: [audio([1, 1, 2, 2]), audio([3, 3, 4, 4])], throwAfter: 1 }, // 4 bytes sent, then fails
    { chunks: [audio([1, 1]), audio([2, 2, 3, 3, 4, 4])] },               // retry, cut differently
  ]);
  await speak(ws, svc, textForSegments(1));
  const bytes = [...Buffer.concat(ws._binary)];
  assert.deepEqual(bytes, [1, 1, 2, 2, 3, 3, 4, 4], 'every byte exactly once, in order');
});

test('a segment that fails twice emits tts_error and does NOT continue or send tts_done', async () => {
  const ws = makeWs();
  const svc = makeTtsService([
    { chunks: [chunk(1)] },                           // segment 1 ok
    { chunks: [chunk(2), chunk(3)], throwAfter: 0 },  // segment 2 attempt 1: throw immediately
    { chunks: [chunk(2), chunk(3)], throwAfter: 0 },  // segment 2 retry: throw again
    { chunks: [chunk(9)] },                           // segment 3 must NEVER run
  ]);
  await speak(ws, svc, textForSegments(3));

  const audioTags = ws._binary.map((b) => b[0]);
  assert.deepEqual(audioTags, [1], 'only segment 1 audio was delivered');
  assert.ok(ws._json.some((m) => m.type === 'tts_error'), 'failure surfaced as tts_error');
  assert.ok(!ws._json.some((m) => m.type === 'tts_done'), 'no tts_done on a fatal failure');
  assert.ok(svc._calls() <= 3, 'segment 3 was not synthesized after the fatal failure');
});

test('no tts_buffer_status handling remains (backpressure deleted)', () => {
  const ttsState = createTtsState();
  assert.ok(!('flowState' in ttsState), 'flowState removed from tts state');
});

// ---------------------------------------------------------------------------
// tts_start { warm: true }: a send is about to produce a reply, so page a warm
// but idle-trimmed worker back in now (measured on Butler's identical worker:
// first synth after 22h idle 868ms vs 525ms warm). At most once a minute.
// ---------------------------------------------------------------------------

function makeWarmService() {
  const warmed = [];
  return {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine: 'kokoro', voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async start() {},
    async synthesize(text) { warmed.push(text); return { audio: Buffer.alloc(2), sampleRate: 24000 }; },
    async *synthesizeStream() {},
    _warmed: warmed,
  };
}

test('tts_start with warm runs ONE throwaway synthesis, throttled per service', async () => {
  const svc = makeWarmService();
  const ws = makeWs();
  const st = createTtsState();
  await handleTtsMessage({ type: 'tts_start', config: { warm: true } }, ws, st, deps(svc));
  await handleTtsMessage({ type: 'tts_start', config: { warm: true } }, ws, st, deps(svc));
  await settle();
  assert.equal(svc._warmed.length, 1, 'a second nudge inside the window does nothing');
  assert.ok(!ws._json.some((m) => m.type === 'tts_audio_header'), 'the warm-up is never played');
});

test('tts_start without warm does not synthesize', async () => {
  const svc = makeWarmService();
  await handleTtsMessage({ type: 'tts_start', config: {} }, makeWs(), createTtsState(), deps(svc));
  await settle();
  assert.equal(svc._warmed.length, 0);
});

// ---------------------------------------------------------------------------
// tts_stream: speak a reply WHILE it is being written (2026-10-07). The client
// opens one stream per reply, pushes each sentence as it completes, and ends it
// when the run ends. Pieces are synthesized in order onto ONE playback session,
// so a later piece never preempts an earlier one the way a second tts_speak does.
// ---------------------------------------------------------------------------

/** A fake service that records every text it was asked to synthesize. */
function makeRecordingService({ failOn, engine = 'kokoro' } = {}) {
  const texts = [];
  let tag = 0;
  return {
    isReady: true,
    listVoices: () => ['af_heart'],
    resolve: (o = {}) => ({ engine, voice: o.voice ?? 'af_heart', speed: o.speed ?? 1, language: 'en-US' }),
    async start() {},
    async *synthesizeStream(text) {
      texts.push(text);
      if (failOn && failOn(text)) throw new Error('synth blew up (scripted)');
      tag += 1;
      yield chunk(tag);
    },
    _texts: texts,
  };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

async function streamMsg(ws, ttsState, svc, op, extra = {}) {
  await handleTtsMessage({ type: 'tts_stream', op, ttsSessionId: 'st-1', messageId: 'm1', ...extra },
    ws, ttsState, deps(svc));
  await settle();
}

const types = (ws) => ws._json.map((m) => m.type);

test('tts_stream: open announces ONE session, pieces play in order, done only after end', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  await streamMsg(ws, st, svc, 'open');
  await streamMsg(ws, st, svc, 'push', { text: 'Let me check your calendar.' });
  await streamMsg(ws, st, svc, 'push', { text: 'You have three meetings tomorrow.' });
  assert.equal(types(ws).filter((t) => t === 'tts_started').length, 1, 'one tts_started for the whole stream');
  assert.ok(!types(ws).includes('tts_done'), 'no tts_done before end');
  await streamMsg(ws, st, svc, 'end');
  assert.deepEqual(ws._binary.map((b) => b[0]), [1, 2], 'both pieces delivered, in order');
  assert.equal(types(ws).filter((t) => t === 'tts_done').length, 1, 'tts_done exactly once, after end');
  const headers = ws._json.filter((m) => m.type === 'tts_audio_header');
  assert.deepEqual(headers.map((h) => h.sequence), [1, 2], 'sequence continues across pushes');
  assert.ok(headers.every((h) => h.ttsSessionId === 'st-1'), 'every chunk rides the one session');
});

test('tts_stream: a drained queue reports tts_idle, and a later push resumes the same session', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  await streamMsg(ws, st, svc, 'open');
  await streamMsg(ws, st, svc, 'push', { text: 'Checking now.' });
  assert.ok(types(ws).includes('tts_idle'), 'idle reported once the queue drained');
  await streamMsg(ws, st, svc, 'push', { text: 'Found it.' });
  await streamMsg(ws, st, svc, 'end');
  assert.deepEqual(ws._binary.map((b) => b[0]), [1, 2]);
  assert.equal(types(ws).filter((t) => t === 'tts_started').length, 1, 'resuming does not re-announce');
  assert.equal(types(ws).at(-1), 'tts_done', 'the stream ends with tts_done, not tts_idle');
});

test('tts_stream: nothing is reported idle before the first push (2026-10-18)', async () => {
  // The reply speaker opens the stream at the run's first COMPLETE piece and
  // pushes that piece in the same dispatch, so an idle answering ZERO pushes
  // never describes a real gap. What it described instead, measured in
  // CONFIG/voice-trace.log 2026-10-18T18:49:08: the client marked itself
  // talking on tts_started, closed that session 30 ms later on this idle, and
  // the wake agent's quick quiet window re-armed the microphone ~2 s BEFORE
  // the first audio played. A wake word in that window fired from `armed`,
  // which could not interrupt the reply, so the mic recorded the app's voice.
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  await streamMsg(ws, st, svc, 'open');
  assert.deepEqual(types(ws), ['tts_started'], 'open announces the session and nothing else');
  await streamMsg(ws, st, svc, 'push', { text: 'Checking now.' });
  const idles = ws._json.filter((m) => m.type === 'tts_idle').map((m) => m.received);
  assert.deepEqual(idles, [1], 'the first idle answers the first push, never zero pushes');
});

test('tts_stream: every tts_idle says how many pushes it answers, unspeakable ones included', async () => {
  // The client marks itself quiet on an idle ONLY when it answers its latest
  // push; an idle that crossed a newer push on the wire must be ignorable.
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  const fence = '`'.repeat(3);
  await streamMsg(ws, st, svc, 'open');
  await streamMsg(ws, st, svc, 'push', { text: 'One.' });
  await streamMsg(ws, st, svc, 'push', { text: `${fence}\ncode\n${fence}` });
  const idles = ws._json.filter((m) => m.type === 'tts_idle').map((m) => m.received);
  assert.equal(idles.at(-1), 2, `the last idle answers both pushes, got ${idles}`);
  assert.ok(idles.includes(1), `an idle answered the first push, got ${idles}`);
});

test('tts_stream: only the first piece of the stream gets the short first cap', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  const twenty = 'one two three four five six seven eight nine ten eleven twelve thirteen '
    + 'fourteen fifteen sixteen seventeen eighteen nineteen twenty.';
  await streamMsg(ws, st, svc, 'open');
  await streamMsg(ws, st, svc, 'push', { text: twenty });
  await streamMsg(ws, st, svc, 'push', { text: twenty });
  await streamMsg(ws, st, svc, 'end');
  const words = svc._texts.map((t) => t.split(/\s+/).length);
  assert.ok(words[0] <= 8, `first piece <= 8 words, got ${words[0]}`);
  assert.ok(words.slice(1).every((n) => n <= 16), `later pieces <= 16 words, got ${words}`);
  const secondPushFirst = svc._texts.findIndex((t, i) => i > 0 && t.startsWith('one '));
  assert.ok(words[secondPushFirst] > 8, 'the second push is NOT cut at the first cap');
  assert.equal(svc._texts.join(' ').split(/\s+/).length, 40, 'every word was spoken');
});

test('tts_stream: a push without an open stream, or for another session, is ignored', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  await streamMsg(ws, st, svc, 'push', { text: 'Orphan sentence.' });
  assert.equal(svc._texts.length, 0, 'nothing synthesized without an open stream');
  await streamMsg(ws, st, svc, 'open');
  await streamMsg(ws, st, svc, 'push', { text: 'Wrong id.', ttsSessionId: 'other' });
  assert.equal(svc._texts.length, 0, 'a push for another session is not spoken');
});

test('tts_stream: tts_stop silences it, and later pushes stay silent', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  await streamMsg(ws, st, svc, 'open');
  await streamMsg(ws, st, svc, 'push', { text: 'First.' });
  await handleTtsMessage({ type: 'tts_stop', ttsSessionId: 'st-1' }, ws, st, deps(svc));
  await streamMsg(ws, st, svc, 'push', { text: 'After stop.' });
  await streamMsg(ws, st, svc, 'end');
  assert.deepEqual(svc._texts, ['First.'], 'nothing after the stop was synthesized');
  assert.ok(!types(ws).includes('tts_done'), 'a stopped stream reports no tts_done');
});

test('tts_stream: a manual tts_speak preempts the stream, whose later pushes are ignored', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  await streamMsg(ws, st, svc, 'open');
  await streamMsg(ws, st, svc, 'push', { text: 'Streaming.' });
  await handleTtsMessage({ type: 'tts_speak', text: 'Manual replay.', messageId: 'm2', ttsSessionId: 'sp-2' },
    ws, st, deps(svc));
  await settle();
  await streamMsg(ws, st, svc, 'push', { text: 'Late stream piece.' });
  assert.ok(!svc._texts.includes('Late stream piece.'), 'the preempted stream stays silent');
});

test('tts_stream: opening a new stream aborts the previous one', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  await streamMsg(ws, st, svc, 'open');
  await handleTtsMessage({ type: 'tts_stream', op: 'open', ttsSessionId: 'st-2', messageId: 'm2' },
    ws, st, deps(svc));
  await settle();
  await streamMsg(ws, st, svc, 'push', { text: 'For the old stream.' });
  assert.equal(svc._texts.length, 0, 'the old stream no longer accepts pieces');
});

test('tts_stream: a piece that fails twice reports tts_error and kills the stream', async () => {
  const ws = makeWs();
  const svc = makeRecordingService({ failOn: (t) => t.startsWith('Broken') });
  const st = createTtsState();
  await streamMsg(ws, st, svc, 'open');
  await streamMsg(ws, st, svc, 'push', { text: 'Broken piece.' });
  await streamMsg(ws, st, svc, 'push', { text: 'Never spoken.' });
  await streamMsg(ws, st, svc, 'end');
  assert.ok(types(ws).includes('tts_error'), 'the failure is reported');
  assert.ok(!svc._texts.includes('Never spoken.'), 'the stream stops after a fatal piece');
  assert.ok(!types(ws).includes('tts_done'), 'no tts_done pretends it was all read');
});

test('tts_stream: a push that normalizes to nothing (a code block) is skipped silently', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  const fence = '`'.repeat(3);
  await streamMsg(ws, st, svc, 'open');
  await streamMsg(ws, st, svc, 'push', { text: `${fence}js\nconst a = 1;\n${fence}` });
  await streamMsg(ws, st, svc, 'push', { text: 'After the code.' });
  await streamMsg(ws, st, svc, 'end');
  assert.deepEqual(svc._texts, ['After the code.']);
  assert.ok(!types(ws).includes('tts_error'), 'an unspeakable piece is not an error');
});

test('tts_stream: first_delta_to_first_audio_ms is profiled ONCE per server-driven stream, from firstDeltaAt', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  const events = [];
  const d = { ttsService: svc, sttConnectionId: 'test', profile: { event: (name, data) => events.push({ name, ...data }) } };
  const firstDeltaAt = Date.now() - 400;
  await handleTtsMessage({ type: 'tts_stream', op: 'open', ttsSessionId: 'live-1', firstDeltaAt }, ws, st, d);
  await handleTtsMessage({ type: 'tts_stream', op: 'push', ttsSessionId: 'live-1', text: 'One.' }, ws, st, d);
  await handleTtsMessage({ type: 'tts_stream', op: 'push', ttsSessionId: 'live-1', text: 'Two.' }, ws, st, d);
  await settle();
  const measured = events.filter((e) => e.name === 'first_delta_to_first_audio_ms');
  assert.equal(measured.length, 1, 'once per run, not per chunk');
  assert.equal(measured[0].ttsSessionId, 'live-1');
  assert.ok(measured[0].ms >= 400, `measured from the first delta, got ${measured[0].ms}`);
  assert.ok(measured[0].openToFirstAudioMs < measured[0].ms);
});

test('tts_stream: a client-driven stream (no firstDeltaAt) records no first_delta_to_first_audio_ms', async () => {
  const ws = makeWs();
  const svc = makeRecordingService();
  const st = createTtsState();
  const events = [];
  const d = { ttsService: svc, sttConnectionId: 'test', profile: { event: (name) => events.push(name) } };
  await handleTtsMessage({ type: 'tts_stream', op: 'open', ttsSessionId: 'c-1' }, ws, st, d);
  await handleTtsMessage({ type: 'tts_stream', op: 'push', ttsSessionId: 'c-1', text: 'One.' }, ws, st, d);
  await settle();
  assert.ok(ws._binary.length === 1, 'the piece was spoken');
  assert.ok(!events.includes('first_delta_to_first_audio_ms'));
});

// ---------------------------------------------------------------------------
// The cut follows the engine that will speak (2026-10-30): kokoro's short-first
// pieces exist for its time to first audio; pocket streams frames, so a 20-word
// sentence goes to it whole instead of as 8 + 12 words with a pause between.
// ---------------------------------------------------------------------------

const SENTENCE_20 = 'The quarterly report shows that revenue grew steadily across every region while costs fell slightly because new contracts took effect.';

test('tts_stream: pocket gets an ordinary sentence whole, kokoro still gets it short-first', async () => {
  for (const [engine, pieces] of [['pocket', 1], ['kokoro', 2]]) {
    const ws = makeWs();
    const svc = makeRecordingService({ engine });
    const st = createTtsState();
    await streamMsg(ws, st, svc, 'open');
    await streamMsg(ws, st, svc, 'push', { text: SENTENCE_20 });
    assert.equal(svc._texts.length, pieces, `${engine}: ${JSON.stringify(svc._texts)}`);
  }
});

test('tts_speak: pocket gets an ordinary sentence whole', async () => {
  const svc = makeRecordingService({ engine: 'pocket' });
  await handleTtsMessage({ type: 'tts_speak', text: SENTENCE_20, messageId: 'm1', ttsSessionId: 'sp-1' },
    makeWs(), createTtsState(), deps(svc));
  await settle();
  assert.deepEqual(svc._texts, [SENTENCE_20]);
});
