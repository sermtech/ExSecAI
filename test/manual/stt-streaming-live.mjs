/**
 * LIVE integration smoke: the REAL STTService streaming path through the REAL
 * transcribe.cpp worker subprocess (no stubs on either side). Proves the two
 * halves that the unit tests each faked actually work together end to end.
 *
 * Run: node --import tsx/esm test/manual/stt-streaming-live.mjs
 */
import fs from 'fs';
import { STTService } from '../../scripts/dashboard/server/lib/stt-service.js';

const WAV = 'C:\\PROJECTS\\handy-ref\\transcribe.cpp\\samples\\jfk.wav';

function loadPcm(path) {
  const buf = fs.readFileSync(path);
  // 16kHz mono 16-bit WAV: skip the 44-byte header, return raw PCM16.
  return buf.subarray(44);
}

const svc = new STTService();
console.log('starting worker with parakeet-unified-en-0.6b (streaming)...');
await svc.start('parakeet-unified-en-0.6b');
console.log('ready. streaming =', svc._streaming, '| device =', svc._device);

const events = [];
const session = svc.createStreamingSession('live-1', { onResult: (r) => events.push(r) });

const pcm = loadPcm(WAV);
const CHUNK = 4000 * 2; // 0.25s of PCM16
for (let i = 0; i < pcm.length; i += CHUNK) {
  session.feedAudio(pcm.subarray(i, i + CHUNK));
  await new Promise((r) => setTimeout(r, 32)); // realtime-ish pacing
}
await session.flush();

const partials = events.filter((e) => e.type === 'stt_partial');
const final = events.find((e) => e.type === 'stt_final');
console.log('partials:', partials.length, '| last:', JSON.stringify(partials.at(-1)?.text));
console.log('final:', JSON.stringify(final?.text));

svc.removeStreamingSession('live-1', session);
svc.shutdown();

const ok = svc._streaming && partials.length >= 3 && final && /country/i.test(final.text);
console.log('RESULT:', ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
