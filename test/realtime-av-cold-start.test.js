/**
 * RED phase: the audio spoken while the STT worker is COLD must not be thrown away.
 *
 * The owner's report: "the first hey jarvis conversation always fails... it
 * seems it takes a few seconds to load." Every later turn works.
 *
 * THE MECHANISM. The wake word fires and the client starts streaming PCM
 * immediately -- it gates only on its own state, never on `stt_ready`. On the
 * server, `stt_start` does `await sttService.start(model)` BEFORE assigning
 * `sttStream`, and on a cold worker that await is the Python spawn plus a GGUF
 * load: the documented "~2 minute cold start", open since 2026-07-23 and never
 * investigated. Throughout it, `handleBinary` sees a null `sttStream` and
 * DISCARDS every frame -- and it is not queued on `avChain`, so the frames are
 * not even deferred. The turn then ends on the client's 12s cap with no partial,
 * no transcript, and no error anywhere: `start()` did not fail, it was slow.
 *
 * Two fixes, and they are different in kind. The CAUSE is that nothing warms the
 * STT worker at boot (the Smart Turn service is warmed; STT is not), so the load
 * happens inside a live turn -- fixed in index.js. This file pins the second,
 * which is the one that decides whether the user's WORDS survive: the audio that
 * arrived during the await is already sitting in the `utterance` buffer for
 * end-of-turn scoring, and it is simply never handed to the session that was
 * just created. Feeding it also covers a mid-session worker respawn, which no
 * amount of boot warming can prevent.
 *
 * Raising the client's timeouts would NOT fix this. It would convert "the turn
 * fails" into "the turn returns a transcript missing its first words".
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { attachRealtimeAV } from '../scripts/dashboard/server/lib/realtime-av.js';

/** Let the queued handler start, as a later ws event would. */
const tick = () => new Promise((r) => setTimeout(r, 0));

function fakeWs() {
  const sent = [];
  return {
    readyState: 1,
    OPEN: 1,
    sent,
    send(payload) {
      if (typeof payload === 'string') sent.push(JSON.parse(payload));
      else sent.push({ __binary: true, payload });
    },
  };
}

/** An STT service whose `start` is SLOW, as a cold worker's is. */
function coldSttService() {
  let release;
  const loaded = new Promise((r) => { release = r; });
  const stream = {
    fed: [],
    feedAudio(buf) { stream.fed.push(buf); },
    async flush() { return { text: '' }; },
  };
  return {
    release,
    stream,
    isReady: false,
    async start() { await loaded; },
    createStreamingSession() { return stream; },
    removeStreamingSession() {},
  };
}

test('audio spoken during a cold model load reaches the session, it is not discarded', async () => {
  const ws = fakeWs();
  const svc = coldSttService();
  const av = attachRealtimeAV(ws, { sttService: svc, sttConnectionId: 'c1' });

  // The wake word fired; the client opens the turn and starts talking at once.
  // The tick matters and is faithful: stt_start is a JSON message and the audio
  // arrives in LATER ws events, so the handler (which resets the utterance
  // buffer before its await) has already begun by the time frames land.
  const started = av.handleMessage({ type: 'stt_start', turnId: 't1' });
  await tick();
  av.handleBinary(Buffer.from([1, 2, 3, 4]));
  av.handleBinary(Buffer.from([5, 6, 7, 8]));

  assert.equal(svc.stream.fed.length, 0, 'nothing can be fed yet -- there is no session');

  // The model finishes loading.
  svc.release();
  await started;

  const bytes = Buffer.concat(svc.stream.fed);
  assert.deepEqual([...bytes], [1, 2, 3, 4, 5, 6, 7, 8],
    'the words spoken while it was loading are handed to the new session, in order');
});

test('and live audio still flows normally afterwards', async () => {
  const ws = fakeWs();
  const svc = coldSttService();
  const av = attachRealtimeAV(ws, { sttService: svc, sttConnectionId: 'c1' });

  const started = av.handleMessage({ type: 'stt_start', turnId: 't1' });
  await tick();
  av.handleBinary(Buffer.from([1]));
  svc.release();
  await started;

  av.handleBinary(Buffer.from([2]));
  assert.deepEqual([...Buffer.concat(svc.stream.fed)], [1, 2],
    'the backfill does not replace the live path, it precedes it');
});

test('a turn that opened with NO audio yet feeds nothing', async () => {
  // The ordinary warm case: `resetUtterance` runs before the await, so an empty
  // buffer means nothing was said, and feeding an empty frame would be noise.
  const ws = fakeWs();
  const svc = coldSttService();
  const av = attachRealtimeAV(ws, { sttService: svc, sttConnectionId: 'c1' });

  const started = av.handleMessage({ type: 'stt_start', turnId: 't1' });
  svc.release();
  await started;

  assert.equal(svc.stream.fed.length, 0);
});

test('the backfill does not leak the PREVIOUS turn into a new one', async () => {
  // `utterance` is a rolling buffer used for end-of-turn scoring and survives
  // between turns; `stt_start` resets it before the await for exactly this
  // reason. If the backfill were taken from anything else, turn two would open
  // with turn one's words in it.
  const ws = fakeWs();
  const svc = coldSttService();
  const av = attachRealtimeAV(ws, { sttService: svc, sttConnectionId: 'c1' });

  const first = av.handleMessage({ type: 'stt_start', turnId: 't1' });
  await tick();
  av.handleBinary(Buffer.from([9, 9]));
  svc.release();
  await first;
  svc.stream.fed.length = 0;

  // A second turn, on a now-warm service, with nothing said yet.
  await av.handleMessage({ type: 'stt_stop' });
  await av.handleMessage({ type: 'stt_start', turnId: 't2' });

  assert.equal(svc.stream.fed.length, 0, 'turn two does not inherit turn one');
});
