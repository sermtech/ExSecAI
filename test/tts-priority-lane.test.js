/**
 * The TTS priority lane: background syntheses (cue renders) never stand in
 * front of a live reply for longer than ONE synthesis.
 *
 * Measured 2026-10-08 (docs/plans/2026-10-08-tts-priority-lazy-cues-mic-reacquire.md):
 * every voice save started a 258-file cue render, all of it sent straight to
 * the ONE kokoro worker, whose FIFO queue made each reply sentence wait behind
 * every queued cue -- an audible pause, and twice a live call SIGKILLed by the
 * 30 s watchdog for time it spent queued. Background jobs now wait in the
 * PARENT, so the worker's own queue never holds more than one of them.
 *
 * The fake worker below is FIFO and serial, as tts-worker.js is (its
 * `workerBusy` chain): a message sent while another is processing waits.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A serial FIFO worker wired exactly as TTSService._spawnWorker wires a fork.
 * `events` records what the worker saw, in order: `send:<text>` when the
 * parent sent it, `done:<text>` when the worker finished it.
 */
function makeFifoEntry(svc, index, events, { delayMs = 10, chunks = 3, chunkGapMs = 15, hang = () => false, started = true } = {}) {
  const emitter = new EventEmitter();
  /** @type {Array<() => Promise<void>>} */
  const backlog = [];
  let busy = false;
  let killed = false;
  const reply = (m) => { if (!killed) emitter.emit('message', m); };
  const pumpWorker = async () => {
    if (busy) return;
    busy = true;
    while (backlog.length > 0 && !killed) await backlog.shift()();
    busy = false;
  };
  const worker = Object.assign(emitter, {
    send(msg) {
      if (msg.type === 'abort') return;
      if (msg.type === 'start') {
        setTimeout(() => reply({ id: msg.id, type: 'started', voice: 'af_heart', voices: ['af_heart'] }), 5);
        return;
      }
      events.push(`send:${msg.text}`);
      backlog.push(async () => {
        if (hang(msg)) { await new Promise(() => { /* hung in native generate() */ }); }
        if (msg.type === 'synthesize') {
          await sleep(delayMs);
          events.push(`done:${msg.text}`);
          reply({ id: msg.id, type: 'result', audio: new Uint8Array([1]), sampleRate: 24000, duration_ms: 5 });
        } else if (msg.type === 'synthesizeStream') {
          for (let i = 0; i < chunks; i++) {
            await sleep(chunkGapMs);
            reply({ id: msg.id, type: 'chunk', audio: new Uint8Array([1, 2]), sampleRate: 24000, sentenceIndex: i, text: msg.text, isFinal: i === chunks - 1 });
          }
          events.push(`done:${msg.text}`);
          reply({ id: msg.id, type: 'streamEnd' });
        }
      });
      pumpWorker();
    },
    kill() {
      killed = true;
      setImmediate(() => emitter.emit('exit', null, 'SIGKILL'));
    },
  });
  const entry = { worker, pending: new Map(), pendingCount: 0, started };
  worker.on('message', (m) => svc._handleWorkerMessage(entry, m));
  worker.on('error', (e) => svc._handleWorkerError(entry, index, e));
  worker.on('exit', (code, signal) => svc._handleWorkerExit(entry, index, code, signal));
  return entry;
}

function readyService(events, workerOpts) {
  const svc = new TTSService();
  svc._ready = true;
  svc._workers = [makeFifoEntry(svc, 0, events, workerOpts)];
  return svc;
}

/** Background texts the worker was SENT between two event indexes. */
function bgSentBetween(events, from, to) {
  return events.slice(from, to).filter((e) => e.startsWith('send:bg'));
}

test('(a) 40 queued background jobs: a live call waits behind at most ONE, and none is sent while it runs', async () => {
  const events = [];
  const svc = readyService(events);
  const bg = [];
  for (let i = 0; i < 40; i++) bg.push(svc.synthesize(`bg${i}`, { priority: 'background' }));
  // Let the first background job reach the worker, as a cue render would have.
  await sleep(1);

  const live = svc.synthesize('live');
  await live;
  const sentLive = events.indexOf('send:live');
  const doneLive = events.indexOf('done:live');
  assert.ok(bgSentBetween(events, 0, sentLive).length <= 1, `at most one background job ahead of the live call: ${events.slice(0, sentLive + 1)}`);
  // The live call's own queue position is what the 30 s watchdog charges; a
  // background job slipped onto the worker DURING it would sit in front of the
  // next live call (the reply's next segment, a Telegram voice note).
  assert.deepEqual(bgSentBetween(events, sentLive, doneLive), [], 'no background job may be sent while a live call is in flight');

  await Promise.all(bg);
});

test('(b) background jobs go to the worker one at a time and resume after the live call', async () => {
  const events = [];
  const svc = readyService(events);
  const bg = [];
  for (let i = 0; i < 5; i++) bg.push(svc.synthesize(`bg${i}`, { priority: 'background' }));
  // Count sends minus completions at every step of the event log.
  const live = svc.synthesize('live');
  await live;
  await Promise.all(bg);
  let outstanding = 0;
  let maxOutstanding = 0;
  for (const e of events) {
    if (e.startsWith('send:bg')) outstanding++;
    if (e.startsWith('done:bg')) outstanding--;
    maxOutstanding = Math.max(maxOutstanding, outstanding);
  }
  assert.equal(maxOutstanding, 1, `never more than one background job on the worker: ${events}`);
  const afterLive = events.slice(events.indexOf('done:live'));
  assert.ok(afterLive.some((e) => e.startsWith('send:bg')), 'background work resumes once the live call has finished');
  assert.equal(events.filter((e) => e.startsWith('done:bg')).length, 5, 'every background job ran');
});

