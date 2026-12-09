/**
 * RED phase: the routes the Captures PAGE cannot exist without.
 *
 * The page's centrepiece is `notes.md`, its player needs the audio bytes, and
 * its device chips need a rename -- and none of those had a route. What is
 * pinned here is the HTTP contract for each, plus the two places where getting
 * it wrong loses something: an organize pass that runs twice concurrently would
 * append the same notes block twice, and an audio path assembled from record
 * CONTENT is a traversal into someone else's filesystem if it is not
 * re-validated on the way out of the file.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import capturesRouter from '../scripts/dashboard/server/routes/content/captures.js';
import { updateCapture, updateTrack } from '../scripts/dashboard/server/lib/capture-store.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

/** An agent that records what it was asked and answers predictably. */
function stubAgent() {
  const prompts = [];
  return {
    prompts,
    run: async (prompt) => { prompts.push(prompt); return `- note ${prompts.length}`; },
  };
}

function harness({ agent = stubAgent(), captureSettings = {} } = {}) {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-page-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-page-cfg-'));
  if (Object.keys(captureSettings).length) {
    fs.writeFileSync(path.join(configDir, 'voice.json'),
      JSON.stringify({ capture: captureSettings }));
  }

  const app = express();
  app.use(express.json());
  app.use('/api/captures', capturesRouter({ capturesDir, configDir, organizerAgent: agent }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;

  const req = (method, urlPath, body) => fetch(`${base}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const newCapture = async (over = {}) => (await (await req('POST', '/api/captures', {
    deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic', ...over,
  })).json());

  /** A transcribed, ended capture: the state the organizer is allowed to run on. */
  const transcribedCapture = async (rows) => {
    const capture = await newCapture();
    const trackId = capture.tracks[0].trackId;
    fs.writeFileSync(
      path.join(capturesDir, capture.id, 'transcript', `${trackId}.jsonl`),
      rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const endMs = rows[rows.length - 1].t1;
    updateTrack(capturesDir, capture.id, trackId,
      { status: 'stopped', endedAtMs: endMs, transcribedThroughMs: endMs });
    updateCapture(capturesDir, capture.id,
      { status: 'ended', endReason: 'user', transcribedThroughMs: endMs });
    return capture;
  };

  return { capturesDir, configDir, req, base, agent, newCapture, transcribedCapture };
}

// --- notes -----------------------------------------------------------------

test('GET /:id/notes answers with empty text before anything has organized', async () => {
  const { req, newCapture } = harness();
  const capture = await newCapture();

  const res = await req('GET', `/api/captures/${capture.id}/notes`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.text, '');
  assert.deepEqual(body.archives, []);
  assert.equal(body.organizedThroughMs, 0);
});

test('GET /:id/notes on an unknown capture is 404, not an empty page', async () => {
  const { req } = harness();
  const res = await req('GET', '/api/captures/capture-2026-01-01_00-00-00-aaaaaa/notes');
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'not_found');
});

// --- organize --------------------------------------------------------------

test('POST /:id/organize writes notes and advances the watermark', async () => {
  const { req, agent, capturesDir, transcribedCapture } = harness();
  const capture = await transcribedCapture([
    { t0: 0, t1: 5000, text: 'we should move the deadline' },
    { t0: 5000, t1: 9000, text: 'agreed, next friday' },
  ]);

  const res = await req('POST', `/api/captures/${capture.id}/organize`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.calls, 1);
  assert.equal(body.organizedThroughMs, 9000);
  assert.equal(body.archived, null);

  assert.match(agent.prompts[0], /we should move the deadline/);
  const notes = fs.readFileSync(path.join(capturesDir, capture.id, 'notes.md'), 'utf8');
  assert.match(notes, /note 1/);

  const read = await (await req('GET', `/api/captures/${capture.id}/notes`)).json();
  assert.match(read.text, /note 1/);
  assert.equal(read.organizedThroughMs, 9000);
});

test('organizing twice appends nothing the second time', async () => {
  const { req, agent, transcribedCapture } = harness();
  const capture = await transcribedCapture([{ t0: 0, t1: 9000, text: 'one idea' }]);

  await req('POST', `/api/captures/${capture.id}/organize`);
  const second = await (await req('POST', `/api/captures/${capture.id}/organize`)).json();

  assert.equal(second.calls, 0, 'the watermark already covers this span');
  assert.equal(agent.prompts.length, 1, 'and no second agent call was made');
});

test('fromScratch archives notes.md before it resets the watermark', async () => {
  const { req, capturesDir, transcribedCapture } = harness();
  const capture = await transcribedCapture([{ t0: 0, t1: 9000, text: 'one idea' }]);
  await req('POST', `/api/captures/${capture.id}/organize`);

  const res = await req('POST', `/api/captures/${capture.id}/organize`, { fromScratch: true });
  const body = await res.json();
  assert.equal(body.archived, 'notes-1.md');
  assert.ok(fs.existsSync(path.join(capturesDir, capture.id, 'notes-1.md')),
    'the notes the user already read survive under a new name');

  const read = await (await req('GET', `/api/captures/${capture.id}/notes`)).json();
  assert.deepEqual(read.archives, ['notes-1.md']);
});

test('a second concurrent organize on one capture is refused, not queued', async () => {
  // Two passes interleaved would each read the same watermark and append the
  // same span twice -- the duplicate the crash-ordering rule tolerates, arriving
  // here for no reason at all.
  let release;
  const gate = new Promise((r) => { release = r; });
  const agent = { prompts: [], run: async (p) => { agent.prompts.push(p); await gate; return '- x'; } };

  const { req, transcribedCapture } = harness({ agent });
  const capture = await transcribedCapture([{ t0: 0, t1: 9000, text: 'one idea' }]);

  const first = req('POST', `/api/captures/${capture.id}/organize`);
  // Let the first request reach the agent before the second arrives.
  await new Promise((r) => setTimeout(r, 50));
  const second = await req('POST', `/api/captures/${capture.id}/organize`);

  assert.equal(second.status, 409);
  assert.equal((await second.json()).code, 'organize_running');

  release();
  assert.equal((await first).status, 200);
});

// --- digest ----------------------------------------------------------------

test('POST /digest composes over notes and names captures whose notes lag', async () => {
  const { req, agent, transcribedCapture } = harness();
  const capture = await transcribedCapture([{ t0: 0, t1: 9000, text: 'one idea' }]);
  await req('POST', `/api/captures/${capture.id}/organize`);

  const res = await req('POST', '/api/captures/digest', { fromMs: 0, toMs: Date.now() + 1000 });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.captures, [capture.id]);
  assert.deepEqual(body.incomplete, []);
  assert.match(agent.prompts[agent.prompts.length - 1], /digest/i);
});

test('POST /digest without a range is 400', async () => {
  const { req } = harness();
  const res = await req('POST', '/api/captures/digest', {});
  assert.equal(res.status, 400);
});

test('GET /digests lists what the scheduled pass wrote, newest first', async () => {
  const { req, capturesDir } = harness();
  const dir = path.join(capturesDir, 'digests');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'digest-2026-07-29.md'), '# older\n');
  fs.writeFileSync(path.join(dir, 'digest-2026-07-30.md'), '# newer\n');

  const list = await (await req('GET', '/api/captures/digests')).json();
  assert.deepEqual(list.map(d => d.name), ['digest-2026-07-30.md', 'digest-2026-07-29.md']);

  const one = await (await req('GET', '/api/captures/digests/digest-2026-07-30.md')).json();
  assert.equal(one.text, '# newer\n');
});

test('GET /digests/:name refuses anything that is not a digest file name', async () => {
  const { req } = harness();
  const res = await req('GET', '/api/captures/digests/..%2F..%2Fcapture.json');
  assert.equal(res.status, 404);
});

// --- audio -----------------------------------------------------------------

async function captureWithAudio(h, bytes) {
  const capture = await h.newCapture();
  const trackId = capture.tracks[0].trackId;
  const segId = (await (await h.req(
    'POST', `/api/captures/${capture.id}/tracks/${trackId}/segments`)).json()).segId;
  await fetch(`${h.base}/api/captures/${capture.id}/tracks/${trackId}` +
    `/segments/${segId}/chunks/0`, {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
  });
  return { capture, trackId, segId };
}

test('GET segment audio serves the bytes and advertises range support', async () => {
  const h = harness();
  const bytes = Buffer.alloc(4096, 7);
  const { capture, trackId, segId } = await captureWithAudio(h, bytes);

  const res = await fetch(
    `${h.base}/api/captures/${capture.id}/tracks/${trackId}/segments/${segId}/audio`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/webm');
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal((await res.arrayBuffer()).byteLength, bytes.length);
});

test('a Range request is answered 206 with only that slice', async () => {
  const h = harness();
  const { capture, trackId, segId } = await captureWithAudio(h, Buffer.alloc(4096, 7));

  const res = await fetch(
    `${h.base}/api/captures/${capture.id}/tracks/${trackId}/segments/${segId}/audio`,
    { headers: { Range: 'bytes=0-1023' } });
  assert.equal(res.status, 206);
  assert.equal((await res.arrayBuffer()).byteLength, 1024);
});

test('expired audio answers 410, so the page says expired instead of showing a broken player', async () => {
  const h = harness();
  const { capture, trackId, segId } = await captureWithAudio(h, Buffer.alloc(64, 1));

  const file = path.join(h.capturesDir, capture.id, 'capture.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  rec.tracks[0].segments[0].audioDeletedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(rec));

  const res = await fetch(
    `${h.base}/api/captures/${capture.id}/tracks/${trackId}/segments/${segId}/audio`);
  assert.equal(res.status, 410);
  assert.equal((await res.json()).code, 'audio_expired');
});

test('an unknown segment is 404 rather than a path guess', async () => {
  const h = harness();
  const capture = await h.newCapture();
  const trackId = capture.tracks[0].trackId;

  const res = await fetch(
    `${h.base}/api/captures/${capture.id}/tracks/${trackId}/segments/seg-0009/audio`);
  assert.equal(res.status, 404);
});

test('a record whose segment file is not a segment name is refused, not joined', async () => {
  // The values in capture.json are file CONTENT. A hand edit or a restored
  // backup is enough to turn this join into a read of anything on the disk, so
  // the path is re-validated on the way OUT of the file -- the same rule the
  // deletion sweep applies.
  const h = harness();
  const { capture, trackId, segId } = await captureWithAudio(h, Buffer.alloc(16, 1));

  const file = path.join(h.capturesDir, capture.id, 'capture.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  rec.tracks[0].segments[0].file = '../../../../../../Windows/win.ini';
  fs.writeFileSync(file, JSON.stringify(rec));

  const res = await fetch(
    `${h.base}/api/captures/${capture.id}/tracks/${trackId}/segments/${segId}/audio`);
  assert.equal(res.status, 404);
});

// --- device rename ---------------------------------------------------------

test('PATCH /devices/:id renames, and the id survives so its captures stay attached', async () => {
  const { req } = harness();
  const device = await (await req('POST', '/api/captures/devices', { name: 'Desk PC' })).json();

  const res = await req('PATCH', `/api/captures/devices/${device.deviceId}`, { name: 'Studio' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.deviceId, device.deviceId);
  assert.equal(body.name, 'Studio');

  const list = await (await req('GET', '/api/captures/devices')).json();
  assert.deepEqual(list.map(d => d.name), ['Studio']);
});

test('renaming onto another device name is refused -- names are how origins converge', async () => {
  const { req } = harness();
  const a = await (await req('POST', '/api/captures/devices', { name: 'Desk PC' })).json();
  await (await req('POST', '/api/captures/devices', { name: 'Phone' })).json();

  const res = await req('PATCH', `/api/captures/devices/${a.deviceId}`, { name: 'phone' });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'name_taken');
});

test('renaming an unknown device is 404', async () => {
  const { req } = harness();
  const res = await req('PATCH', '/api/captures/devices/dev-000000000000', { name: 'X' });
  assert.equal(res.status, 404);
});
