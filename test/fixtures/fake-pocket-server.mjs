// A fake `pocket-tts.exe serve`: the same HTTP surface the real binary showed in
// phase 0 (spikes/pocket-tts/phase0.py) -- GET / answers, POST /tts (multipart
// text + voice_url) streams a 16-bit PCM mono WAV with unknown sizes, requests are
// served ONE AT A TIME (F2), and a dropped connection stops generation (F1).
// Each chunk is 480 samples (20 ms); `edgeChunks` silent ones open and close each
// response, like real pieces (real: ~200 ms lead, ~350 ms tail).
//
// In-process:   const s = await startFakePocketServer(); ... await s.close();
// As a process: node test/fixtures/fake-pocket-server.mjs --port=N
import http from 'node:http';

const VOICES = new Set(['alba', 'george', 'rafael']);

function header(sampleRate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(0xffffffff, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(0xffffffff, 40);
  return h;
}

function chunk(loud) {
  const s = new Int16Array(480);
  for (let i = 0; i < s.length; i++) s[i] = loud ? (i % 2 ? 8000 : -8000) : 0;
  return Buffer.from(s.buffer);
}

export async function startFakePocketServer({ port = 0, chunks = 8, gapMs = 15, sampleRate = 24000, edgeChunks = 1 } = {}) {
  const state = { requests: [], stopped: 0, completed: 0, hangNext: false, inFlight: 0, maxInFlight: 0 };
  let queue = Promise.resolve();
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') { res.end('<html>pocket</html>'); return; }
    if (req.method !== 'POST' || req.url !== '/tts') { res.statusCode = 404; res.end(); return; }
    let body = '';
    req.setEncoding('latin1');
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const field = (name) => (body.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`)) || [])[1];
      const text = field('text');
      const voice = field('voice_url');
      state.requests.push({ text, voice });
      if (voice !== undefined && !VOICES.has(voice)) { res.statusCode = 400; res.end('Bad Request'); return; }
      const hang = state.hangNext;
      state.hangNext = false;
      queue = queue.then(() => new Promise((done) => {
        state.inFlight++;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
        let closed = false;
        res.on('close', () => { closed = true; });
        const finish = () => { state.inFlight--; done(); };
        if (hang) { res.on('close', finish); return; } // holds the connection, generates nothing
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        res.write(header(sampleRate));
        let i = 0;
        const step = () => {
          if (closed) { state.stopped++; finish(); return; }
          if (i === chunks) { state.completed++; res.end(); finish(); return; }
          res.write(chunk(i >= edgeChunks && i < chunks - edgeChunks));
          i++;
          setTimeout(step, gapMs);
        };
        step();
      }));
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    state,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const port = Number((process.argv.find((a) => a.startsWith('--port=')) || '').split('=')[1]);
  if (!Number.isInteger(port) || port <= 0) throw new Error('usage: fake-pocket-server.mjs --port=N');
  await startFakePocketServer({ port });
}
