/**
 * GET /api/tts/voices must not LOAD kokoro just to fill a dropdown.
 *
 * Both chat sockets prefetch this route in a mount effect with no dependency on
 * the voice settings (`useChatSocket.ts`, `useWorkspaceAgentSocket.ts`), so an
 * unconditional warm forked a ~723MB worker on every page load -- including on
 * the DEFAULT `browser` backend, where the device speaks and kokoro is never
 * used at all. It got worse once an idle pool is released, because the next tab
 * open pays the cold ONNX load again.
 *
 * The route therefore asks `shouldWarm()` first ("would a browser actually speak
 * through kokoro right now"), and otherwise answers with the catalogue it
 * already holds -- which survives release() and is empty before any session, the
 * "not loaded" state the Voice panel already renders.
 *
 * Honest limitation: a fake service, so this pins the route's decision only, not
 * that a real kokoro load is avoided.
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import ttsRouter from '../scripts/dashboard/server/routes/realtime/tts.js';

/** A service that records whether anyone asked it to load the model. */
function makeService({ ready = false, voices = [] } = {}) {
  const svc = {
    isReady: ready,
    currentVoice: 'af_heart',
    starts: 0,
    listVoices: () => voices,
    voiceGroup: (id) => id,
    async start() {
      svc.starts += 1;
      svc.isReady = true;
    },
  };
  return svc;
}

let warm = true;
let service = makeService();

const app = express();
app.use(express.json());
app.use('/api/tts', ttsRouter(
  { get isReady() { return service.isReady; },
    get currentVoice() { return service.currentVoice; },
    listVoices: () => service.listVoices(),
    voiceGroup: (id) => id,
    start: (...args) => service.start(...args) },
  { shouldWarm: () => warm },
));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

beforeEach(() => { warm = true; service = makeService(); });

test('a cold pool is NOT started when no browser would hear it', async () => {
  warm = false;
  service = makeService({ ready: false, voices: [] });

  const res = await fetch(`${base()}/api/tts/voices`);

  assert.equal(res.status, 200, 'the prefetch must still get an answer');
  assert.deepEqual(await res.json(), [], 'and it is the empty catalogue, not an error');
  assert.equal(service.starts, 0, 'nothing may load the model to fill a dropdown');
});

test('a cold pool IS started when kokoro is the backend and speech is on', async () => {
  warm = true;
  service = makeService({ ready: false, voices: ['af_heart'] });

  const res = await fetch(`${base()}/api/tts/voices`);

  assert.equal(res.status, 200);
  assert.equal(service.starts, 1, 'the one case that justifies a cold load');
  assert.deepEqual((await res.json()).map((v) => v.id), ['af_heart']);
});

test('an already-warm pool answers from its catalogue without restarting', async () => {
  warm = false;
  service = makeService({ ready: true, voices: ['af_heart', 'am_adam'] });

  const res = await fetch(`${base()}/api/tts/voices`);

  assert.equal(service.starts, 0);
  assert.deepEqual((await res.json()).map((v) => v.id), ['af_heart', 'am_adam'],
    'a released pool keeps its voice list, so the dropdown survives an unload');
});

test('a router built without shouldWarm still warms (back-compat)', async () => {
  const bare = makeService({ ready: false, voices: ['af_heart'] });
  const bareApp = express();
  bareApp.use('/api/tts', ttsRouter(bare));
  const bareServer = bareApp.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${bareServer.address().port}/api/tts/voices`);
    assert.equal(res.status, 200);
    assert.equal(bare.starts, 1, 'an absent predicate must mean "warm", as before');
  } finally {
    bareServer.close();
  }
});
