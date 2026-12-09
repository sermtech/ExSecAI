/**
 * RED phase: the Captures REST surface.
 *
 * The route layer is thin -- validation and the refusal codes come from
 * capture-store -- so what is pinned here is the HTTP contract the client
 * branches on: which status, which `code`, and that a binary chunk upload
 * behaves like the store's seq rule end to end.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import capturesRouter from '../scripts/dashboard/server/routes/content/captures.js';
import { readCapture, updateTrack } from '../scripts/dashboard/server/lib/capture-store.js';

/**
 * A FRESH server, capturesDir and configDir per test.
 *
 * The first version shared one directory across the file, and most tests leave
 * their capture RECORDING -- so the lane cap was reached partway down and every
 * later create was refused with a 409 that none of those tests mentioned. They
 * failed on `body.tracks[0]` being undefined, which names nothing. Isolation is
 * cheaper than raising a number that only postpones the same collision, and the
 * cap gets tested deliberately below instead of firing as a side effect.
 */
const servers = [];
after(() => { for (const s of servers) s.close(); });

// The organizer agent is required at construction (fail fast); nothing in this
// file organizes, so a stub that would be noticed if it ever ran is enough.
// The organize/digest routes have their own file: test/capture-page-routes.
const organizerAgent = { run: async () => { throw new Error('not expected here'); } };

