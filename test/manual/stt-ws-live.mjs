/**
 * Drives the RUNNING dashboard's /ws/chat exactly like the browser would, but
 * with a WAV instead of a mic: stt_start(parakeet-unified) -> PCM16 frames ->
 * stt_stop, and reports stt_partial / stt_final. Proves whether Phase 2
 * streaming works on the live server (isolates server from the client bundle).
 *
 * Run from scripts/dashboard so 'ws' resolves:
 *   cd scripts/dashboard && node ../../test/manual/stt-ws-live.mjs [port]
 */
import fs from 'fs';
import WebSocket from 'ws';

const PORT = process.argv[2] || '3001';
const WAV = 'C:\\PROJECTS\\handy-ref\\transcribe.cpp\\samples\\jfk.wav';
const pcm = fs.readFileSync(WAV).subarray(44); // strip WAV header -> PCM16 16k mono

const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
const partials = [];
let final = null;
let ready = false;
let errored = null;

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'stt_start', config: { model: 'parakeet-unified-en-0.6b', vadMode: 'auto', language: 'en-US' } }));
});

ws.on('message', (data, isBinary) => {
  if (isBinary) return;
  let m; try { m = JSON.parse(data.toString()); } catch { return; }
  if (m.type === 'stt_ready') { ready = true; feed(); }
  else if (m.type === 'stt_partial') partials.push(m.text);
  else if (m.type === 'stt_final') { final = m.text; finish(); }
  else if (m.type === 'stt_error') { errored = m.message; finish(); }
});

ws.on('error', (e) => { errored = e.message; finish(); });

async function feed() {
  const CHUNK = 4000 * 2; // 0.25s
  for (let i = 0; i < pcm.length; i += CHUNK) {
    ws.send(pcm.subarray(i, i + CHUNK));
    await new Promise((r) => setTimeout(r, 32));
  }
  ws.send(JSON.stringify({ type: 'stt_stop' }));
  setTimeout(finish, 40000); // safety
}

let done = false;
function finish() {
  if (done) return; done = true;
  console.log('ready:', ready);
  console.log('stt_partial count:', partials.length, '| last:', JSON.stringify(partials.at(-1) || null));
  console.log('stt_final:', JSON.stringify(final));
  if (errored) console.log('stt_error:', errored);
  const ok = ready && partials.length >= 3 && final && /country/i.test(final);
  console.log('RESULT:', ok ? 'PASS (server streams partials)' : (partials.length === 0 && final ? 'BATCH (final only, no partials -> old server or non-streaming model)' : 'FAIL'));
  try { ws.close(); } catch {}
  process.exit(ok ? 0 : 1);
}

setTimeout(() => { errored = errored || 'timeout'; finish(); }, 60000);
