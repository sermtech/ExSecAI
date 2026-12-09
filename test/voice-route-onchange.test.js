import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';

// Two temp config dirs, never the live DATA_ROOT: the hooked router and the
// bare one must not be able to disturb each other's stored config.
const hookedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-onchange-'));
const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-nohook-'));

// Every call the route made, in order. The ASSERTED thing is the argument: the
// server-side listener (releasing the kokoro worker pool when output.enabled
// goes false) has to receive the same presented config the browser got, or the
// two would decide from different data.
const calls = [];

const app = express();
app.use(express.json());
app.use('/api/voice', voiceRouter(hookedDir, { onChange: (cfg) => calls.push(cfg) }));
// No hub and no onChange: other callers and older tests build the router this
// way, so the parameter has to stay optional.
app.use('/api/voice-bare', voiceRouter(bareDir));
// A listener that blows up. The route must survive it: it is called after the
// response has been sent, so an escaping throw would reach withErrorHandler and
// answer 500 on an already-answered request (ERR_HTTP_HEADERS_SENT).
const throwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-throw-'));
app.use('/api/voice-throws', voiceRouter(throwDir, {
  onChange: () => { throw new Error('listener exploded'); },
}));

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

beforeEach(() => { calls.length = 0; });

function req(method, urlPath, body) {
  return fetch(`${base()}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('a successful PUT notifies onChange exactly once with the presented config', async () => {
  const res = await req('PUT', '/api/voice', { output: { enabled: false } });
  assert.equal(res.status, 200);

  assert.equal(calls.length, 1, 'one save, one notification');
  const cfg = calls[0];
  assert.equal(cfg.output.enabled, false, 'the listener sees the new value');
  // The derived field proves this is the PRESENTED config -- the same shape GET
  // returns -- and not the raw stored object.
  assert.equal(typeof cfg.model, 'string');
  assert.ok(cfg.model, 'the derived STT model travels with it');
  assert.deepEqual(cfg, await res.json(), 'the listener and the client get the same snapshot');
});

test('a rejected PUT notifies nobody', async () => {
  // 99 is outside output.speed's [0.5, 2.0] range, so the store throws and the
  // route answers 400.
  const res = await req('PUT', '/api/voice', { output: { speed: 99 } });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /speed/i);
  assert.equal(calls.length, 0, 'a patch that was never stored must fire nothing');
});

test('a listener that throws cannot corrupt the response or lose the save', async () => {
  const res = await req('PUT', '/api/voice-throws', { output: { enabled: false } });

  assert.equal(res.status, 200, 'the save succeeded, so the client must be told so');
  assert.equal((await res.json()).output.enabled, false);
  // And it really is on disk: a broken listener must not roll anything back.
  const after = await req('GET', '/api/voice-throws');
  assert.equal((await after.json()).output.enabled, false);
});

test('a router built without onChange still serves PUT', async () => {
  const res = await req('PUT', '/api/voice-bare', { output: { enabled: true } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).output.enabled, true);
});
