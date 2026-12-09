import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';
import { resolveSttModel } from '../scripts/core/voice-config.js';
import { StreamHub } from '../scripts/dashboard/server/lib/stream-hub.js';

// Temp config dir; the router writes voice.json there.
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-route-'));

const app = express();
app.use(express.json());
// The SAME hub the dashboard mounts, so the propagation tests below exercise the
// multiplexed connection the browser really uses rather than a second transport.
const hub = new StreamHub();
app.get('/api/stream', (req, res) => hub.handle(req, res));
app.use('/api/voice', voiceRouter(configDir, { hub }));

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

function req(method, urlPath, body) {
  return fetch(`${base()}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('GET returns the default language + derived English model', async () => {
  const res = await req('GET', '/api/voice');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.language, 'en-US');
  assert.equal(body.model, 'parakeet-unified-en-0.6b');
});

test('PUT valid language persists and returns the derived model', async () => {
  const res = await req('PUT', '/api/voice', { language: 'es-ES' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.language, 'es-ES');
  assert.equal(body.model, 'nemotron-3.5-asr-streaming-0.6b');

  // persisted: a fresh GET reflects the new language + derived model
  const after = await (await req('GET', '/api/voice')).json();
  assert.equal(after.language, 'es-ES');
  assert.equal(after.model, 'nemotron-3.5-asr-streaming-0.6b');

  // and it is on disk
  const raw = JSON.parse(fs.readFileSync(path.join(configDir, 'voice.json'), 'utf8'));
  assert.equal(raw.language, 'es-ES');
});

test('PUT invalid language returns 400 and does not persist', async () => {
  await req('PUT', '/api/voice', { language: 'en-US' }); // known-good baseline
  const res = await req('PUT', '/api/voice', { language: '' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /non-empty string/i);

  // unchanged from the baseline
  const after = await (await req('GET', '/api/voice')).json();
  assert.equal(after.language, 'en-US');
});

// CONTRACT CHANGE (Phase 2): PUT merges, so an empty body is a valid no-op --
// a settings UI saves one field and must not resend everything. Invalid VALUES
// are still rejected (see the 400 test below), which is the guard that matters.
test('PUT with an empty body is a no-op that returns the current config', async () => {
  const res = await req('PUT', '/api/voice', {});
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(typeof body.language, 'string');
  assert.ok(body.output && body.input, 'the full config comes back');
});

// --- Phase 2: every voice section travels over this route ---------------------

test('GET returns the full config plus the derived model', async () => {
  const body = await (await req('GET', '/api/voice')).json();
  assert.ok(body.input && body.wake && body.endpoint && body.output, 'all sections present');
  assert.equal(body.input.defaultMode, 'dictation');
  assert.equal(body.output.backend, 'pocket', 'the pocket server engine is the default backend');
  assert.equal(body.model, resolveSttModel(body.language), 'model stays derived from language');
});

test('PUT merges one section without disturbing the others', async () => {
  await req('PUT', '/api/voice', { language: 'es-ES' });
  const res = await req('PUT', '/api/voice', { endpoint: { mode: 'smartturn' } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.endpoint.mode, 'smartturn', 'the new value applied');
  assert.equal(body.language, 'es-ES', 'the unrelated earlier setting survived');
  assert.equal(body.model, 'nemotron-3.5-asr-streaming-0.6b', 're-derived from the kept language');
});

test('PUT rejects an invalid value with 400 and does not persist it', async () => {
  const before = await (await req('GET', '/api/voice')).json();
  const res = await req('PUT', '/api/voice', { output: { backend: 'telepathy' } });
  assert.equal(res.status, 400);
  const after = await (await req('GET', '/api/voice')).json();
  assert.equal(after.output.backend, before.output.backend, 'the bad value was not stored');
});

test('PUT rejects a non-object section', async () => {
  const res = await req('PUT', '/api/voice', { output: 'loud' });
  assert.equal(res.status, 400);
});

// --- The wake lease, and how the OTHER devices find out ----------------------
// Naming a listener only helps if the device that just lost the lease learns it
// promptly. It rides the ONE multiplexed SSE connection the whole origin already
// shares (a browser allows six per origin), never a new EventSource and never a
// poll.

test('PUT stores the listening device, and GET reports it', async () => {
  const res = await req('PUT', '/api/voice', { wake: { listener: 'dev-phone' } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).wake.listener, 'dev-phone');

  const after = await (await req('GET', '/api/voice')).json();
  assert.equal(after.wake.listener, 'dev-phone');
});

test('PUT rejects a listener that is not a device id or null', async () => {
  await req('PUT', '/api/voice', { wake: { listener: 'dev-phone' } });
  const res = await req('PUT', '/api/voice', { wake: { listener: true } });
  assert.equal(res.status, 400);
  const after = await (await req('GET', '/api/voice')).json();
  assert.equal(after.wake.listener, 'dev-phone', 'the bad value was not stored');
});

test('the voice topic is registered on the hub', () => {
  assert.ok(hub.has('voice'), 'a device cannot learn it lost the lease without this');
});

test('a listener change reaches an already-open subscriber', async () => {
  await req('PUT', '/api/voice', { wake: { listener: 'dev-desktop' } });

  const controller = new AbortController();
  const res = await fetch(`${base()}/api/stream?topics=voice`, { signal: controller.signal });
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
    if (!predicate(buf)) assert.fail(`timed out; buffer so far:\n${buf}`);
    return buf;
  };

  try {
    // The snapshot on connect names who holds it now.
    await readUntil((b) => b.includes('event: voice') && b.includes('dev-desktop'));

    // The phone claims it. The desktop's OPEN connection must see that.
    await req('PUT', '/api/voice', { wake: { listener: 'dev-phone' } });
    await readUntil((b) => b.includes('dev-phone'));
  } finally {
    controller.abort();
  }
});
