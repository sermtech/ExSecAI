/**
 * REAL CHROME smoke for the header's Phoenix and Rec keys (HeaderTransport).
 *
 * The component is unit-tested and the recorder typechecks, but neither proves
 * the thing that matters: that a click on the real Rec key starts a real
 * recording whose bytes reach the server, and that a Phoenix click toggles
 * Phoenix and nothing else. Until 2026-10-19 recording was a long press on the
 * Phoenix chip; this file was `capture-longpress-browser-smoke.mjs`.
 *
 * Chrome is launched with a fake microphone, so no hardware is needed. The
 * assertions are made against the SERVER (what captures exist, what bytes
 * landed), not against the DOM, because the DOM can lie about what was recorded.
 *
 * Run against a dashboard on a throwaway data root -- never D:\ExSecAI-Data.
 *   node test/manual/capture-rec-button-browser-smoke.mjs [baseUrl]
 */
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://127.0.0.1:3995';
const PHOENIX = 'button[aria-label*="Hey Phoenix"]';
const REC = 'button[aria-label^="Record"]';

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
 * Answer the "Which device is this?" picker, if it is asking.
 *
 * A capture cannot start until this origin has DECLARED which device it is
 * (invariant 12), and it is asked exactly once per origin -- afterwards
 * localStorage holds the pointer and the Rec key starts recording directly.
 *
 * THIS FUNCTION EXISTS BECAUSE THE SMOKE WENT STALE AND SAID THE APP WAS BROKEN.
 * The declaration used to be a `window.prompt`, which this file answered through
 * Playwright's `dialog` event; it is now a React modal, so the prompt handler
 * matched nothing, every recording start sat waiting on a picker nobody was
 * answering, and the smoke reported "exactly one capture is recording (0)" --
 * a failure that read as lost audio and was in fact a stale test.
 */
async function declareDeviceIfAsked(page, name) {
  const modal = page.getByRole('dialog', { name: 'Which device is this?' });
  try {
    await modal.waitFor({ state: 'visible', timeout: 3000 });
  } catch {
    return false;               // already declared on this origin
  }
  await modal.locator('input[aria-label="New device name"]').fill(name);
  await modal.getByRole('button', { name: 'Use this' }).click();
  await modal.waitFor({ state: 'hidden', timeout: 5000 });
  return true;
}

