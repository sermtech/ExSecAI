/**
 * REAL CHROME smoke for the recorder's tunable audio chain.
 *
 * Everything this file checks was shipped type-checked and unit-tested against
 * fakes, and NONE of it had ever been displayed or executed in a browser. Five
 * claims, in the order that losing them costs the most:
 *
 *  1. The Recording section of the voice settings panel RENDERS. It was added
 *     last and never shown; a throw there takes the whole voice panel with it.
 *  2. `audioBitsPerSecond` is HONOURED by Chrome for audio/webm;codecs=opus.
 *     The headline size fix (127 MB for 84 minutes, down to about 14 MB an hour)
 *     rests entirely on this and no browser had ever confirmed it.
 *  3. The three microphone processors REACH getUserMedia, per device. They used
 *     to be hardcoded with a config field that nothing read.
 *  4. The optional gain stage PASSES AUDIO. A suspended AudioContext produces no
 *     samples, so a recorder fed from one records silence for hours with no
 *     error -- which is why the gain path refuses a suspended context. This asks
 *     the browser whether that refusal is rare or universal.
 *  5. The level meter and its CLIP warning appear on the REC pill.
 *
 * NOTE THE MISSING FLAG. The other capture smokes pass
 * `--autoplay-policy=no-user-gesture-required`, which forces every AudioContext
 * to be born running and would make check 4 vacuous. This one deliberately does
 * NOT, so the real policy applies and the answer means something.
 *
 * Assertions are made against the SERVER and against ffmpeg on the bytes that
 * landed, never against the DOM's opinion of what was recorded.
 *
 * Run against a dashboard on a throwaway data root -- never D:\ExSecAI-Data.
 *   node test/manual/capture-recorder-tuning-browser-smoke.mjs [baseUrl]
 */
import { chromium } from 'playwright';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const BASE = process.argv[2] || 'http://127.0.0.1:3995';
const DEVICE_NAME = 'Tuning Rig';
/** Long enough for three 10s timeslices to land, so bytes/second is not one
 *  chunk's rounding. */
const RECORD_MS = 34_000;

let failures = 0;
function check(cond, msg) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
}

const api = async (p, init) => {
  const res = await fetch(`${BASE}${p}`, init);
  return res.json();
};

/**
 * Record what the page ASKED the microphone for and what it GOT, and what state
 * every AudioContext was born in.
 *
 * Instrumented rather than inferred: `track.getSettings()` alone cannot say
 * whether a value was requested or is merely the device's own default, and the
 * whole point of check 3 is that the request now carries this device's values.
 */
const INSTRUMENT = () => {
  window.__gum = [];
  window.__ctxStates = [];
  const realGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    const stream = await realGum(constraints);
    window.__gum.push({
      requested: JSON.parse(JSON.stringify(constraints)),
      settings: stream.getAudioTracks().map((t) => t.getSettings()),
    });
    return stream;
  };
  const RealCtx = window.AudioContext;
  window.AudioContext = class extends RealCtx {
    constructor(...args) {
      super(...args);
      // The state AT CONSTRUCTION. A context that resumes a moment later has
      // still produced no samples in between, which is the whole hazard.
      window.__ctxStates.push(this.state);
    }
  };
};

/** Start or stop a capture through the header's REAL Rec key (HeaderTransport). */
async function clickRec(page) {
  await page.locator('button[aria-label^="Record"]').click();
}

/**
 * Answer the "Which device is this?" picker.
 *
 * Picking an EXISTING name is the picker's primary action and the entire
 * mechanism for the four-origin problem -- a second origin choosing "Tuning Rig"
 * binds to the SAME deviceId rather than presenting as a second device. So this
 * clicks the existing entry when there is one, and only types a new name
 * otherwise.
 */
async function declareDeviceIfAsked(page, name) {
  const modal = page.getByRole('dialog', { name: 'Which device is this?' });
  try {
    await modal.waitFor({ state: 'visible', timeout: 3000 });
  } catch {
    return false;
  }
  const existing = modal.getByRole('button', { name, exact: true });
  if (await existing.count()) {
    await existing.first().click();
  } else {
    await modal.locator('input[aria-label="New device name"]').fill(name);
    await modal.getByRole('button', { name: 'Use this' }).click();
  }
  await modal.waitFor({ state: 'hidden', timeout: 5000 });
  return true;
}

