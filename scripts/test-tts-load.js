/**
 * One-shot TTS load test.
 *
 * Spawns N WebSocket clients against /ws/chat, each triggering tts_speak on a
 * long fixture repeatedly. Records TTFA (time-to-first-audio), total synthesis
 * wall time, and failures. This is NOT a unit test -- it is a manual,
 * reproducible pressure script to compare event-loop lag and throughput
 * before/after the worker-pool refactor.
 *
 * Usage:
 *   node scripts/test-tts-load.js [--clients=5] [--runs=10] [--host=127.0.0.1:3001] [--chars=3000]
 *
 * Requires the dashboard server to be running on the host/port. The TTS
 * service will lazy-load kokoro on first speak -- the very first run of the
 * very first client pays the model-load cost; subsequent runs measure pure
 * synth + wire throughput.
 */

import WebSocket from 'ws';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  })
);

const CLIENTS = parseInt(args.clients || '5', 10);
const RUNS = parseInt(args.runs || '10', 10);
const HOST = args.host || '127.0.0.1:3001';
const CHARS = parseInt(args.chars || '3000', 10);

function buildFixture(chars) {
  const sentence = 'The quick brown fox jumps over the lazy dog near the riverbank at sunrise. ';
  let out = '';
  while (out.length < chars) out += sentence;
  return out.slice(0, chars);
}

const FIXTURE = buildFixture(CHARS);
console.log(`[load] clients=${CLIENTS} runs=${RUNS} host=${HOST} charsPerRun=${FIXTURE.length}`);

/**
 * Run a single client that executes `runs` speak requests serially.
 * Returns { ttfaMs[], totalMs[], failures }.
 */
function runClient(clientId) {
  return new Promise((resolveAll, rejectAll) => {
    const ws = new WebSocket(`ws://${HOST}/ws/chat`);
    ws.binaryType = 'arraybuffer';
    const ttfaMs = [];
    const totalMs = [];
    let failures = 0;
    let runIndex = 0;
    let runStart = 0;
    let firstAudioTime = 0;
    let ttsReady = false;
    let currentTtsSessionId = null;

    const nextRun = () => {
      if (runIndex >= RUNS) {
        try { ws.close(); } catch { /* ignore */ }
        resolveAll({ clientId, ttfaMs, totalMs, failures });
        return;
      }
      runIndex++;
      runStart = Date.now();
      firstAudioTime = 0;
      currentTtsSessionId = `load-${clientId}-${runIndex}-${Date.now()}`;
      ws.send(JSON.stringify({
        type: 'tts_speak',
        text: FIXTURE,
        messageId: `load-msg-${clientId}-${runIndex}`,
        ttsSessionId: currentTtsSessionId,
        autoPlay: false,
      }));
    };

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'tts_start', config: { voice: 'af_heart', speed: 1.0 } }));
    });

    ws.on('message', (raw, isBinary) => {
      if (isBinary) {
        // Binary audio frame. TTFA is measured at the first header, not here.
        return;
      }
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === 'tts_ready' && !ttsReady) {
        ttsReady = true;
        nextRun();
      } else if (msg.type === 'tts_audio_header') {
        if (firstAudioTime === 0) {
          firstAudioTime = Date.now();
          ttfaMs.push(firstAudioTime - runStart);
        }
      } else if (msg.type === 'tts_done') {
        totalMs.push(Date.now() - runStart);
        nextRun();
      } else if (msg.type === 'tts_error') {
        failures++;
        console.error(`[load] client=${clientId} run=${runIndex} error: ${msg.message}`);
        nextRun();
      }
    });

    ws.on('error', (err) => {
      rejectAll(new Error(`Client ${clientId} socket error: ${err.message}`));
    });
  });
}

function summarize(label, values) {
  if (values.length === 0) return `${label}: (no samples)`;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const avg = sum / sorted.length;
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const max = sorted[sorted.length - 1];
  return `${label}: n=${sorted.length} avg=${avg.toFixed(0)}ms p50=${p50}ms p95=${p95}ms max=${max}ms`;
}

(async () => {
  const start = Date.now();
  const clients = Array.from({ length: CLIENTS }, (_, i) => runClient(i + 1));
  const results = await Promise.allSettled(clients);
  const wallMs = Date.now() - start;

  const allTtfa = [];
  const allTotal = [];
  let totalFailures = 0;
  let aborted = 0;
  for (const r of results) {
    if (r.status === 'fulfilled') {
      allTtfa.push(...r.value.ttfaMs);
      allTotal.push(...r.value.totalMs);
      totalFailures += r.value.failures;
    } else {
      aborted++;
      console.error(`[load] client aborted: ${r.reason && r.reason.message}`);
    }
  }

  console.log('');
  console.log('[load] wall time:', wallMs + 'ms');
  console.log('[load] ' + summarize('TTFA  ', allTtfa));
  console.log('[load] ' + summarize('Total ', allTotal));
  console.log(`[load] failures=${totalFailures} abortedClients=${aborted}`);
})();