function harness(captureSettings = {}, extraDeps = {}) {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-routes-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-routes-cfg-'));
  if (Object.keys(captureSettings).length) {
    fs.writeFileSync(path.join(configDir, 'voice.json'),
      JSON.stringify({ capture: captureSettings }));
  }

  const app = express();
  app.use(express.json());
  app.use('/api/captures', capturesRouter({ capturesDir, configDir, organizerAgent, ...extraDeps }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;

  const req = (method, urlPath, body) => fetch(`${base}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  /** A raw binary chunk, as the browser's MediaRecorder blob arrives.
   *  `late` is the drain: audio held through an outage the server gave up on. */
  const putChunk = (id, trackId, segId, seq, bytes, opts = {}) => fetch(
    `${base}/api/captures/${id}/tracks/${trackId}/segments/${segId}/chunks/${seq}`
    + (opts.late ? '?late=1' : ''),
    { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });

  const newCapture = async (over = {}) => {
    const res = await req('POST', '/api/captures', {
      deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic', ...over,
    });
    return { res, body: await res.json() };
  };

  return { capturesDir, configDir, req, putChunk, newCapture, base };
}

// --- devices ---------------------------------------------------------------

test('POST /devices registers by name and is idempotent on the name', async () => {
  const { req } = harness();
  const a = await (await req('POST', '/api/captures/devices', { name: 'Desk PC' })).json();
  assert.ok(a.deviceId);
  const b = await (await req('POST', '/api/captures/devices', { name: 'Desk PC' })).json();
  assert.equal(b.deviceId, a.deviceId, 'a second origin declaring the same name converges');

  const list = await (await req('GET', '/api/captures/devices')).json();
  assert.equal(list.length, 1);
});

test('POST /devices with no name is 400', async () => {
  const { req } = harness();
  const res = await req('POST', '/api/captures/devices', { name: '  ' });
  assert.equal(res.status, 400);
});

// --- lifecycle -------------------------------------------------------------

test('POST / creates a capture and GET / lists it', async () => {
  const { req, newCapture } = harness();
  const { res, body } = await newCapture({ deviceId: 'dev-list', deviceName: 'Laptop' });
  assert.equal(res.status, 201);
  assert.equal(body.status, 'recording');
  assert.equal(body.tracks.length, 1);

  const list = await (await req('GET', '/api/captures')).json();
  assert.ok(list.some(c => c.id === body.id));
});

test('GET /:id returns the capture, and 404 for one that does not exist', async () => {
  const { req, newCapture } = harness();
  const { body } = await newCapture({ deviceId: 'dev-get' });
  const got = await (await req('GET', `/api/captures/${body.id}`)).json();
  assert.equal(got.id, body.id);

  const missing = await req('GET', '/api/captures/capture-2026-01-01_00-00-00-zzzzzz');
  assert.equal(missing.status, 404);
});

test('a second capture on the same device is 409 device_busy', async () => {
  const { newCapture } = harness();
  await newCapture({ deviceId: 'dev-busy' });
  const { res, body } = await newCapture({ deviceId: 'dev-busy' });
  assert.equal(res.status, 409);
  assert.equal(body.code, 'device_busy', 'the client branches on the CODE, not the prose');
});

test('POST /:id/stop ends it with endReason user', async () => {
  const { req, newCapture } = harness();
  const { body } = await newCapture({ deviceId: 'dev-stop' });
  const stopped = await (await req('POST', `/api/captures/${body.id}/stop`)).json();
  assert.equal(stopped.status, 'ended');
  assert.equal(stopped.endReason, 'user');
});

test('PATCH /:id sets keep and title, and refuses an unknown field', async () => {
  const { req, newCapture } = harness();
  const { body } = await newCapture({ deviceId: 'dev-patch' });
  const patched = await (await req('PATCH', `/api/captures/${body.id}`,
    { keep: true, title: 'Zoom review' })).json();
  assert.equal(patched.keep, true);
  assert.equal(patched.title, 'Zoom review');

  // A patch is not a back door into the state machine.
  const bad = await req('PATCH', `/api/captures/${body.id}`, { status: 'ended' });
  assert.equal(bad.status, 400);
});

test('DELETE /:id removes the capture and its files', async () => {
  const { req, newCapture, capturesDir } = harness();
  const { body } = await newCapture({ deviceId: 'dev-del' });
  assert.equal((await req('DELETE', `/api/captures/${body.id}`)).status, 200);
  assert.equal(fs.existsSync(path.join(capturesDir, body.id)), false);
  assert.equal((await req('GET', `/api/captures/${body.id}`)).status, 404);
});

test('DELETE /:id is refused while a transcription or organize pass holds the capture', async () => {
  // Both passes hold the capture across minutes of awaits and WRITE when they
  // land: the transcriber's appendRows mkdirs and appends transcript/<track>
  // .jsonl, and the organizer appends notes.md, into a directory this handler
  // just removed -- a ghost capture with no capture.json, invisible to the page
  // and to every sweep, holding files forever. The shared locks already say a
  // pass is in flight; the delete must respect them and the second click
  // succeeds once the pass ends.
  const { createCaptureLock } = await import('../scripts/dashboard/server/lib/capture-lock.js');
  const transcribeLock = createCaptureLock();
  const organizeLock = createCaptureLock();
  const { req, newCapture, capturesDir } = harness({}, { transcribeLock, organizeLock });
  const { body } = await newCapture({ deviceId: 'dev-busy-del' });

  let releaseT;
  const heldT = transcribeLock.run(body.id, () => new Promise((r) => { releaseT = r; }));
  const resT = await req('DELETE', `/api/captures/${body.id}`);
  assert.equal(resT.status, 409);
  assert.equal((await resT.json()).code, 'transcribe_running');
  assert.ok(fs.existsSync(path.join(capturesDir, body.id)), 'nothing was deleted');
  releaseT();
  await heldT;

  let releaseO;
  const heldO = organizeLock.run(body.id, () => new Promise((r) => { releaseO = r; }));
  const resO = await req('DELETE', `/api/captures/${body.id}`);
  assert.equal(resO.status, 409);
  assert.equal((await resO.json()).code, 'organize_running');
  releaseO();
  await heldO;

  assert.equal((await req('DELETE', `/api/captures/${body.id}`)).status, 200,
    'and once the pass is over, the same click works');
});

// --- audio upload ----------------------------------------------------------

test('a segment is rolled, then chunks append in order', async () => {
  const { req, putChunk, newCapture, capturesDir } = harness();
  const { body } = await newCapture({ deviceId: 'dev-audio' });
  const trackId = body.tracks[0].trackId;

  const seg = await (await req('POST', `/api/captures/${body.id}/tracks/${trackId}/segments`)).json();
  assert.match(seg.segId, /^seg-\d{4}$/);

  assert.equal((await putChunk(body.id, trackId, seg.segId, 0, Buffer.from('aaa'))).status, 200);
  assert.equal((await putChunk(body.id, trackId, seg.segId, 1, Buffer.from('bbb'))).status, 200);

  const file = path.join(capturesDir, body.id, 'audio', trackId, `${seg.segId}.webm`);
  assert.equal(fs.readFileSync(file, 'utf8'), 'aaabbb');
});

test('a sequence gap answers 409 roll-segment and writes NOTHING', async () => {
  const { req, putChunk, newCapture, capturesDir } = harness();
  const { body } = await newCapture({ deviceId: 'dev-gap' });
  const trackId = body.tracks[0].trackId;
  const seg = await (await req('POST', `/api/captures/${body.id}/tracks/${trackId}/segments`)).json();
  await putChunk(body.id, trackId, seg.segId, 0, Buffer.from('aaa'));

  const res = await putChunk(body.id, trackId, seg.segId, 2, Buffer.from('ccc'));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'roll-segment');

  const file = path.join(capturesDir, body.id, 'audio', trackId, `${seg.segId}.webm`);
  assert.equal(fs.readFileSync(file, 'utf8'), 'aaa', 'a suspect byte never reaches disk');
});

test('a replayed chunk is 200, not an error -- clients retry after a dropped response', async () => {
  const { req, putChunk, newCapture, capturesDir } = harness();
  const { body } = await newCapture({ deviceId: 'dev-replay' });
  const trackId = body.tracks[0].trackId;
  const seg = await (await req('POST', `/api/captures/${body.id}/tracks/${trackId}/segments`)).json();
  await putChunk(body.id, trackId, seg.segId, 0, Buffer.from('aaa'));
  assert.equal((await putChunk(body.id, trackId, seg.segId, 0, Buffer.from('aaa'))).status, 200);

  const file = path.join(capturesDir, body.id, 'audio', trackId, `${seg.segId}.webm`);
  assert.equal(fs.readFileSync(file, 'utf8'), 'aaa', 'the bytes did not double');
});

test('a chunk for an unknown capture is 404, not a 500', async () => {
  const { putChunk } = harness();
  const res = await putChunk('capture-2026-01-01_00-00-00-zzzzzz', 'mic-1', 'seg-0001', 0,
    Buffer.from('x'));
  assert.equal(res.status, 404);
});

// --- transcript ------------------------------------------------------------

test('GET /:id/transcript?merged=1 interleaves lanes by absolute time', async () => {
  const { req, newCapture, capturesDir } = harness();
  const { body } = await newCapture({ deviceId: 'dev-tx', sources: 'both' });
  const [mic, sys] = body.tracks;
  const dir = path.join(capturesDir, body.id, 'transcript');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${mic.trackId}.jsonl`),
    JSON.stringify({ t0: 0, t1: 1000, text: 'you first' }) + '\n' +
    JSON.stringify({ t0: 4000, t1: 5000, text: 'you again' }) + '\n');
  fs.writeFileSync(path.join(dir, `${sys.trackId}.jsonl`),
    JSON.stringify({ t0: 2000, t1: 3000, text: 'them in between' }) + '\n');

  const rows = await (await req('GET', `/api/captures/${body.id}/transcript?merged=1`)).json();
  assert.deepEqual(rows.map(r => r.text), ['you first', 'them in between', 'you again']);
  assert.deepEqual(rows.map(r => r.lane), ['mic', 'system', 'mic']);
});