/** ffprobe/ffmpeg on the bytes that actually landed. */
function decode(file) {
  const r = spawnSync('ffmpeg',
    ['-v', 'info', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'],
    { windowsHide: true, encoding: 'buffer' });
  const err = (r.stderr || Buffer.alloc(0)).toString('utf8');
  const dur = /time=(\d+):(\d+):(\d+\.\d+)/g;
  let last = null;
  for (const m of err.matchAll(dur)) last = m;
  const durationMs = last
    ? (Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3])) * 1000
    : null;
  const mean = /mean_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(err);
  const peak = /max_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(err);
  return {
    ok: r.status === 0,
    durationMs,
    meanDb: mean ? Number(mean[1]) : null,
    peakDb: peak ? Number(peak[1]) : null,
    stderr: err.slice(-400),
  };
}

/** Wait until the server's resolved chain matches what the panel just saved. */
async function awaitDeviceAudio(deviceId, want, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let seen = null;
  while (Date.now() < deadline) {
    const devices = await api('/api/captures/devices');
    seen = devices.find((d) => d.deviceId === deviceId)?.audioResolved ?? null;
    if (seen && Object.entries(want).every(([k, v]) => seen[k] === v)) return seen;
    await new Promise((r) => setTimeout(r, 300));
  }
  return seen;
}

/** Start a capture through the REAL Rec key. Returns it, and how to stop it. */
async function recordOnce(page) {
  await clickRec(page);
  await declareDeviceIfAsked(page, DEVICE_NAME);
  await page.waitForTimeout(1500);
  const live = (await api('/api/captures')).filter((c) => c.status === 'recording');
  if (live.length !== 1) throw new Error(`expected 1 recording capture, saw ${live.length}`);
  return { capture: live[0], stop: async () => {
    await clickRec(page);
    await page.waitForTimeout(4000);
  } };
}

