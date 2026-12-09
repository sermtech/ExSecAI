/**
 * STT SOAK / fault-injection acceptance harness.
 *
 * This is the acceptance gate that proves the STT streaming pipeline has NO
 * SILENT DROPS and recovers under load. It drives the REAL
 * StreamingSession + STTService.transcribe()/_recoverFromHang()/start()
 * production code paths end to end -- only the very bottom of the stack (the
 * Python worker's stdin/stdout line protocol, via `_send`/`_handleLine`) is
 * faked, exactly like test/stt-worker-recovery.test.js does. No real Python
 * subprocess, no network, no real wall-clock sleeps: hang/timeout recovery
 * is driven deterministically via node:test's mock.timers.
 *
 * Read alongside: scripts/dashboard/server/lib/stt-service.js,
 * test/stt-single-flight.test.js, test/stt-flush-tail.test.js,
 * test/stt-worker-recovery.test.js.
 *
 * Run with: node --import tsx/esm --test test/stt-soak.test.js
 */

import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { STTService } from '../scripts/dashboard/server/lib/stt-service.js';

// ---------------------------------------------------------------------------
// Shared harness helpers
// ---------------------------------------------------------------------------

const tick = () => new Promise((r) => setImmediate(r));
const ticks = async (n) => { for (let i = 0; i < n; i++) await tick(); };

/** Poll (via real microtask ticks, not sleeps) until predicate() is true. */
async function waitUntil(predicate, { tries = 500 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (predicate()) return;
    await tick();
  }
  throw new Error('condition not met in time');
}

const SAMPLE_RATE = 16000;
// Test-local mirrors of the (unexported) internal thresholds in
// stt-service.js -- MAX_BUFFER_SAMPLES (auto-flush) and MIN_AUDIO_SAMPLES
// (flush floor). Source is never touched; these numbers only pick buffer
// sizes so a single feedAudio() call reliably crosses the right line, same
// technique the existing stt-*.test.js files already use (e.g. the 16s/1s
// buffers in stt-flush-tail.test.js).
const AUTO_FLUSH_SAMPLES = SAMPLE_RATE * 15; // > MAX_BUFFER_SAMPLES threshold
const TAIL_SAMPLES = SAMPLE_RATE * 1;        // > MIN_AUDIO_SAMPLES, < auto-flush

function pcmBuffer(numSamples) {
  return Buffer.alloc(numSamples * 2);
}

/**
 * Build an STTService wired to a scripted fake worker. `_send` is overridden
 * so every "wire send" is captured in `sendLog`, but nothing auto-responds --
 * the test drives delivery explicitly via `deliver()`/`deliverError()`, or
 * lets a request hang on purpose. `svc.transcribe` is WRAPPED (not replaced):
 * the real timeout watchdog, `_pending` bookkeeping, and `_recoverFromHang()`
 * all still run unmodified; the wrapper only adds an order-correlated
 * call-level ledger (`callLog`) of what was fed and how it ultimately
 * settled (resolved-with-text / resolved-empty / rejected / still pending).
 */
function makeHarness({ requestTimeoutMs = 25 } = {}) {
  const svc = new STTService();
  svc._model = 'base';
  svc._ready = true;
  svc._requestTimeoutMs = requestTimeoutMs;

  let procCounter = 0;
  const makeProc = () => ({ id: ++procCounter, kill(sig) { this.killedWith = sig; } });
  svc._proc = makeProc();

  let startCalls = 0;
  svc.start = async (model) => {
    startCalls++;
    svc._model = model;
    svc._ready = true;
    svc._proc = makeProc();
  };

  /** @type {Array<{id: string, samples: number}>} FIFO log of every worker send. */
  const sendLog = [];

  svc._send = (obj) => {
    if (obj.cmd !== 'transcribe') return;
    sendLog.push({ id: obj.id, samples: obj.samples });
    // Deliberately inert: delivery is driven explicitly by the test via
    // deliver()/deliverError(), or left alone to hang on purpose.
  };

  function deliver(sendIndex, text) {
    const entry = sendLog[sendIndex];
    if (!entry) throw new Error(`no send logged at index ${sendIndex}`);
    svc._handleLine(JSON.stringify({ id: entry.id, text, duration_ms: 5 }));
  }

  function deliverError(sendIndex, message) {
    const entry = sendLog[sendIndex];
    if (!entry) throw new Error(`no send logged at index ${sendIndex}`);
    svc._handleLine(JSON.stringify({ id: entry.id, error: message }));
  }

  /** @type {Array<{samples: number, status: string, text?: string, error?: string}>} */
  const callLog = [];
  const realTranscribe = svc.transcribe.bind(svc);
  svc.transcribe = async (buf, numSamples, language) => {
    const entry = { samples: numSamples, status: 'pending' };
    callLog.push(entry);
    try {
      const result = await realTranscribe(buf, numSamples, language);
      entry.status = 'resolved';
      entry.text = result.text;
      return result;
    } catch (err) {
      entry.status = 'rejected';
      entry.error = err.message;
      throw err;
    }
  };

  return { svc, sendLog, callLog, deliver, deliverError, getStartCalls: () => startCalls };
}

