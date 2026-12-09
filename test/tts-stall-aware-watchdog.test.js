/**
 * The TTS pool's hang watchdogs judge the WORKER, not the server's own clock,
 * and a retry after a watchdog kill lands on the REPLACEMENT worker.
 *
 * Found on a phone 2026-10-07: "TTS failed on segment 1 after 2 attempts: TTS
 * worker 0 exited (code null)". The dashboard log shows the main event loop
 * frozen for 17.7 s and 23.6 s just before it, while the reply's first piece
 * (at most 8 words, ~0.5 s of synthesis) was in flight:
 *   1. The 30 s no-chunk watchdog runs on that frozen loop, so the freeze was
 *      charged to the worker and a likely-healthy worker was SIGKILLed.
 *   2. The retry picked the SAME worker -- a pool of one, and kill() is
 *      asynchronous, so nothing marked it as going -- sent it the piece, and
 *      failed the moment its exit arrived.
 *
 * Real timers with a shortened budget (`_synthTimeoutMs`), because the stall
 * is a real blocked event loop; the mock clock cannot freeze anything.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';

/** Hold the event loop, as the dashboard's 17-24 s stalls did. */
function blockLoop(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) { /* frozen */ }
}

/**
 * A scripted worker wired exactly as TTSService._spawnWorker wires a real fork
 * ('message' / 'error' / 'exit'). `onSend(msg, reply)` decides what the worker
 * does with each message; `reply(m)` delivers an IPC message. kill() exits on a
 * later tick, as an OS-reaped child does. A REPLACEMENT is built with
 * started: false, exactly as _spawnWorker builds one.
 */
function makeEntry(svc, index, onSend, log = [], { started = true } = {}) {
  const emitter = new EventEmitter();
  let killed = false;
  const reply = (m) => { log.push(`reply:${m.type}`); emitter.emit('message', m); };
  const worker = Object.assign(emitter, {
    send(msg) {
      log.push(`send:${msg.type}`);
      onSend(msg, reply);
    },
    kill() {
      killed = true;
      setImmediate(() => emitter.emit('exit', null, 'SIGKILL'));
    },
  });
  const entry = { worker, pending: new Map(), pendingCount: 0, started, wasKilled: () => killed, log };
  worker.on('message', (m) => svc._handleWorkerMessage(entry, m));
  worker.on('error', (e) => svc._handleWorkerError(entry, index, e));
  worker.on('exit', (code, signal) => svc._handleWorkerExit(entry, index, code, signal));
  return entry;
}

function chunkFor(msg) {
  return { id: msg.id, type: 'chunk', audio: new Uint8Array([1, 2]), sampleRate: 24000, sentenceIndex: 0, text: msg.text, isFinal: true };
}

/** A replacement that loads at once and answers nothing else. */
function idleReplacement(svc) {
  return (i) => makeEntry(svc, i, (msg, reply) => {
    if (msg.type === 'start') reply({ id: msg.id, type: 'started', voice: 'af_heart', voices: ['af_heart'] });
  }, [], { started: false });
}

async function drain(gen) {
  const out = [];
  for await (const c of gen) out.push(c);
  return out;
}

function readyService(budgetMs) {
  const svc = new TTSService();
  svc._ready = true;
  svc._synthTimeoutMs = budgetMs;
  return svc;
}

test('control: a worker that never answers is still killed once its budget is spent', async () => {
  const svc = readyService(100);
  const entry = makeEntry(svc, 0, () => { /* hung: never replies */ });
  svc._workers = [entry];
  svc._spawnWorker = idleReplacement(svc);

  await assert.rejects(drain(svc.synthesizeStream('hello')), /unresponsive/);
  assert.equal(entry.wasKilled(), true);
});

test('a stream: time the SERVER spent frozen is not charged to the worker', async () => {
  const svc = readyService(200);
  const entry = makeEntry(svc, 0, (msg, reply) => {
    if (msg.type !== 'synthesizeStream') return;
    // The server freezes for 600 ms, three times the budget, almost at once.
    setTimeout(() => blockLoop(600), 1);
    // The worker's answer is due at 250 ms of wall time. The server was alive
    // for only a few of those milliseconds, so the worker has not had its
    // budget, and killing it would blame it for the server's stall.
    setTimeout(() => { reply(chunkFor(msg)); reply({ id: msg.id, type: 'streamEnd' }); }, 250);
  });
  svc._workers = [entry];
  svc._spawnWorker = idleReplacement(svc);

  const chunks = await drain(svc.synthesizeStream('hello'));
  assert.equal(chunks.length, 1, 'the chunk the worker produced must be delivered');
  assert.equal(entry.wasKilled(), false, 'a worker must not be killed for the server freezing');
});

test('a one-shot call: time the SERVER spent frozen is not charged to the worker', async () => {
  const svc = readyService(200);
  const entry = makeEntry(svc, 0, (msg, reply) => {
    if (msg.type !== 'synthesize') return;
    setTimeout(() => blockLoop(600), 1);
    setTimeout(() => reply({ id: msg.id, type: 'result', audio: new Uint8Array([1]), sampleRate: 24000, duration_ms: 5 }), 250);
  });
  svc._workers = [entry];
  svc._spawnWorker = idleReplacement(svc);

  const result = await svc.synthesize('hello');
  assert.equal(result.sampleRate, 24000);
  assert.equal(entry.wasKilled(), false);
});

test('a retry after a watchdog kill waits for the REPLACEMENT worker and succeeds', async () => {
  const svc = readyService(80);
  const hung = makeEntry(svc, 0, () => { /* hung */ });
  svc._workers = [hung];

  const replacementLog = [];
  svc._spawnWorker = (i) => makeEntry(svc, i, (msg, reply) => {
    // A respawned worker loads its model before it can answer anything.
    if (msg.type === 'start') setTimeout(() => reply({ id: msg.id, type: 'started', voice: 'af_heart', voices: ['af_heart'] }), 30);
    if (msg.type === 'synthesizeStream') { reply(chunkFor(msg)); reply({ id: msg.id, type: 'streamEnd' }); }
  }, replacementLog, { started: false });

  await assert.rejects(drain(svc.synthesizeStream('first piece')), /unresponsive/);
  // The chat handler retries at once -- before the killed worker's exit event.
  const chunks = await drain(svc.synthesizeStream('first piece'));

  assert.equal(chunks.length, 1, 'the retry must be answered by the replacement');
  assert.deepEqual(hung.log, ['send:synthesizeStream'], 'nothing more may be sent to the worker being killed');
  assert.deepEqual(
    replacementLog,
    ['send:start', 'reply:started', 'send:synthesizeStream', 'reply:chunk', 'reply:streamEnd'],
    'the piece is sent only after the replacement has loaded, so its load time is not charged to the piece',
  );
});

test('a caller waiting on a replacement is rejected, not hung, when the pool is released', async () => {
  const svc = readyService(80);
  const hung = makeEntry(svc, 0, () => {});
  svc._workers = [hung];
  svc._spawnWorker = idleReplacement(svc);

  await assert.rejects(drain(svc.synthesizeStream('a')), /unresponsive/);
  const retry = drain(svc.synthesizeStream('a'));
  svc.release('test');
  await assert.rejects(retry, /TTS worker/);
});
