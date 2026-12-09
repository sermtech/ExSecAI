// A fake kokoro worker speaking tts-worker.js's IPC protocol, installed by
// stubbing TTSService._spawnWorker (the seam test/tts-gate-idle.test.js uses).
// Serial and FIFO like the real worker; honours `abort` between chunks like
// tts-sentence-stream.js does. `log` records what the worker saw.
import { EventEmitter } from 'node:events';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wav(pcmBytes) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcmBytes, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcmBytes, 40);
  return Buffer.concat([h, Buffer.alloc(pcmBytes)]);
}

/**
 * @param {import('../../scripts/dashboard/server/lib/tts-service.js').TTSService} svc
 * @param {{ chunks?: number, gapMs?: number }} [opts]
 */
export function installFakeKokoro(svc, { chunks = 8, gapMs = 15 } = {}) {
  const state = { log: [], hangNext: false, aborted: new Set(), spawned: 0 };
  svc._spawnWorker = (index) => {
    state.spawned++;
    const em = new EventEmitter();
    const backlog = [];
    let busy = false, killed = false;
    const reply = (m) => { if (!killed) em.emit('message', m); };
    const pump = async () => {
      if (busy) return;
      busy = true;
      while (backlog.length && !killed) await backlog.shift()();
      busy = false;
    };
    const worker = Object.assign(em, {
      pid: 4242 + state.spawned,
      send(msg) {
        state.log.push(`${msg.type}${msg.text ? ':' + msg.text : ''}`);
        if (msg.type === 'abort') { state.aborted.add(msg.id); return; }
        if (msg.type === 'start') {
          setTimeout(() => reply({ id: msg.id, type: 'started', voice: msg.voice || 'af_heart', voices: ['af_heart', 'bm_george'] }), 5);
          return;
        }
        const hang = state.hangNext;
        state.hangNext = false;
        backlog.push(async () => {
          if (hang) await new Promise(() => {});
          if (msg.type === 'synthesize') {
            await sleep(gapMs);
            const audio = wav(480);
            reply({ id: msg.id, type: 'result', audio, sampleRate: 24000, duration_ms: 10 });
          } else if (msg.type === 'synthesizeStream') {
            for (let i = 0; i < chunks; i++) {
              await sleep(gapMs);
              if (state.aborted.has(msg.id)) { state.log.push(`stopped:${msg.text}`); break; }
              reply({ id: msg.id, type: 'chunk', audio: new Uint8Array(480), sampleRate: 24000, sentenceIndex: i, text: msg.text, isFinal: i === chunks - 1 });
            }
            reply({ id: msg.id, type: 'streamEnd' });
          }
        });
        pump();
      },
      kill() { killed = true; setImmediate(() => em.emit('exit', null, 'SIGKILL')); },
      removeAllListeners: em.removeAllListeners.bind(em),
    });
    const entry = { worker, pending: new Map(), pendingCount: 0, started: false };
    worker.on('message', (m) => svc._handleWorkerMessage(entry, m));
    worker.on('exit', (code, signal) => svc._handleWorkerExit(entry, index, code, signal));
    return entry;
  };
  svc._applyQos = async () => true;
  return state;
}