test('(c) a live stream in progress holds background dispatch until it ends', async () => {
  const events = [];
  const svc = readyService(events, { chunks: 4, chunkGapMs: 15 });
  const chunks = [];
  const bgDone = [];
  const streamDone = (async () => {
    for await (const c of svc.synthesizeStream('stream')) {
      chunks.push(c);
      // Queue cue work between the stream's sentences.
      if (chunks.length === 1) {
        for (let i = 0; i < 3; i++) bgDone.push(svc.synthesize(`bg${i}`, { priority: 'background' }));
      }
    }
  })();
  await streamDone;
  assert.equal(chunks.length, 4);
  // The generator's finally has run once for-await ends, so the stream is no
  // longer live; nothing was sent until then.
  const doneStream = events.indexOf('done:stream');
  assert.deepEqual(bgSentBetween(events, 0, doneStream), [], `no background job sent mid-stream: ${events}`);
  await Promise.all(bgDone);
  assert.equal(events.filter((e) => e.startsWith('done:bg')).length, 3);
});

test('(d) a background job aborted before dispatch rejects AbortError and never reaches the worker', async () => {
  const events = [];
  const svc = readyService(events);
  const first = svc.synthesize('bg0', { priority: 'background' });
  const ac = new AbortController();
  const second = svc.synthesize('bg1', { priority: 'background', signal: ac.signal });
  ac.abort();
  await assert.rejects(second, (err) => err.name === 'AbortError');
  await first;
  await sleep(30);
  assert.ok(!events.includes('send:bg1'), `aborted job must never be sent: ${events}`);

  // Already aborted at the call: refused at once.
  const pre = new AbortController();
  pre.abort();
  await assert.rejects(svc.synthesize('bg2', { priority: 'background', signal: pre.signal }), (err) => err.name === 'AbortError');
  assert.ok(!events.includes('send:bg2'));
});

test('(e) a background job aborted after dispatch rejects AbortError, and the next one still runs', async () => {
  const events = [];
  const svc = readyService(events, { delayMs: 20 });
  const ac = new AbortController();
  const first = svc.synthesize('bg0', { priority: 'background', signal: ac.signal });
  const second = svc.synthesize('bg1', { priority: 'background' });
  await sleep(5);
  assert.ok(events.includes('send:bg0'), 'precondition: the first job is on the worker');
  ac.abort();
  await assert.rejects(first, (err) => err.name === 'AbortError');
  const result = await second;
  assert.equal(result.sampleRate, 24000);
  assert.ok(events.includes('done:bg0'), 'a dispatched job is allowed to finish');
});

test('(f) release() rejects every queued background job', async () => {
  const events = [];
  const svc = readyService(events, { delayMs: 50 });
  const jobs = [];
  for (let i = 0; i < 4; i++) jobs.push(svc.synthesize(`bg${i}`, { priority: 'background' }));
  await sleep(1);
  svc.release('test');
  const settled = await Promise.allSettled(jobs);
  assert.deepEqual(settled.map((s) => s.status), ['rejected', 'rejected', 'rejected', 'rejected']);
  assert.deepEqual(events.filter((e) => e.startsWith('send:')), ['send:bg0'], 'queued jobs never reached a worker');
});

test('(f2) shutdown() rejects every queued background job', async () => {
  const events = [];
  const svc = readyService(events, { delayMs: 50 });
  const jobs = [];
  for (let i = 0; i < 3; i++) jobs.push(svc.synthesize(`bg${i}`, { priority: 'background' }));
  await sleep(1);
  svc.shutdown();
  const settled = await Promise.allSettled(jobs);
  assert.deepEqual(settled.map((s) => s.status), ['rejected', 'rejected', 'rejected']);
});

test('(g) an unknown priority throws; an explicit live priority works', async () => {
  const events = [];
  const svc = readyService(events);
  await assert.rejects(svc.synthesize('x', { priority: 'urgent' }), /priority/);
  assert.equal(events.length, 0);
  const r = await svc.synthesize('y', { priority: 'live' });
  assert.equal(r.sampleRate, 24000);
});

test('the lane survives a watchdog kill: the next background job runs on the replacement', async () => {
  const events = [];
  const svc = new TTSService();
  svc._ready = true;
  svc._synthTimeoutMs = 80;
  svc._workers = [makeFifoEntry(svc, 0, events, { hang: (msg) => msg.text === 'bg0' })];
  svc._spawnWorker = (i) => makeFifoEntry(svc, i, events, { started: false });

  const hung = svc.synthesize('bg0', { priority: 'background' });
  const next = svc.synthesize('bg1', { priority: 'background' });
  await assert.rejects(hung, /unresponsive/);
  const r = await next;
  assert.equal(r.sampleRate, 24000);
  assert.ok(events.includes('done:bg1'));
});