/** Download a segment's audio to a temp file and decode it. */
async function fetchSegment(captureId, tmp) {
  const detail = await api(`/api/captures/${captureId}`);
  const track = detail.tracks[0];
  const seg = track.segments[track.segments.length - 1];
  const url = `${BASE}/api/captures/${captureId}/tracks/${track.trackId}`
    + `/segments/${seg.segId}/audio`;
  const res = await fetch(url);
  const buf = Buffer.from(await res.arrayBuffer());
  const file = path.join(tmp, `${captureId}-${seg.segId}.webm`);
  fs.writeFileSync(file, buf);
  return { seg, bytes: buf.length, file, decoded: decode(file) };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-tune-'));

  for (const c of await api('/api/captures')) {
    if (c.status === 'recording') {
      await fetch(`${BASE}/api/captures/${c.id}/stop`, { method: 'POST' });
    }
  }

  const browser = await chromium.launch({
    channel: 'chrome',                    // the bundled chromium is firewall-blocked here
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      // NO --autoplay-policy override on purpose. See the header.
    ],
  });
  const context = await browser.newContext({ permissions: ['microphone'] });
  await context.addInitScript(INSTRUMENT);
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  const alerts = [];
  page.on('dialog', async (d) => { alerts.push(`${d.type()}: ${d.message()}`); await d.dismiss(); });

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator('button[aria-label*="Hey Phoenix"]').waitFor({ timeout: 20000 });

  // --- declare this origin's device, which is what makes the panel show ----
  // A capture cannot start without it (invariant 12) and the Recording section
  // has nothing to tune until it exists.
  const first = await recordOnce(page);
  await first.stop();
  const devices = await api('/api/captures/devices');
  const device = devices.find((d) => d.name === DEVICE_NAME);
  check(!!device, `the device was declared and registered (${device?.deviceId})`);
  if (!device) throw new Error('cannot continue without a declared device');

  // --- 1. the Recording section renders -----------------------------------
  console.log('\n1. the settings panel renders its Recording section:');
  await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice settings' }).click();
  const panel = page.locator('h3', { hasText: 'Recording' }).first();
  await panel.waitFor({ state: 'visible', timeout: 10000 });
  check(true, 'the panel opened and the Recording heading is visible');
  const tuning = page.getByText(`Tuning ${DEVICE_NAME}`, { exact: false });
  check(await tuning.isVisible(), `it names the declared device (Tuning ${DEVICE_NAME})`);
  for (const label of ['Auto gain control', 'Echo cancellation', 'Noise suppression']) {
    check(await page.getByRole('checkbox', { name: new RegExp(label) }).isVisible(),
      `control present: ${label}`);
  }
  check(await page.locator('input[type="range"][aria-label^="Input gain"]').isVisible(),
    'control present: Input gain');
  check(await page.locator('select[aria-label="Recording quality"]').isVisible(),
    'control present: Recording quality');

  // --- 2a. tune this device THROUGH THE PANEL ------------------------------
  console.log('\n2. the panel writes this device\'s own values to the server:');
  // CLICKED, not `setChecked`. These boxes are controlled by the SERVER's
  // resolved value with no optimistic update, so the input does not flip on the
  // click -- it flips when the mutation lands and the device query refetches.
  // `setChecked` re-reads immediately, fails, and would then click a second time
  // and undo the first. The round trip is the thing being tested anyway.
  for (const [label, want] of [
    [/Auto gain control/, false],
    [/Echo cancellation/, true],
    [/Noise suppression/, true],
    [/Show the input level/, true],
  ]) {
    const box = page.getByRole('checkbox', { name: label });
    if (await box.isChecked() !== want) await box.click();
  }
  await page.locator('select[aria-label="Recording quality"]').selectOption('16000');

  const quiet = await awaitDeviceAudio(device.deviceId, {
    autoGainControl: false, echoCancellation: true, noiseSuppression: true,
    bitsPerSecond: 16000, levelMeter: true, gain: 1,
  });
  check(quiet?.autoGainControl === false && quiet?.echoCancellation === true
    && quiet?.noiseSuppression === true && quiet?.bitsPerSecond === 16000,
    `the server resolved this device to ${JSON.stringify(quiet)}`);
  // The control must also CATCH UP, or a user would click, see nothing change,
  // and click again -- which on a controlled box with no optimistic update
  // writes the opposite value.
  check(await page.getByRole('checkbox', { name: /Auto gain control/ }).isChecked() === false,
    'and the control caught up with what was saved');

  // --- 3 + 2b. record at 16 kbps, gain 1 ----------------------------------
  console.log('\n3. what the recorder asked the microphone for:');
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator('button[aria-label*="Hey Phoenix"]').waitFor({ timeout: 20000 });
  const runA = await recordOnce(page);
  await page.waitForTimeout(RECORD_MS);

  const gum = await page.evaluate(() => window.__gum);
  const asked = gum[gum.length - 1];
  check(!!asked, `getUserMedia was called ${gum.length} time(s)`);
  if (asked) {
    const a = asked.requested.audio;
    check(a.autoGainControl === false && a.echoCancellation === true
      && a.noiseSuppression === true,
      `the REQUEST carried this device's processors ${JSON.stringify(a)}`);
    const s = asked.settings[0] || {};
    check(s.echoCancellation === true && s.noiseSuppression === true
      && s.autoGainControl === false,
      `and the granted track REPORTS them ${JSON.stringify({
        echoCancellation: s.echoCancellation, noiseSuppression: s.noiseSuppression,
        autoGainControl: s.autoGainControl })}`);
  }

  console.log('\n4. the level meter, on the REC pill:');
  const meter = page.locator('[role="meter"][aria-label="Input level"]');
  check(await meter.isVisible(), 'the meter is shown while this browser is recording');
  let peakSeen = 0;
  for (let i = 0; i < 20; i += 1) {
    const v = Number(await meter.getAttribute('aria-valuenow'));
    if (v > peakSeen) peakSeen = v;
    await page.waitForTimeout(250);
  }
  check(peakSeen > 0, `it moved with the fake microphone (peak ${peakSeen}%)`);

  const ctxStates = await page.evaluate(() => window.__ctxStates);
  console.log(`\n   AudioContext states at construction: ${JSON.stringify(ctxStates)}`);
  check(ctxStates.length > 0, 'the capture built an audio graph (the meter is on)');
  check(!ctxStates.includes('suspended'),
    'no AudioContext was born suspended, so the gain stage is not refused here');

  await runA.stop();
  const segA = await fetchSegment(runA.capture.id, tmp);
  check(segA.decoded.ok, `the 16 kbps segment decodes (${segA.decoded.durationMs} ms)`);
  const kbpsA = segA.decoded.durationMs
    ? (segA.bytes * 8) / segA.decoded.durationMs : null;
  console.log(`   16 kbps setting -> ${segA.bytes} bytes over `
    + `${segA.decoded.durationMs} ms = ${kbpsA?.toFixed(1)} kbps on disk`);

  // --- 5. the same recorder at 128 kbps and gain 4 -------------------------
  console.log('\n5. audioBitsPerSecond and the gain stage, end to end:');
  await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice settings' }).click();
  await page.locator('select[aria-label="Recording quality"]').waitFor({ timeout: 10000 });
  await page.locator('select[aria-label="Recording quality"]').selectOption('128000');
  await page.locator('input[type="range"][aria-label^="Input gain"]').fill('400');
  await page.locator('input[type="range"][aria-label^="Input gain"]').dispatchEvent('change');
  const loud = await awaitDeviceAudio(device.deviceId, { bitsPerSecond: 128000, gain: 4 });
  check(loud?.bitsPerSecond === 128000 && loud?.gain === 4,
    `the server resolved 128 kbps and 4.00x gain (${JSON.stringify(loud)})`);

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator('button[aria-label*="Hey Phoenix"]').waitFor({ timeout: 20000 });
  const runB = await recordOnce(page);
  await page.waitForTimeout(RECORD_MS);

  // The gain stage builds a SECOND context whose destination the recorder reads.
  // If it were born suspended the recording would be silent, so the decode below
  // is the check that matters, not this one.
  const ctxStatesB = await page.evaluate(() => window.__ctxStates);
  console.log(`   AudioContext states after the gain run: ${JSON.stringify(ctxStatesB)}`);

  const clipSeen = await page.locator('[role="meter"] >> text=CLIP').isVisible()
    .catch(() => false);
  const meterB = page.locator('[role="meter"][aria-label="Input level"]');
  let peakB = 0;
  for (let i = 0; i < 16; i += 1) {
    const v = Number(await meterB.getAttribute('aria-valuenow'));
    if (v > peakB) peakB = v;
    await page.waitForTimeout(250);
  }
  const clipAfter = await page.locator('[role="meter"] >> text=CLIP').isVisible()
    .catch(() => false);
  console.log(`   meter peak at 4.00x gain: ${peakB}% (CLIP shown: ${clipSeen || clipAfter})`);

  await runB.stop();
  const segB = await fetchSegment(runB.capture.id, tmp);
  check(segB.decoded.ok, `the 128 kbps segment decodes (${segB.decoded.durationMs} ms)`);
  const kbpsB = segB.decoded.durationMs
    ? (segB.bytes * 8) / segB.decoded.durationMs : null;
  console.log(`   128 kbps setting -> ${segB.bytes} bytes over `
    + `${segB.decoded.durationMs} ms = ${kbpsB?.toFixed(1)} kbps on disk`);

  check(kbpsA !== null && kbpsB !== null && kbpsB > kbpsA * 2,
    `audioBitsPerSecond is HONOURED: ${kbpsA?.toFixed(1)} kbps vs ${kbpsB?.toFixed(1)} kbps `
    + `(${(kbpsB / kbpsA).toFixed(1)}x for an 8x setting change)`);

  // THE CHECK THE WHOLE GAIN DESIGN RESTS ON. A suspended context would have
  // produced a segment of pure silence, which decodes perfectly and looks fine
  // everywhere except here.
  check(segB.decoded.meanDb !== null && segB.decoded.meanDb > -70,
    `the gain stage passed real audio, not silence `
    + `(mean ${segB.decoded.meanDb} dB, peak ${segB.decoded.peakDb} dB)`);
  // NOT asserted here. Chrome's default fake microphone is a periodic beep, so
  // two runs of it are not a controlled comparison -- across runs of this smoke
  // the same pair of settings produced a 6.2 dB difference once and 0.4 dB the
  // next time, which says more about which instants were sampled than about the
  // gain stage. Section 7 measures it against a fixed input instead.
  console.log(`   mean volume 1.00x ${segA.decoded.meanDb} dB -> `
    + `4.00x ${segB.decoded.meanDb} dB (indicative only, see section 7)`);

  // --- 6. is the parameter honoured at all? a controlled in-page run -------
  // The end-to-end numbers above travel through a real capture, so a difference
  // could in principle come from anywhere. This asks the browser directly, same
  // source, same duration, one parameter changed.
  console.log('\n6. audioBitsPerSecond in isolation (same source, same duration):');
  const isolated = await page.evaluate(async () => {
    const measure = (bits) => new Promise((resolve) => {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const dest = ctx.createMediaStreamDestination();
      osc.connect(dest);
      osc.start();
      const opts = { mimeType: 'audio/webm;codecs=opus' };
      if (bits) opts.audioBitsPerSecond = bits;
      const rec = new MediaRecorder(dest.stream, opts);
      let total = 0;
      rec.ondataavailable = (e) => { total += e.data.size; };
      rec.onstop = () => { osc.stop(); void ctx.close(); resolve(total); };
      rec.start(250);
      setTimeout(() => rec.stop(), 4000);
    });
    const out = {};
    for (const bits of [null, 16000, 32000, 128000]) {
      out[bits === null ? 'browser default' : `${bits}`] = await measure(bits);
    }
    return out;
  });
  for (const [k, v] of Object.entries(isolated)) {
    console.log(`   ${k.padEnd(15)} -> ${v} bytes in 4 s = ${((v * 8) / 4000).toFixed(1)} kbps`);
  }
  check(isolated['128000'] > isolated['16000'] * 2,
    'Chrome honours audioBitsPerSecond for audio/webm;codecs=opus');

  check(alerts.length === 0, `nothing was alerted at the user${alerts.length ? `: ${alerts[0]}` : ''}`);
  const realErrors = consoleErrors.filter((t) => !/favicon|404/i.test(t));
  check(realErrors.length === 0, `no console errors${realErrors.length ? `: ${realErrors[0]}` : ''}`);

  // Hand this device to the controlled run below: gain back to 1.00x, and the
  // two processors OFF. That second part is not tidying -- a full-scale 440 Hz
  // tone read only 12% on the meter with noise suppression on, because Chrome's
  // suppressor treats a steady tone as noise and removes it. That is the
  // panel's own warning ("they can remove whoever is furthest away") showing up
  // as a measurement, and it would make a clip test read as a broken meter.
  await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice settings' }).click();
  const gainSlider = page.locator('input[type="range"][aria-label^="Input gain"]');
  await gainSlider.waitFor({ timeout: 10000 });
  await gainSlider.fill('100');
  await gainSlider.dispatchEvent('change');
  for (const label of [/Echo cancellation/, /Noise suppression/]) {
    const box = page.getByRole('checkbox', { name: label });
    if (await box.isChecked()) await box.click();
  }
  await awaitDeviceAudio(device.deviceId,
    { gain: 1, echoCancellation: false, noiseSuppression: false });
  await browser.close();

  // --- 7. the gain stage and the CLIP warning, on a KNOWN input ------------
  //
  // Chrome's DEFAULT fake microphone is a periodic beep, so both the meter poll
  // and a mean-volume comparison are at the mercy of which instant was sampled
  // -- the run above read 14% from a file that peaked at 0 dB. A fixed WAV as
  // the capture device removes that: one input, one known level, and the only
  // thing that changes between the two runs below is the gain setting.
  //
  // The fixture sits about 10 dB below full scale ON PURPOSE. At 1.00x it must
  // be well clear of the ceiling, and at 4.00x it must be over it -- so one
  // fixture answers both "does the gain stage amplify" and "does CLIP fire".
  console.log('\n7. the gain stage and the CLIP warning, on a known input:');
  const wav = path.join(tmp, 'tone.wav');
  const gen = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=20', '-af', 'volume=2.4',
    '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { windowsHide: true });
  if (gen.status !== 0) throw new Error('ffmpeg could not build the tone fixture');
  const fixture = decode(wav);
  console.log(`   fixture: mean ${fixture.meanDb} dB, peak ${fixture.peakDb} dB`);

  const loudBrowser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}`,
    ],
  });
  const loudCtx = await loudBrowser.newContext({ permissions: ['microphone'] });
  const loudPage = await loudCtx.newPage();
  await loudPage.goto(BASE, { waitUntil: 'domcontentloaded' });
  await loudPage.locator('button[aria-label*="Hey Phoenix"]').waitFor({ timeout: 20000 });

  // A FRESH context means a fresh localStorage, so the picker asks again -- and
  // answering it by clicking the existing name is the four-origin mechanism.
  await clickRec(loudPage);
  const rebound = await declareDeviceIfAsked(loudPage, DEVICE_NAME);
  check(rebound, 'a second origin was asked again, and picked the EXISTING device');
  await loudPage.waitForTimeout(2000);
  const boundDevices = await api('/api/captures/devices');
  check(boundDevices.filter((d) => d.name === DEVICE_NAME).length === 1,
    'picking the existing name bound to the SAME device, it did not create a second');

  /**
   * Watch the meter while a capture runs. Polled at 60 ms against a meter that
   * updates every 100 ms, so most updates are seen rather than one in three.
   */
  const watchMeter = async (samples) => {
    const meterEl = loudPage.locator('[role="meter"][aria-label="Input level"]');
    await meterEl.waitFor({ timeout: 15000 });
    let peak = 0;
    let clip = false;
    for (let i = 0; i < samples; i += 1) {
      const v = Number(await meterEl.getAttribute('aria-valuenow'));
      if (v > peak) peak = v;
      if (!clip) {
        clip = await loudPage.locator('[role="meter"] >> text=CLIP').isVisible()
          .catch(() => false);
      }
      await loudPage.waitForTimeout(60);
    }
    return { peak, clip };
  };

  // The id is read while it is still RECORDING. After the stop it is one row
  // among several ended ones and picking it by position would be a guess.
  const live1x = (await api('/api/captures')).filter((c) => c.status === 'recording');
  check(live1x.length === 1, `one capture is recording at 1.00x (${live1x.length})`);
  const at1x = await watchMeter(120);
  await clickRec(loudPage);
  await loudPage.waitForTimeout(4000);
  const seg1x = await fetchSegment(live1x[0].id, tmp);
  console.log(`   1.00x -> meter peak ${at1x.peak}%, CLIP ${at1x.clip}, `
    + `recorded mean ${seg1x.decoded.meanDb} dB peak ${seg1x.decoded.peakDb} dB`);
  check(!at1x.clip, 'at 1.00x an input 10 dB below the ceiling does NOT report clipping');
  check(seg1x.decoded.meanDb !== null && seg1x.decoded.meanDb > -60,
    'and it recorded real audio');

  // The SAME input, four times the gain.
  await loudPage.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
  await loudPage.getByRole('button', { name: 'Voice settings' }).click();
  const loudGain = loudPage.locator('input[type="range"][aria-label^="Input gain"]');
  await loudGain.waitFor({ timeout: 10000 });
  await loudGain.fill('400');
  await loudGain.dispatchEvent('change');
  await awaitDeviceAudio(device.deviceId, { gain: 4 });

  await loudPage.goto(BASE, { waitUntil: 'domcontentloaded' });
  await loudPage.locator('button[aria-label*="Hey Phoenix"]').waitFor({ timeout: 20000 });
  await clickRec(loudPage);
  await loudPage.waitForTimeout(2000);
  const live4x = (await api('/api/captures')).filter((c) => c.status === 'recording');
  check(live4x.length === 1, `one capture is recording at 4.00x (${live4x.length})`);
  const at4x = await watchMeter(120);
  await clickRec(loudPage);
  await loudPage.waitForTimeout(4000);
  const seg4x = await fetchSegment(live4x[0].id, tmp);
  console.log(`   4.00x -> meter peak ${at4x.peak}%, CLIP ${at4x.clip}, `
    + `recorded mean ${seg4x.decoded.meanDb} dB peak ${seg4x.decoded.peakDb} dB`);

  check(at4x.peak > at1x.peak,
    `the meter follows the gain stage (${at1x.peak}% -> ${at4x.peak}%)`);
  check(at4x.clip, 'and CLIP appears once the gain drives the input over the ceiling');
  check(seg4x.decoded.meanDb !== null && seg1x.decoded.meanDb !== null
    && seg4x.decoded.meanDb - seg1x.decoded.meanDb > 6,
    `the RECORDING is louder too, so the gain stage is really in the path `
    + `(${seg1x.decoded.meanDb} dB -> ${seg4x.decoded.meanDb} dB)`);

  await loudBrowser.close();
  console.log(`\nartifacts: ${tmp}`);
  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((err) => { console.error('smoke failed:', err); process.exit(1); });
