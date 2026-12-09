/**
 * INTERRUPTING AN ANSWER MUST STOP THE WORK, not just stop listening to it.
 *
 * The bug this locks down, from a real trace: barge in two or three times and
 * TTS dies with "TTS worker 0 exited (code null)", killing the rest of the
 * answer. The cause was that abandoning a synthesis abandoned only the STREAM.
 * tts-service's finally said so in as many words -- "The worker will run the
 * call to completion; we just stop forwarding" -- and with the pool at its
 * default of ONE worker the next answer queued behind that orphan until the
 * 30s no-chunk watchdog SIGKILLed the worker mid-sentence. The retry then had
 * no healthy worker to land on, so both attempts failed and the answer was
 * dropped.
 *
 * Two halves are pinned here:
 *   1. the PARENT tells the worker to stop when a consumer breaks out early,
 *      and stays silent when the stream ended on its own;
 *   2. the WORKER honours that between sentences -- which is possible because
 *      synthesis is sentence-by-sentence, even though a single ONNX generate()
 *      cannot be interrupted.
 *
 * Honest limitation: no kokoro here. The sentence loop is driven with a fake
 * generate(), and the parent with a fake worker entry, so this proves the
 * control flow and the protocol, not the audio.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';
import {
  streamSentences, splitSentences, markCancelled, forgetCancellation,
  isCancelled, cancelledCount, routeMessage,
} from '../scripts/dashboard/server/lib/tts-sentence-stream.js';

// ---------------------------------------------------------------------------
// the worker half: stop before the next sentence
// ---------------------------------------------------------------------------

const THREE = 'One sentence. Two sentence. Three sentence.';

/** A generate() that records what it was asked for. */
function makeGenerate(calls) {
  return async (sentence) => {
    calls.push(sentence);
    return { audio: new Float32Array([0.1, 0.2]), sampling_rate: 24000 };
  };
}

test('splits on sentence boundaries, and passes text through when there are none', () => {
  assert.deepEqual(splitSentences(THREE), ['One sentence.', 'Two sentence.', 'Three sentence.']);
  assert.deepEqual(splitSentences('no punctuation here'), ['no punctuation here']);
  assert.deepEqual(splitSentences('   '), ['   ']);
});

test('an uninterrupted stream speaks every sentence, in order, numbered from 1', async () => {
  const calls = [];
  const emitted = [];
  const out = await streamSentences({
    id: 1, text: THREE, generate: makeGenerate(calls), emit: (c) => emitted.push(c),
  });

  assert.equal(out.spoken, 3);
  assert.equal(out.cancelled, false);
  assert.deepEqual(calls, ['One sentence.', 'Two sentence.', 'Three sentence.']);
  assert.deepEqual(emitted.map((c) => c.sentenceIndex), [1, 2, 3]);
  assert.deepEqual(emitted.map((c) => c.text), calls);
  assert.equal(emitted.every((c) => c.isFinal === false), true);
  assert.equal(emitted[0].sampleRate, 24000);
});

test('a cancellation between sentences stops the work: one generate, not three', async () => {
  const calls = [];
  const emitted = [];
  // Cancel as soon as the first sentence has been synthesized -- exactly what a
  // barge-in does while the worker is mid-answer.
  const generate = async (sentence) => {
    calls.push(sentence);
    markCancelled(7);
    return { audio: new Float32Array([0]), sampling_rate: 24000 };
  };

  const out = await streamSentences({ id: 7, text: THREE, generate, emit: (c) => emitted.push(c) });

  assert.equal(calls.length, 1, 'the abandoned sentences must never be synthesized');
  assert.equal(out.spoken, 1);
  assert.equal(out.cancelled, true);
  assert.equal(emitted.length, 1, 'and nothing is emitted for them either');
});

test('a cancellation that lands before any work stops the whole call', async () => {
  const calls = [];
  markCancelled(9);
  const out = await streamSentences({ id: 9, text: THREE, generate: makeGenerate(calls), emit: () => {} });

  assert.equal(calls.length, 0);
  assert.equal(out.spoken, 0);
  assert.equal(out.cancelled, true);
});

test('cancelling one call does not touch another', async () => {
  const calls = [];
  markCancelled(11);
  const out = await streamSentences({ id: 12, text: THREE, generate: makeGenerate(calls), emit: () => {} });

  assert.equal(out.cancelled, false, 'id 12 was never cancelled');
  assert.equal(calls.length, 3);
  forgetCancellation(11);
});

test('cancelling an id that never ran, or ran already, is harmless', () => {
  markCancelled(999);
  assert.equal(isCancelled(999), true);
  forgetCancellation(999);
  assert.equal(isCancelled(999), false);
  forgetCancellation(999);                       // twice: still fine
  assert.equal(isCancelled(999), false);
});

test('the cancellation registry does not leak, on either exit path', async () => {
  const before = cancelledCount();

  await streamSentences({ id: 21, text: THREE, generate: makeGenerate([]), emit: () => {} });
  assert.equal(cancelledCount(), before, 'a normal finish leaves nothing behind');

  markCancelled(22);
  await streamSentences({ id: 22, text: THREE, generate: makeGenerate([]), emit: () => {} });
  assert.equal(cancelledCount(), before, 'a cancelled finish clears its own entry');
});