async function main() {
  const browser = await chromium.launch({
    channel: 'chrome',                    // the bundled chromium is firewall-blocked here
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const context = await browser.newContext({ permissions: ['microphone'] });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  // Any NATIVE dialog now means something went wrong -- the device declaration
  // is a React modal (see declareDeviceIfAsked) and the only remaining
  // `window.alert` in this path is `toggleCapture`'s error reporter. Recorded
  // rather than silently accepted, so a capture that refused to start says why.
  const alerts = [];
  page.on('dialog', async (d) => {
    alerts.push(`${d.type()}: ${d.message()}`);
    await d.dismiss();
  });

  // A capture left recording by an earlier run occupies this device's ONE slot
  // and refuses the next one with a 409, which reads exactly like a broken
  // recorder. End them first -- this is a throwaway root by contract.
  for (const c of await api('/api/captures')) {
    if (c.status !== 'recording') continue;
    console.log(`(ending a capture left over from an earlier run: ${c.id})`);
    await fetch(`${BASE}/api/captures/${c.id}/stop`, { method: 'POST' });
  }

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator(PHOENIX).waitFor({ timeout: 20000 });
  console.log('dashboard loaded\n');

  // --- 1. a Rec click starts a real capture --------------------------------
  // FIRST, on this fresh origin: a Phoenix tap silently names an un-taken
  // device (Layout#autoDeviceName, since 2026-08-20), so pressing Phoenix
  // first would leave the Rec key nothing to ask.
  console.log('rec click:');
  const wasPressed = await page.locator(PHOENIX).getAttribute('aria-pressed');
  await page.locator(REC).click();
  const asked = await declareDeviceIfAsked(page, 'Smoke Rig');
  check(asked, 'the Rec click asked which device this is (declared, not inferred)');
  await page.waitForTimeout(2500);

  const live = (await api('/api/captures')).filter((c) => c.status === 'recording');
  check(live.length === 1, `exactly one capture is recording (${live.length})`);
  const nowPressed = await page.locator(PHOENIX).getAttribute('aria-pressed');
  check(nowPressed === wasPressed, 'and the Phoenix toggle did NOT flip');
  check(await page.locator(REC).getAttribute('aria-pressed') === 'true', 'the Rec key is latched down');

  if (live.length !== 1) {
    console.log('  (cannot continue without a capture)');
  } else {
    const cap = live[0];
    check(cap.deviceName === 'Smoke Rig', `the device was DECLARED, not inferred (${cap.deviceName})`);

    // --- 2. a Phoenix click only toggles Phoenix ---------------------------
    console.log('\nphoenix click while recording:');
    const pressedBefore = await page.locator(PHOENIX).getAttribute('aria-pressed');
    await page.locator(PHOENIX).click();
    await page.waitForTimeout(600);
    const pressedAfter = await page.locator(PHOENIX).getAttribute('aria-pressed');
    const stillLive = (await api('/api/captures')).filter((c) => c.status === 'recording');
    check(pressedBefore !== pressedAfter, `the Phoenix toggle flipped (${pressedBefore} -> ${pressedAfter})`);
    check(stillLive.length === 1 && stillLive[0].id === cap.id,
      'and the SAME capture is still the only one recording');
    // Put it back.
    await page.locator(PHOENIX).click();
    await page.waitForTimeout(400);
    // The LIST is a bounded summary row (capture-summary.js) and carries no
    // `tracks` or `segments` -- it recomputes on the 10s chunk heartbeat and
    // rides the one multiplexed SSE connection the whole origin shares, so it
    // must not grow with the recording. Lanes are named there; the detail
    // endpoint is where a track lives.
    check(cap.lanes.length === 1 && cap.lanes[0] === 'mic', 'one mic lane');

    // --- 3. real audio bytes arrive on their own -------------------------
    console.log('\nwaiting for a MediaRecorder timeslice to land:');
    let bytes = 0;
    for (let i = 0; i < 30 && bytes === 0; i += 1) {
      await page.waitForTimeout(2000);
      const fresh = await api(`/api/captures/${cap.id}`);
      const seg = fresh.tracks[0].segments[0];
      if (seg && seg.lastSeq >= 0) bytes = seg.lastSeq + 1;
    }
    check(bytes > 0, `${bytes} chunk(s) uploaded by the browser with no help`);

    // --- 4. a second Rec click stops it ----------------------------------
    console.log('\nsecond rec click:');
    await page.locator(REC).click();
    await page.waitForTimeout(3000);
    const after = await api(`/api/captures/${cap.id}`);
    check(after.status === 'ended', `the capture ended (${after.status})`);
    check(after.endReason === 'user', `by the USER, not the liveness sweep (${after.endReason})`);
  }

  // --- 5. what a real MediaRecorder actually puts in its blobs -------------
  //
  // THE CLAIM THIS SETTLES. Invariant 5 says only the first blob of a
  // MediaRecorder session carries a container header, and the whole restart
  // design rests on it: the client detaches `ondataavailable` before stopping a
  // recorder so the flush tail goes nowhere, and rebuilds a NEW recorder rather
  // than calling stop()/start() on the same one. Both were reasoned from the
  // spec and from ffprobe on server-side fixtures -- never observed in Chrome.
  //
  // Two questions, answered by reading four bytes:
  //   1. does the flush tail raised by stop() carry EBML magic? (if it did, the
  //      detach would be unnecessary);
  //   2. does a same-recorder start() after stop() produce a headed blob? (if it
  //      did, rebuilding the recorder would be optional).
  //
  // Reported, not asserted. A surprise here is information about the browser,
  // not a regression in this repo -- and the current design is safe under either
  // answer, merely more cautious than it needs to be under one of them.
  console.log('\nMediaRecorder header probe (informational):');
  const probe = await page.evaluate(async () => {
    const EBML = [0x1a, 0x45, 0xdf, 0xa3];
    const headed = async (blob) => {
      const b = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
      return EBML.every((v, i) => b[i] === v);
    };
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const dest = ctx.createMediaStreamDestination();
    osc.connect(dest);
    osc.start();
    const rec = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus' });
    const blobs = [];
    rec.ondataavailable = (e) => { if (e.data.size) blobs.push(e.data); };

    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    rec.start(300);
    await wait(1100);                     // several timeslices
    const midStream = blobs.length;
    rec.stop();
    await wait(300);                      // let the flush tail dispatch
    const tail = blobs[blobs.length - 1];

    // THE FIRST BLOB OF THE RESTARTED SESSION, not the last one to arrive.
    // Reading the last made this answer flip between runs -- with a 300 ms
    // timeslice and a 700 ms wait, two blobs usually land and the second is a
    // continuation, which has no header by construction. So the probe was
    // sometimes measuring a continuation blob and reporting it as the restart's
    // first. Index it explicitly instead of racing the timeslice.
    const beforeRestart = blobs.length;
    rec.start(300);                       // the SAME recorder, restarted
    await wait(700);
    const restarted = blobs[beforeRestart];
    rec.stop();
    osc.stop();
    await ctx.close();

    return {
      blobs: blobs.length,
      firstHasHeader: await headed(blobs[0]),
      secondHasHeader: blobs.length > 1 ? await headed(blobs[1]) : null,
      flushTailHasHeader: midStream < blobs.length ? await headed(tail) : null,
      sameRecorderRestartHasHeader: await headed(restarted),
    };
  }).catch((err) => ({ error: err.message }));
  console.log(`  ${JSON.stringify(probe)}`);
  if (!probe.error) {
    check(probe.firstHasHeader === true,
      'the FIRST blob of a session carries EBML magic (invariant 5, observed)');
    console.log(`  a continuation blob has a header: ${probe.secondHasHeader}`);
    console.log(`  the stop() flush tail has a header: ${probe.flushTailHasHeader}`);
    console.log(`  a same-recorder start() blob has a header: ` +
      `${probe.sameRecorderRestartHasHeader}`);
    if (probe.sameRecorderRestartHasHeader === false) {
      console.log('  => rebuilding the recorder is REQUIRED, not merely tidy');
    }
    if (probe.flushTailHasHeader === false) {
      console.log('  => detaching ondataavailable before stop() is REQUIRED');
    }
  }

  check(alerts.length === 0,
    `nothing was alerted at the user${alerts.length ? `: ${alerts[0]}` : ''}`);
  const realErrors = consoleErrors.filter((t) => !/favicon|404/i.test(t));
  check(realErrors.length === 0, `no console errors${realErrors.length ? `: ${realErrors[0]}` : ''}`);

  await browser.close();
  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((err) => { console.error('smoke failed:', err); process.exit(1); });