// --- refusals vs faults ----------------------------------------------------

test('a genuine server fault is a 500, not a 400 blaming the client', async () => {
  const { req, putChunk, newCapture, capturesDir } = harness();
  const { body } = await newCapture({ deviceId: 'dev-fault' });
  const trackId = body.tracks[0].trackId;
  const seg = await (await req('POST',
    `/api/captures/${body.id}/tracks/${trackId}/segments`)).json();

  // Remove the audio directory under the store's feet: appendChunk's write now
  // raises ENOENT, which is not a CaptureError.
  fs.rmSync(path.join(capturesDir, body.id, 'audio'), { recursive: true, force: true });

  const res = await putChunk(body.id, trackId, seg.segId, 0, Buffer.from('aaa'));
  assert.equal(res.status, 500, 'the server failed; that is not the client being wrong');
  const text = await res.text();
  assert.doesNotMatch(text, /cap-routes-/,
    'and it does not echo an absolute filesystem path back over the wire');
});

test('a write to an ended capture is refused with its code', async () => {
  const { req, putChunk, newCapture } = harness();
  const { body } = await newCapture({ deviceId: 'dev-late' });
  const trackId = body.tracks[0].trackId;
  const seg = await (await req('POST',
    `/api/captures/${body.id}/tracks/${trackId}/segments`)).json();
  await req('POST', `/api/captures/${body.id}/stop`);

  const res = await putChunk(body.id, trackId, seg.segId, 0, Buffer.from('aaa'));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'capture_not_live');
});