test('a failing generate still clears the entry', async () => {
  const before = cancelledCount();
  // Cancelled from INSIDE the call that then throws: the id is in the registry
  // at the moment the exception unwinds, which is the case the finally is for.
  // (Marking it beforehand would prove nothing -- the loop would stop at its
  // first check and never reach generate.)
  await assert.rejects(
    streamSentences({
      id: 23, text: THREE, emit: () => {},
      generate: async () => { markCancelled(23); throw new Error('kokoro exploded'); },
    }),
    /kokoro exploded/,
  );
  assert.equal(cancelledCount(), before);
});

test('abort is routed AROUND the FIFO queue; everything else goes through it', () => {
  // The whole point: the worker serializes calls, so an abort queued behind the
  // synthesis it is meant to cancel would be handled only once that synthesis
  // had finished -- a cancellation that cancels nothing.
  assert.equal(routeMessage('abort'), 'immediate');
  assert.equal(routeMessage('synthesizeStream'), 'queued');
  assert.equal(routeMessage('synthesize'), 'queued');
  assert.equal(routeMessage('start'), 'queued');
  assert.equal(routeMessage('listVoices'), 'queued');
});

test('the REAL worker answers an abort without loading the model', async () => {
  // The one seam the fakes above cannot reach: the worker's own dispatch, over a
  // real IPC channel. An abort is answered before anything touches kokoro, so
  // this costs a fork and no model load -- and it proves both that the file
  // still starts after the refactor and that the abort bypasses the FIFO queue
  // (nothing has been started, so a queued abort would answer only after a
  // 'start' that never comes).
  const workerPath = fileURLToPath(new URL('../scripts/dashboard/server/lib/tts-worker.js', import.meta.url));
  const child = fork(workerPath, [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  try {
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the worker never answered the abort')), 10_000);
      child.once('message', (m) => { clearTimeout(timer); resolve(m); });
      child.once('error', (e) => { clearTimeout(timer); reject(e); });
      child.send({ type: 'abort', id: 42 });
    });
    assert.equal(reply.type, 'aborted');
    assert.equal(reply.id, 42);
  } finally {
    child.kill('SIGKILL');
  }
});

// ---------------------------------------------------------------------------
// the parent half: say stop when the consumer walks away
// ---------------------------------------------------------------------------

/** A fake worker entry shaped like the ones _spawnWorker builds. */
function fakeEntry(sent) {
  return {
    worker: {
      pid: 1234,
      send: (m) => sent.push(m),
      kill: () => {},
      killed: false,
    },
    pending: new Map(),
    pendingCount: 0,
  };
}

/** Put a single fake worker in the pool and make the service look ready. */
function readyService(sent) {
  const svc = new TTSService();
  const entry = fakeEntry(sent);
  svc._workers = [entry];
  svc._ready = true;
  svc._voice = 'af_heart';
  return { svc, entry };
}

test('breaking out of a stream tells the worker to stop', async () => {
  const sent = [];
  const { svc, entry } = readyService(sent);

  const stream = svc.synthesizeStream('One. Two. Three.', {});
  const iterator = stream[Symbol.asyncIterator]();
  const first = iterator.next();

  // The service has registered the call; feed it one chunk, then walk away.
  const [id, pending] = [...entry.pending.keys()].map((k) => [k, entry.pending.get(k)])[0];
  pending.onChunk({ audio: Buffer.from([0, 0]), sampleRate: 24000, sentenceIndex: 1, text: 'One.', isFinal: false });
  await first;
  await iterator.return();

  const abort = sent.find((m) => m.type === 'abort');
  assert.ok(abort, 'an abandoned stream must send an abort');
  assert.equal(abort.id, id, 'and it must name the call being abandoned');
  assert.equal(entry.pending.has(id), false, 'the pending entry is dropped either way');
});

test('a stream that ends on its own sends no abort', async () => {
  const sent = [];
  const { svc, entry } = readyService(sent);

  const chunks = [];
  const stream = svc.synthesizeStream('One.', {});
  const iterator = stream[Symbol.asyncIterator]();
  const first = iterator.next();

  const [id, pending] = [...entry.pending.keys()].map((k) => [k, entry.pending.get(k)])[0];
  pending.onChunk({ audio: Buffer.from([0, 0]), sampleRate: 24000, sentenceIndex: 1, text: 'One.', isFinal: true });
  chunks.push((await first).value);
  pending.onEnd();
  const done = await iterator.next();

  assert.equal(done.done, true, 'the stream ended naturally');
  assert.equal(chunks.length, 1);
  assert.equal(sent.some((m) => m.type === 'abort'), false, 'nothing to abort: it finished');
  assert.equal(entry.pending.has(id), false);
});

test('aborting a worker that has already died does not throw', async () => {
  const sent = [];
  const { svc, entry } = readyService(sent);
  // Only the ABORT fails: the worker was alive when the call went out and died
  // while it was running, which is exactly the SIGKILL case.
  entry.worker.send = (m) => {
    if (m.type === 'abort') throw new Error('channel closed');
    sent.push(m);
  };

  const stream = svc.synthesizeStream('One. Two.', {});
  const iterator = stream[Symbol.asyncIterator]();
  const first = iterator.next();
  const pending = [...entry.pending.values()][0];
  pending.onChunk({ audio: Buffer.from([0, 0]), sampleRate: 24000, sentenceIndex: 1, text: 'One.', isFinal: false });
  await first;

  // The synthesizeStream send() already threw on the way in; walking away must
  // not throw a second time out of the finally.
  await assert.doesNotReject(() => iterator.return());
});