/**
 * The headline "zero silent drops" invariant: every audio segment the test
 * fed and flushed (one ledger entry each) must correspond to exactly one
 * transcribe() call, and that call must have SETTLED (resolved or rejected)
 * -- never left dangling forever. This function is reused unchanged by both
 * the real soak test and the "harness detects a silent drop" control case
 * below, so both share the exact same detector.
 */
function assertZeroSilentDrops(ledger, callLog) {
  assert.equal(
    callLog.length,
    ledger.length,
    `fed ${ledger.length} audio segment(s) but only ${callLog.length} ever reached the worker -- silent drop`,
  );
  const unsettled = callLog.filter((c) => c.status === 'pending');
  assert.deepEqual(
    unsettled,
    [],
    `${unsettled.length} transcribe() call(s) left permanently pending -- silent drop`,
  );
}

// ---------------------------------------------------------------------------
// Test 1: the main N=100 soak
// ---------------------------------------------------------------------------

const N = 100;
// Fixed, non-overlapping deterministic schedule (no Math.random -- reproducible
// byte-for-byte across runs and across machines):
//  - 3 "hang" utterances: the shared worker wedges and never answers. Exercises
//    the real transcribe() watchdog -> _recoverFromHang() -> start() self-heal
//    path (the F4 bug class).
//  - 4 "overlap" utterances: a stop-under-load case -- the user stops speaking
//    (feeds a short tail) WHILE a prior transcription is still in flight, then
//    flush() is called. Exercises the real flush()-awaits-in-flight-then-
//    retries path (the F2 tail-loss bug class).
//  - 10 "empty" utterances: the (fake) worker legitimately returns empty text
//    (simulated VAD-filtered silence) -- expected to produce NO onResult event,
//    but still must be an ACCOUNTED, settled transcribe() call.
//  - the remaining 83 are "normal": fed, transcribed, produce stt_final.
const HANG_INDICES = new Set([20, 45, 70]);
const OVERLAP_INDICES = new Set([5, 33, 61, 87]);
const EMPTY_INDICES = new Set(Array.from({ length: 10 }, (_, k) => k * 10 + 9)); // 9,19,...,99

function classify(idx) {
  if (HANG_INDICES.has(idx)) return 'hang';
  if (OVERLAP_INDICES.has(idx)) return 'overlap';
  if (EMPTY_INDICES.has(idx)) return 'empty';
  return 'normal';
}