test('POST /:id/tracks opens a replacement track for a recovered device', async () => {
  const { req, newCapture } = harness();
  const { body } = await newCapture({ deviceId: 'dev-recover' });
  const dead = body.tracks[0].trackId;

  const after = await (await req('POST', `/api/captures/${body.id}/tracks`,
    { lane: 'mic' })).json();
  assert.equal(after.tracks.length, 2);
  const fresh = after.tracks[1];
  assert.notEqual(fresh.trackId, dead);
  assert.equal(fresh.status, 'recording');

  const bad = await req('POST', `/api/captures/${body.id}/tracks`, { lane: 'nonsense' });
  assert.equal(bad.status, 400);
});

// --- the lane cap, on its own directory ------------------------------------

test('the lane cap refuses over HTTP with 409 lane_limit, naming the live captures', async () => {
  const { capturesDir } = harness();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-lane-'));
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-lane-cfg-'));
  fs.writeFileSync(path.join(cfg, 'voice.json'),
    JSON.stringify({ capture: { maxLiveLanes: 2 } }));

  const capped = express();
  capped.use(express.json());
  capped.use('/api/captures', capturesRouter({ capturesDir: dir, configDir: cfg, organizerAgent }));
  const s = capped.listen(0);
  const at = `http://127.0.0.1:${s.address().port}/api/captures`;
  const post = (b) => fetch(at, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b),
  });

  try {
    assert.equal((await post({ deviceId: 'a', deviceName: 'Desk PC', sources: 'both' })).status, 201);
    const res = await post({ deviceId: 'b', deviceName: 'Phone', sources: 'mic' });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.code, 'lane_limit');
    assert.match(body.error, /Desk PC/, 'names what is in the way, so the user can act');
  } finally {
    s.close();
  }
});

test('a device is tuned over HTTP, and reports what it will record with', async () => {
  // The panel needs BOTH: the raw override tells it which values are this
  // device's own, and the resolved block is what the recorder actually applies.
  // Sending only the override would make the client re-implement the resolution
  // rule, and a second copy of it is how a `false` starts reading as absent.
  const { req } = harness();
  const phone = await (await req('POST', '/api/captures/devices', { name: 'iPhone' })).json();
  const desk = await (await req('POST', '/api/captures/devices', { name: 'Desk PC' })).json();

  const before = await (await req('GET', '/api/captures/devices')).json();
  assert.equal(before[0].audioResolved.bitsPerSecond, 32000, 'the shared floor');
  assert.equal(before[0].audioResolved.echoCancellation, false);

  const res = await req('PATCH', `/api/captures/devices/${phone.deviceId}/settings`,
    { audio: { gain: 0.5, autoGainControl: false } });
  assert.equal(res.status, 200);
  const tuned = await res.json();
  assert.deepEqual(tuned.audio, { gain: 0.5, autoGainControl: false });
  assert.equal(tuned.audioResolved.gain, 0.5);
  assert.equal(tuned.audioResolved.autoGainControl, false, 'false is an override, not an absence');
  assert.equal(tuned.audioResolved.bitsPerSecond, 32000, 'and the rest still inherits');

  const after = Object.fromEntries(
    (await (await req('GET', '/api/captures/devices')).json()).map(d => [d.deviceId, d]));
  assert.equal(after[phone.deviceId].audioResolved.gain, 0.5);
  assert.equal(after[desk.deviceId].audioResolved.gain, 1, 'the other device is untouched');
});

