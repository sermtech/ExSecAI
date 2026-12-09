/**
 * Drive a REAL mic press in a real browser and dump the voice trace.
 *
 * Exists because the chat mic sticks on "Loading voice model..." and no log
 * survived the press. This clicks the actual button and prints the console, the
 * window.__voiceLog() ring, and the final button state.
 *
 * Chrome, NOT the bundled chromium: the bundled binary is firewall-blocked on
 * this machine and every goto fails with ERR_NETWORK_ACCESS_DENIED. The fake
 * media device auto-grants the microphone, so getUserMedia cannot sit on an
 * unanswered permission prompt (one of the causes under test).
 *
 *   node test/manual/voice-mic-trace.mjs [url] [holdMs]
 */
import { chromium } from 'playwright';

const URL = process.argv[2] || 'http://127.0.0.1:3001/';
const HOLD_MS = Number(process.argv[3] || 0);   // 0 = short click; >300 = hold

const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
  // NO --autoplay-policy override. Passing it made the AudioContext start
  // 'running', so isPaused() was false and the resume() that actually hung the
  // microphone was never called -- the harness flattered the browser and hid the
  // bug for three runs. Set AUTOPLAY_RELAXED=1 only to compare against that.
  // REAL_MIC=1 drops the fake device so getUserMedia hits real hardware.
  args: [
    ...(process.env.REAL_MIC
      ? []
      : ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']),
    ...(process.env.AUTOPLAY_RELAXED ? ['--autoplay-policy=no-user-gesture-required'] : []),
  ],
});

const context = await browser.newContext({ permissions: ['microphone'] });
const page = await context.newPage();

const t0 = Date.now();
const at = () => `+${Date.now() - t0}ms`;
const console_ = [];
page.on('console', (m) => console_.push(`  [${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => console_.push(`  [PAGEERROR] ${e.message}`));
page.on('websocket', (ws) => {
  console_.push(`  [ws] open ${ws.url()}`);
  ws.on('framesent', (f) => {
    const s = String(f.payload);
    if (s.includes('stt_') || s.includes('check_turn')) console_.push(`  [ws > ${at()}] ${s.slice(0, 160)}`);
  });
  ws.on('framereceived', (f) => {
    const s = String(f.payload);
    if (s.includes('stt_') || s.includes('"turn"')) console_.push(`  [ws < ${at()}] ${s.slice(0, 200)}`);
  });
});

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);

// Open the chat panel (the FAB), unless it is already open.
const fab = page.locator('button[title="Open Panel"]');
if (await fab.count()) {
  await fab.first().click();
  await page.waitForTimeout(1200);
}

// The mic button carries its state in the title attribute.
const mic = page.locator('button[title*="record" i], button[title*="Loading voice model" i]').first();
const micCount = await mic.count();
console.log(`\n=== SETUP ===\nurl ${URL}\nmic button found: ${micCount > 0}`);
if (!micCount) {
  console.log('\n=== CONSOLE ===\n' + (console_.join('\n') || '  (empty)'));
  console.log('\nNo mic button. Is the composer rendered? Dumping visible button titles:');
  console.log(await page.locator('button[title]').evaluateAll(
    (els) => els.map((e) => e.getAttribute('title')).filter(Boolean).slice(0, 40).join('\n  '),
  ));
  await browser.close();
  process.exit(1);
}

console.log(`title before: ${JSON.stringify(await mic.getAttribute('title'))}`);

const box = await mic.boundingBox();
if (process.env.UNTRUSTED_CLICK) {
  // A SCRIPTED click carries no user activation, so the AudioContext is created
  // 'suspended' -- the state in which resume() stays pending forever. This is
  // how the mic-open hang is reproduced on demand.
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button[title]')]
      .find((el) => /record|Loading voice model/i.test(el.getAttribute('title') || ''));
    b?.click();
  });
  console.log('gesture: scripted click (no user activation)');
} else if (HOLD_MS > 0) {
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(HOLD_MS);
  await page.mouse.up();
  console.log(`gesture: hold ${HOLD_MS}ms`);
} else {
  await mic.click();
  console.log('gesture: short click');
}

// Long enough to pass the 15s mic watchdog if it is going to fire.
await page.waitForTimeout(Number(process.env.WATCH_MS || 18000));

console.log(`title after:  ${JSON.stringify(await mic.getAttribute('title'))}`);

const trace = await page.evaluate(() => {
  const fn = window.__voiceLog;
  return typeof fn === 'function' ? fn() : '(window.__voiceLog is not defined -- STALE BUNDLE)';
});

console.log('\n=== VOICE TRACE ===\n' + (trace || '  (empty)'));
console.log('\n=== CONSOLE ===\n' + (console_.join('\n') || '  (empty)'));

await browser.close();