test('STT soak: 100 utterances -- zero silent drops, success-rate threshold, fault recovery, bounded ops', async () => {
  mock.timers.enable({ apis: ['setTimeout'] }); // only the transcribe() watchdog is mocked; setImmediate stays real
  try {
    const requestTimeoutMs = 25;
    const { svc, sendLog, callLog, deliver, getStartCalls } = makeHarness({ requestTimeoutMs });

    const results = [];
    const session = svc.createStreamingSession('soak-1', { onResult: (r) => results.push(r) });

    /** One entry per audio SEGMENT intentionally fed (overlap slots contribute 2). */
    const ledger = [];
    let virtualElapsedMs = 0;
    let hangsHandled = 0;

    for (let idx = 0; idx < N; idx++) {
      const kind = classify(idx);

      if (kind === 'normal') {
        const before = sendLog.length;
        session.feedAudio(pcmBuffer(AUTO_FLUSH_SAMPLES));
        await ticks(2);
        assert.equal(sendLog.length, before + 1, `utterance ${idx}: expected exactly one worker send`);
        deliver(before, `text-${idx}`);
        await ticks(2);
        ledger.push({ idx, kind, sendIndex: before });
      } else if (kind === 'empty') {
        const before = sendLog.length;
        session.feedAudio(pcmBuffer(AUTO_FLUSH_SAMPLES));
        await ticks(2);
        deliver(before, ''); // worker legitimately has nothing to say (silence)
        await ticks(2);
        ledger.push({ idx, kind, sendIndex: before });
      } else if (kind === 'hang') {
        const before = sendLog.length;
        session.feedAudio(pcmBuffer(AUTO_FLUSH_SAMPLES));
        await ticks(2);
        assert.equal(sendLog.length, before + 1, `utterance ${idx}: hang must still reach the worker send`);

        const startCallsBefore = getStartCalls();
        mock.timers.tick(requestTimeoutMs); // deterministically fire the real watchdog, no real sleep
        virtualElapsedMs += requestTimeoutMs;
        await ticks(3);

        // Real _recoverFromHang(): SIGKILLs the wedged proc and respawns via
        // the stubbed start() -- fault recovery, not a hang forever.
        await waitUntil(() => getStartCalls() === startCallsBefore + 1);
        await waitUntil(() => svc._ready === true && svc._recovering === false);
        hangsHandled++;
        ledger.push({ idx, kind, sendIndex: before });
      } else if (kind === 'overlap') {
        // Stop-under-load: main body auto-flushes and starts transcribing;
        // WHILE it is still in flight, the user stops (a short tail, below the
        // auto-flush threshold) and flush() fires. This is exactly the F2
        // tail-loss trigger -- the tail must be retried, not discarded.
        const beforeMain = sendLog.length;
        session.feedAudio(pcmBuffer(AUTO_FLUSH_SAMPLES));
        await ticks(2);
        assert.equal(sendLog.length, beforeMain + 1, `utterance ${idx}: overlap main send`);

        session.feedAudio(pcmBuffer(TAIL_SAMPLES));
        const flushPromise = session.flush(); // must await the in-flight main, then transcribe the tail
        await ticks(2);
        assert.equal(sendLog.length, beforeMain + 1, `utterance ${idx}: tail must not fire while main is in flight`);

        deliver(beforeMain, `text-${idx}-main`);
        await ticks(2);
        assert.equal(sendLog.length, beforeMain + 2, `utterance ${idx}: tail must be sent once main settles`);

        deliver(beforeMain + 1, `text-${idx}-tail`);
        await ticks(2);
        await flushPromise; // safe now -- both sends already delivered

        ledger.push({ idx, kind: 'overlap-main', sendIndex: beforeMain });
        ledger.push({ idx, kind: 'overlap-tail', sendIndex: beforeMain + 1 });
      }
    }

    // -----------------------------------------------------------------------
    // Invariant 1: ZERO SILENT DROPS (the headline invariant).
    // -----------------------------------------------------------------------
    assertZeroSilentDrops(ledger, callLog);

    const finals = results.filter((r) => r.type === 'stt_final');
    const errors = results.filter((r) => r.type === 'stt_error');

    let accountedFinal = 0;
    let accountedEmpty = 0;
    let accountedError = 0;
    const silentlyDropped = [];
    for (const entry of ledger) {
      const call = callLog[entry.sendIndex];
      if (call.status === 'resolved' && call.text) accountedFinal++;
      else if (call.status === 'resolved' && !call.text) accountedEmpty++;
      else if (call.status === 'rejected') accountedError++;
      else silentlyDropped.push(entry);
    }
    assert.deepEqual(silentlyDropped, [], `SILENT DROP DETECTED for: ${JSON.stringify(silentlyDropped)}`);
    assert.equal(
      accountedFinal + accountedEmpty + accountedError,
      ledger.length,
      'every fed segment must be accounted for exactly once (final, empty, or error)',
    );
    assert.equal(finals.length, accountedFinal, 'every non-empty resolved call must have produced an stt_final event');
    assert.equal(errors.length, accountedError, 'every rejected call must have produced an stt_error event');

    // -----------------------------------------------------------------------
    // Invariant 2: SUCCESS RATE.
    // Denominator excludes the 3 deliberately-hung segments: those are
    // EXPECTED to surface as stt_error (fault recovery working as designed),
    // not as a transcription-quality failure. Empty responses ARE included in
    // the denominator (10/104 segments simulate real silence/VAD-filtered
    // audio) because the point of this metric is "does the pipeline still
    // mostly produce usable text under a realistic noisy worker". With this
    // fixed schedule the exact rate is 91/101 = 90.099...% -- threshold set at
    // 90% (tight enough to catch a regression, with the exact value asserted
    // too so any schedule drift is caught immediately).
    // -----------------------------------------------------------------------
    const nonHangSegments = ledger.length - accountedError;
    const successRate = accountedFinal / nonHangSegments;
    assert.equal(accountedFinal, 91, 'expected exactly 91 successful finals for this fixed schedule');
    assert.equal(nonHangSegments, 101, 'expected exactly 101 non-hang segments for this fixed schedule');
    assert.ok(
      successRate >= 0.9,
      `success rate ${(successRate * 100).toFixed(1)}% fell below the 90% threshold (${accountedFinal}/${nonHangSegments})`,
    );

    // -----------------------------------------------------------------------
    // Invariant 3: FAULT INJECTION recovers, at most one utterance lost per kill.
    // -----------------------------------------------------------------------
    assert.equal(hangsHandled, HANG_INDICES.size, 'all scripted hangs must have been driven through recovery');
    assert.equal(getStartCalls(), HANG_INDICES.size, 'exactly one respawn per kill -- no extra, no missing');
    const hangCallStatuses = ledger.filter((e) => e.kind === 'hang').map((e) => callLog[e.sendIndex].status);
    assert.deepEqual(
      hangCallStatuses,
      Array(HANG_INDICES.size).fill('rejected'),
      'each hang must settle as exactly one rejected call (at most one utterance affected per kill)',
    );
    // The service must keep working after every kill: proven by
    // silentlyDropped being empty (asserted above) across a schedule where
    // many normal/empty/overlap utterances run after each hang (idx 20/45/70
    // are all followed by dozens more utterances in the 100-iteration loop).

    // -----------------------------------------------------------------------
    // Invariant 4: bounded ops / virtual latency (no real wall-clock sleeps).
    // Every hang costs exactly one watchdog period of MOCKED (virtual) time;
    // everything else is instantaneous in test time. This bounds the soak's
    // cost independent of real wall-clock speed -- deterministic across slow
    // or fast CI machines.
    // -----------------------------------------------------------------------
    assert.equal(virtualElapsedMs, HANG_INDICES.size * requestTimeoutMs, 'virtual elapsed time must equal exactly hangs * watchdog period');
    assert.ok(virtualElapsedMs <= 10 * requestTimeoutMs, 'virtual soak latency must stay boundedly small');
    assert.equal(sendLog.length, 104, 'expected exactly 104 worker sends for this fixed 100-utterance schedule');
    assert.equal(callLog.length, 104, 'expected exactly 104 settled transcribe() calls for this fixed schedule');
  } finally {
    mock.timers.reset();
  }
});