test('the per-device WAKE pair travels over the same settings route', async () => {
  // bargeIn and quickRearm moved off localStorage onto this registry on
  // 2026-08-20: localStorage is per ORIGIN and this app answers on four of them,
  // so one laptop held four copies of one setting. They ride RAW, with no
  // resolved twin -- the shared half changes live on the voice SSE topic, so the
  // client resolves the pair itself in useWakeTuning.
  const { req } = harness();
  const phone = await (await req('POST', '/api/captures/devices', { name: 'iPhone' })).json();
  const desk = await (await req('POST', '/api/captures/devices', { name: 'Desk PC' })).json();

  const res = await req('PATCH', `/api/captures/devices/${phone.deviceId}/settings`,
    { wake: { quickRearm: false } });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).wake, { quickRearm: false },
    'false is stored as a value -- the shared default is true');

  const after = Object.fromEntries(
    (await (await req('GET', '/api/captures/devices')).json()).map(d => [d.deviceId, d]));
  assert.deepEqual(after[phone.deviceId].wake, { quickRearm: false });
  assert.equal(after[desk.deviceId].wake, undefined, 'the other device is untouched');

  const cleared = await req('PATCH', `/api/captures/devices/${phone.deviceId}/settings`,
    { wake: { quickRearm: null } });
  assert.deepEqual((await cleared.json()).wake, {}, 'null goes back to the shared default');

  const bad = await req('PATCH', `/api/captures/devices/${phone.deviceId}/settings`,
    { wake: { bargeIn: 'yes' } });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'bad_request');
});

test('a bad tuning value and an unknown device are refused with a code', async () => {
  const { req } = harness();
  const phone = await (await req('POST', '/api/captures/devices', { name: 'iPhone' })).json();

  const bad = await req('PATCH', `/api/captures/devices/${phone.deviceId}/settings`,
    { audio: { gain: 99 } });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'bad_request');

  const missing = await req('PATCH', '/api/captures/devices/dev-nope/settings',
    { audio: { gain: 1 } });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'not_found');
});

test('the late drain rides the SAME chunk route, gated by ?late=1', async () => {
  // One route, one seq contract, one place bytes reach a segment file. A
  // separate drain endpoint would be a second implementation of the rule that
  // decides whether a user keeps their recording.
  const { req, putChunk, newCapture } = harness();
  const { body: capture } = await newCapture();
  const trackId = capture.tracks[0].trackId;
  const { segId } = await (await req('POST',
    `/api/captures/${capture.id}/tracks/${trackId}/segments`)).json();
  assert.equal((await putChunk(capture.id, trackId, segId, 0, Buffer.alloc(64))).status, 200);

  // The device drops off the network long enough for the sweep to reap it, and
  // the user's stop finalizes the capture.
  await req('POST', `/api/captures/${capture.id}/stop`);

  const refused = await putChunk(capture.id, trackId, segId, 1, Buffer.alloc(64));
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).code, 'capture_not_live');

  const drained = await putChunk(capture.id, trackId, segId, 1, Buffer.alloc(64), { late: true });
  assert.equal(drained.status, 200);
  assert.deepEqual(await drained.json(), { seq: 1, bytes: 64, replayed: false });

  // And the refusal codes travel, because the client branches on them to decide
  // whether to keep draining or give the remainder up.
  const gap = await putChunk(capture.id, trackId, segId, 9, Buffer.alloc(64), { late: true });
  assert.equal(gap.status, 409);
  assert.equal((await gap.json()).code, 'roll-segment');

  const record = await (await req('GET', `/api/captures/${capture.id}`)).json();
  assert.equal(record.tracks[0].segments[0].lastSeq, 1);
  assert.equal(record.status, 'ended', 'the drain did not revive the capture');
  assert.equal(record.tracks[0].status, 'stopped', 'nor the track');
});

