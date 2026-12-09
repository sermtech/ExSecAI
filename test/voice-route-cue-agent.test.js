/**
 * POST /api/voice/cues/agent -- render one agent's templated cue lines on demand.
 *
 * Why this route exists: rendering every `{agent}` line for every roster row on
 * each save was 258 files per render on the live root (11 stages x 48 agents),
 * all queued on the kokoro worker that live replies share. Agent lines are now
 * rendered the first time the client needs one, and this is how it asks.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';
import { readVoiceConfig, writeVoiceConfig } from '../scripts/core/voice-config.js';
import { StreamHub } from '../scripts/dashboard/server/lib/stream-hub.js';
import { createCueRenderer } from '../scripts/dashboard/server/lib/voice-cue-render.js';

// Temp dirs only -- never the live DATA_ROOT.
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-cue-agent-'));
const cuesDir = path.join(configDir, 'voice-cues');

writeVoiceConfig(configDir, {
  output: { enabled: true, voice: 'af_heart', speed: 1.0 },
  routing: {
    mode: 'multi',
    agents: [{ phrase: 'agent work', workspaceId: 'fw-work' }],
    cues: { sent: ['Sent to {agent}.'], cancelled: ['Dropped.'] },
  },
});

const calls = [];
const ttsService = {
  async synthesize(text, opts) {
    calls.push({ text, opts });
    return { audio: Buffer.from(`wav:${text}`), sampleRate: 24000, duration_ms: 100 };
  },
};
const cueRenderer = createCueRenderer({ cuesDir, ttsService, readConfig: () => readVoiceConfig(configDir) });

const app = express();
app.use(express.json());
const hub = new StreamHub();
app.get('/api/stream', (req, res) => hub.handle(req, res));
app.use('/api/voice', voiceRouter(configDir, { cuesDir, cueRenderer, hub }));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

function post(body) {
  return fetch(`${base()}/api/voice/cues/agent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('an unknown phrase is a 400, and nothing is synthesized', async () => {
  const res = await post({ phrase: 'agent nobody' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /agent nobody/);
  assert.equal(calls.length, 0);
});

test('a missing phrase is a 400', async () => {
  const res = await post({});
  assert.equal(res.status, 400);
});

test('a roster phrase renders that agent and answers the manifest naming its files', async () => {
  const res = await post({ phrase: 'agent work' });
  assert.equal(res.status, 200);
  const { manifest } = await res.json();
  const files = manifest.stages.sent['agent work'];
  assert.equal(files.length, 1);
  // Only this agent's templated lines (the store merges the default templated
  // sentFallback lines in too), and never the agentless one.
  const spoken = calls.map((c) => c.text);
  assert.ok(spoken.includes('Sent to agent work.'));
  assert.ok(spoken.every((t) => t.includes('agent work')), spoken.join(' | '));
  assert.ok(calls.every((c) => c.opts.priority === 'background'));

  // ...and the file it names is servable by the existing GET.
  const wav = await fetch(`${base()}/api/voice/cues/${files[0]}`);
  assert.equal(wav.status, 200);
});

test('the voice-cues topic is registered and pushes the manifest after a render', async () => {
  assert.ok(hub.has('voice-cues'), 'an open page cannot learn its cue files were replaced without this');

  const controller = new AbortController();
  const res = await fetch(`${base()}/api/stream?topics=voice-cues`, { signal: controller.signal });
  const rd = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const readUntil = async (predicate, ms = 5000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (predicate(buf)) return buf;
      const { value, done } = await rd.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
    }
    if (!predicate(buf)) assert.fail(`timed out; buffer so far:
${buf}`);
    return buf;
  };

  try {
    // The snapshot on connect IS the current manifest (agent work already rendered above).
    await readUntil((b) => b.includes('event: voice-cues') && b.includes('"agent work"'));
    // A new render pushes the manifest naming the new agent's files.
    config2();
    await cueRenderer.reconcileNow(readVoiceConfig(configDir));
    await readUntil((b) => b.includes('"engineVersion"') && b.split('event: voice-cues').length >= 3);
  } finally {
    controller.abort();
  }
});

function config2() {
  // Change the speed so the reconcile re-renders and rewrites the manifest.
  writeVoiceConfig(configDir, { output: { speed: 1.2 } });
}