// ---------------------------------------------------------------------------
// Test 2: prove the harness has teeth -- it must go RED on a real silent
// drop, not rubber-stamp everything green.
// ---------------------------------------------------------------------------

/**
 * A deliberately BUGGY streaming session double reproducing the pre-fix F2
 * tail-loss behavior: flush() while a transcription is in flight discards
 * the buffered tail instead of awaiting the in-flight call and retrying it
 * afterward (compare to the real StreamingSession.flush() in
 * scripts/dashboard/server/lib/stt-service.js, which awaits `_inFlightDone`
 * before retrying). This is a test-local double only -- no source file is
 * touched -- built solely to prove `assertZeroSilentDrops` actually detects
 * a real silent drop rather than trivially passing.
 */
class PreFixBuggyStreamingSession {
  constructor(svc, onResult) {
    this._svc = svc;
    this._onResult = onResult;
    this._audioChunks = [];
    this._totalSamples = 0;
    this._inFlight = false;
  }

  feedAudio(buf) {
    this._audioChunks.push(buf);
    this._totalSamples += buf.length / 2;
    if (this._totalSamples >= AUTO_FLUSH_SAMPLES) this._transcribeBuffer();
  }

  async flush() {
    if (this._totalSamples < TAIL_SAMPLES) {
      this._audioChunks = [];
      this._totalSamples = 0;
      return;
    }
    if (this._inFlight) {
      // BUG (pre-fix F2 behavior): the tail is dropped on the floor instead
      // of being awaited and retried once the in-flight call settles.
      this._audioChunks = [];
      this._totalSamples = 0;
      return;
    }
    await this._transcribeBuffer();
  }

