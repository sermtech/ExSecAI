/**
 * Realtime-paced streaming latency probe: feeds a WAV at 1x (like a real mic),
 * then measures how long AFTER stt_stop the stt_final arrives. If the worker
 * keeps up, the final is prompt; if it backs up, the final is late.
 * Run from scripts/dashboard: node ../../test/manual/stt-ws-realtime.mjs [port]
 */
import fs from 'fs';
import WebSocket from 'ws';

const PORT = process.argv[2] || '3998';
const WAV = process.env.STT_WAV || 'E:\\PROJECTS\\handy-ref\\transcribe.cpp\\samples\\jfk.wav';
const pcm = fs.readFileSync(WAV).subarray(44); // ~11s of PCM16 16k mono

const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
let partials = 0, firstPartialAt = null, stopAt = null, t0 = null;

ws.on('open', () => ws.send(JSON.stringify({ type: 'stt_start', config: { model: 'parakeet-unified-en-0.6b', vadMode: 'auto', language: 'en-US' } })));
ws.on('message', (data, isBinary) => {
  if (isBinary) return;
  const m = JSON.parse(data.toString());
  if (m.type === 'stt_ready') feed();
  // PRINT stt_error. This harness used to drop every frame it did not recognise,
  // which is how the 2026-08-18 worker wedge stayed invisible: the worker sent one
  // `stream_feed failed: ...` naming the fault, and this file threw it away. An
  // instrument that hides the error frame is worse than no instrument.
  else if (m.type === 'stt_error') console.log(`STT_ERROR: ${m.message}`);
  else if (m.type === 'stt_partial') { partials++; if (!firstPartialAt) firstPartialAt = Date.now(); }
  else if (m.type === 'stt_final') {
    const now = Date.now();
    console.log(`partials: ${partials}`);
    console.log(`first partial after speech start: ${firstPartialAt ? firstPartialAt - t0 : '?'} ms`);
    console.log(`FINAL after stt_stop: ${now - stopAt} ms   <-- the lag you feel`);
    console.log(`final text: ${JSON.stringify(m.text).slice(0, 90)}`);
    // A DISCARDED turn, not a quiet one. Empty + reason means the worker threw the
    // transcript away (no live stream, or this session was preempted).
    if (m.reason) console.log(`final REASON: ${m.reason}  <-- the turn was discarded, not silent`);
    console.log('VERDICT:', (now - stopAt) < 3000 ? 'GOOD (keeps up, prompt final)' : 'LAGGY (worker backed up)');
    ws.close(); process.exit(0);
  }
});

async function feed() {
  const CHUNK = 4000 * 2; // 0.25s of PCM16
  t0 = Date.now();
  for (let i = 0; i < pcm.length; i += CHUNK) {
    ws.send(pcm.subarray(i, i + CHUNK));
    await new Promise((r) => setTimeout(r, 250)); // REALTIME pace (0.25s audio / 0.25s wall)
  }
  stopAt = Date.now();
  ws.send(JSON.stringify({ type: 'stt_stop' }));
}
setTimeout(() => { console.log('TIMEOUT: no final in 60s'); process.exit(1); }, 60000);