test('the settings are read PER REQUEST, so a cap change applies to the next press', async () => {
  const { capturesDir } = harness();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-live-'));
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-live-cfg-'));
  const cfgFile = path.join(cfg, 'voice.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ capture: { maxLiveLanes: 1 } }));

  const live = express();
  live.use(express.json());
  live.use('/api/captures', capturesRouter({ capturesDir: dir, configDir: cfg, organizerAgent }));
  const s = live.listen(0);
  const at = `http://127.0.0.1:${s.address().port}/api/captures`;
  const post = (b) => fetch(at, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b),
  });

  try {
    assert.equal((await post({ deviceId: 'a', deviceName: 'A', sources: 'mic' })).status, 201);
    assert.equal((await post({ deviceId: 'b', deviceName: 'B', sources: 'mic' })).status, 409);

    // Raise the cap with the server still running -- no restart, no rebuild.
    fs.writeFileSync(cfgFile, JSON.stringify({ capture: { maxLiveLanes: 4 } }));
    assert.equal((await post({ deviceId: 'b', deviceName: 'B', sources: 'mic' })).status, 201);
  } finally {
    s.close();
  }
});

// --- offline recording over HTTP (the contract, sections 3-4) ---------------

/** POST a segment roll with optional device-clock headers. */
function rollOver(base, id, trackId, { headers = {}, late = false } = {}) {
  return fetch(`${base}/api/captures/${id}/tracks/${trackId}/segments${late ? '?late=1' : ''}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } });
}

/** Device-clock headers for a first chunk that ended `agoMs` before it was sent. */
function clockHeaders(agoMs, skewMs = 3_000) {
  const sentAt = Date.now() - skewMs;
  return {
    'X-Capture-Sent-At': String(sentAt),
    'X-Capture-Recorded-At': String(sentAt - agoMs),
  };
}

test('a segment roll on a STALLED track requires the device clock and is device-placed', async () => {
  const { base, capturesDir, newCapture, putChunk } = harness();
  const { body: capture } = await newCapture();
  const trackId = capture.tracks[0].trackId;
  updateTrack(capturesDir, capture.id, trackId, { status: 'stalled' });

  const missing = await rollOver(base, capture.id, trackId);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).code, 'no_device_clock');

  for (const headers of [
    { 'X-Capture-Sent-At': '12.5', 'X-Capture-Recorded-At': '10' },
    { 'X-Capture-Sent-At': '0', 'X-Capture-Recorded-At': '0' },
    { 'X-Capture-Sent-At': 'abc', 'X-Capture-Recorded-At': '10' },
    { 'X-Capture-Sent-At': '1000', 'X-Capture-Recorded-At': '2000' },
    { 'X-Capture-Sent-At': String(Date.now()) },
  ]) {
    const bad = await rollOver(base, capture.id, trackId, { headers });
    assert.equal(bad.status, 400, JSON.stringify(headers));
    assert.equal((await bad.json()).code, 'no_device_clock');
  }

  const before = Date.now();
  const ok = await rollOver(base, capture.id, trackId, { headers: clockHeaders(600_000) });
  const after = Date.now();
  assert.equal(ok.status, 200);
  const { segId } = await ok.json();

  const seg = readCapture(capturesDir, capture.id).tracks[0].segments.find(s => s.segId === segId);
  assert.equal(seg.anchorSource, 'device');
  // deviceStartAtMs = recordedAt + (serverNow - sentAt) = serverNow - 600 s,
  // whatever the device's own skew.
  assert.ok(seg.deviceStartAtMs >= before - 600_000 && seg.deviceStartAtMs <= after - 600_000,
    `deviceStartAtMs ${seg.deviceStartAtMs} not within [${before - 600_000}, ${after - 600_000}]`);
  assert.equal(readCapture(capturesDir, capture.id).tracks[0].status, 'stalled');

  // The seq-0 PUT that follows revives the lane.
  assert.equal((await putChunk(capture.id, trackId, segId, 0, Buffer.alloc(32))).status, 200);
  assert.equal(readCapture(capturesDir, capture.id).tracks[0].status, 'recording');
});

test('an on-time roll on a RECORDING track ignores the headers (old bundles keep working)', async () => {
  const { base, capturesDir, newCapture } = harness();
  const { body: capture } = await newCapture();
  const trackId = capture.tracks[0].trackId;

  const none = await rollOver(base, capture.id, trackId);
  assert.equal(none.status, 200);
  const junk = await rollOver(base, capture.id, trackId,
    { headers: { 'X-Capture-Sent-At': 'junk', 'X-Capture-Recorded-At': '-1' } });
  assert.equal(junk.status, 200);
  for (const seg of readCapture(capturesDir, capture.id).tracks[0].segments) {
    assert.equal(seg.anchorSource, undefined);
  }
});

test('a continuous chunk on a stalled track is accepted and revives it', async () => {
  const { req, capturesDir, newCapture, putChunk } = harness();
  const { body: capture } = await newCapture();
  const trackId = capture.tracks[0].trackId;
  const { segId } = await (await req('POST',
    `/api/captures/${capture.id}/tracks/${trackId}/segments`)).json();
  await putChunk(capture.id, trackId, segId, 0, Buffer.alloc(32));
  updateTrack(capturesDir, capture.id, trackId, { status: 'stalled' });

  const gap = await putChunk(capture.id, trackId, segId, 4, Buffer.alloc(32));
  assert.equal(gap.status, 409);
  assert.equal((await gap.json()).code, 'roll-segment');
  assert.equal(readCapture(capturesDir, capture.id).tracks[0].status, 'stalled');

  const next = await putChunk(capture.id, trackId, segId, 1, Buffer.alloc(32));
  assert.equal(next.status, 200);
  assert.equal(readCapture(capturesDir, capture.id).tracks[0].status, 'recording');
});

test('a late roll (?late=1) opens a device-placed segment on an ended capture', async () => {
  const { base, req, capturesDir, newCapture, putChunk } = harness();
  const { body: capture } = await newCapture();
  const trackId = capture.tracks[0].trackId;
  const { segId: first } = await (await req('POST',
    `/api/captures/${capture.id}/tracks/${trackId}/segments`)).json();
  await putChunk(capture.id, trackId, first, 0, Buffer.alloc(32));
  await req('POST', `/api/captures/${capture.id}/stop`);

  const onTime = await rollOver(base, capture.id, trackId, { headers: clockHeaders(60_000) });
  assert.equal(onTime.status, 409, 'without ?late=1 an ended capture still refuses');
  assert.equal((await onTime.json()).code, 'capture_not_live');

  const noClock = await rollOver(base, capture.id, trackId, { late: true });
  assert.equal(noClock.status, 400);
  assert.equal((await noClock.json()).code, 'no_device_clock');

  const ok = await rollOver(base, capture.id, trackId,
    { late: true, headers: clockHeaders(60_000) });
  assert.equal(ok.status, 200);
  const { segId } = await ok.json();
  assert.notEqual(segId, first);

  const drained = await putChunk(capture.id, trackId, segId, 0, Buffer.alloc(32), { late: true });
  assert.equal(drained.status, 200);
  const rec = readCapture(capturesDir, capture.id);
  const seg = rec.tracks[0].segments.find(s => s.segId === segId);
  assert.equal(seg.anchorSource, 'device');
  assert.equal(seg.lastSeq, 0);
  assert.equal(rec.status, 'ended');
  assert.equal(rec.endReason, 'user');
});

test('D8 over HTTP: a new capture supersedes the same device\'s stalled one', async () => {
  const { capturesDir, newCapture } = harness();
  const { body: old } = await newCapture({ deviceId: 'dev-phone' });
  updateTrack(capturesDir, old.id, old.tracks[0].trackId, { status: 'stalled' });

  const { res, body: fresh } = await newCapture({ deviceId: 'dev-phone' });
  assert.equal(res.status, 201);
  assert.equal(fresh.offlineWindowMs, 75 * 60 * 1000);
  const ended = readCapture(capturesDir, old.id);
  assert.equal(ended.status, 'ended');
  assert.equal(ended.endReason, 'interrupted');
  assert.equal(ended.tracks[0].status, 'interrupted');
});