  async _transcribeBuffer() {
    if (this._inFlight || this._audioChunks.length === 0) return;
    this._inFlight = true;
    const buf = Buffer.concat(this._audioChunks);
    const samples = this._totalSamples;
    this._audioChunks = [];
    this._totalSamples = 0;
    try {
      const result = await this._svc.transcribe(buf, samples);
      if (result.text) this._onResult({ type: 'stt_final', text: result.text });
    } catch (err) {
      this._onResult({ type: 'stt_error', message: err.message });
    } finally {
      this._inFlight = false;
    }
  }
}

test('harness detects a silent drop (control case: RED on pre-fix behavior, GREEN on the real fix)', async () => {
  // --- RED: the buggy double reproduces the F2 tail-loss bug ---
  {
    const { svc, deliver, callLog } = makeHarness();
    const results = [];
    const ledger = [];
    const buggy = new PreFixBuggyStreamingSession(svc, (r) => results.push(r));

    buggy.feedAudio(pcmBuffer(AUTO_FLUSH_SAMPLES)); // main -> auto-flush, goes in flight
    await ticks(2);
    ledger.push({ segment: 'main' });

    buggy.feedAudio(pcmBuffer(TAIL_SAMPLES));
    const flushPromise = buggy.flush(); // BUG: silently drops the tail while main is in flight
    ledger.push({ segment: 'tail' });
    await ticks(2);

    deliver(0, 'main-text'); // let the main transcription settle
    await ticks(2);
    await flushPromise;

    assert.throws(
      () => assertZeroSilentDrops(ledger, callLog),
      /silent drop/,
      'the harness must go RED against a real silent-drop bug -- it must not rubber-stamp it',
    );
    // Confirm exactly what tripped it: 2 segments fed, only 1 ever reached the worker.
    assert.equal(ledger.length, 2);
    assert.equal(callLog.length, 1, 'the buggy double must have swallowed the tail before it ever reached transcribe()');
    assert.equal(results.filter((r) => r.type === 'stt_final').length, 1, 'only the main utterance surfaced -- the tail vanished with no error, no final, nothing');
  }

  // --- GREEN: the exact same scenario against the REAL StreamingSession ---
  {
    const { svc, deliver, callLog, sendLog } = makeHarness();
    const results = [];
    const ledger = [];
    const session = svc.createStreamingSession('control', { onResult: (r) => results.push(r) });

    session.feedAudio(pcmBuffer(AUTO_FLUSH_SAMPLES)); // main -> auto-flush, goes in flight
    await ticks(2);
    ledger.push({ segment: 'main' });

    session.feedAudio(pcmBuffer(TAIL_SAMPLES));
    const flushPromise = session.flush(); // real fix: awaits in-flight main, then retries the tail
    ledger.push({ segment: 'tail' });
    await ticks(2);
    assert.equal(sendLog.length, 1, 'tail must not fire while main is still in flight');

    deliver(0, 'main-text');
    await ticks(2);
    assert.equal(sendLog.length, 2, 'the real session must send the tail once main settles');

    deliver(1, 'tail-text');
    await ticks(2);
    await flushPromise;

    assert.doesNotThrow(
      () => assertZeroSilentDrops(ledger, callLog),
      'the real StreamingSession must NOT trip the silent-drop invariant',
    );
    assert.equal(
      results.filter((r) => r.type === 'stt_final').length,
      2,
      'both the main utterance and the tail must reach the user',
    );
  }
});
