// GET /api/tts/engines: everything the client knows about speech engines
// (docs/plans/2026-10-29-pocket-tts-rust-engine.md, client seams). The settings
// panel draws the engine choice, voice list and speed control from this, so a
// new engine needs no client change. It must never load a model.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import ttsRouter from '../scripts/dashboard/server/routes/realtime/tts.js';

const ENGINES = [
  { id: 'kokoro', label: 'Kokoro', capabilities: { speed: true }, voices: [{ id: 'af_heart', group: 'American English (Female)' }], active: false },
  { id: 'pocket', label: 'Pocket TTS', capabilities: { speed: false }, voices: [{ id: 'alba', group: 'Pocket TTS voices' }], active: true },
];
let starts = 0;
const app = express();
app.use('/api/tts', ttsRouter({
  isReady: false,
  listVoices: () => [],
  async start() { starts++; },
  engines: () => ENGINES,
}));
const server = app.listen(0, '127.0.0.1');
after(() => server.close());

test('lists every engine with its label, capabilities, voices and which one is active', async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/tts/engines`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), ENGINES);
  assert.equal(starts, 0, 'listing engines never loads a model');
});
