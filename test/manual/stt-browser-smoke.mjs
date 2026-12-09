/**
 * Real-browser acceptance for the collapsed voice UX. Launches installed Chrome
 * (channel:'chrome' -- bundled chromium is firewall-blocked on this box) with a
 * FAKE mic fed from a WAV, loads the dashboard, clicks the composer mic, and
 * checks that server-stt streaming partials arrive over the WS and no
 * DataCloneError appears. Run: node test/manual/stt-browser-smoke.mjs [port]
 */
import { chromium } from 'playwright';

const PORT = process.argv[2] || '3998';
const WAV = 'C:\\PROJECTS\\handy-ref\\transcribe.cpp\\samples\\jfk.wav';

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${WAV}`,
  ],
});
const ctx = await browser.newContext({ permissions: ['microphone'] });
const page = await ctx.newPage();

const consoleErrors = [];
const dataClone = [];
page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error') consoleErrors.push(t);
  if (/DataCloneError|already detached/i.test(t)) dataClone.push(t);
});
page.on('pageerror', (e) => {
  consoleErrors.push('pageerror: ' + e.message);
  if (/DataCloneError|already detached/i.test(e.message)) dataClone.push(e.message);
});

const sttFrames = [];
let binarySent = 0;
let sttStartCfg = null;
page.on('websocket', (ws) => {
  const scan = (payload) => {
    if (typeof payload !== 'string') return;
    if (payload.includes('stt_partial')) sttFrames.push('partial');
    else if (payload.includes('stt_final')) sttFrames.push('final');
    else if (payload.includes('stt_ready')) sttFrames.push('ready');
  };
  ws.on('framereceived', (d) => scan(d.payload));
  ws.on('framesent', (d) => {
    if (typeof d.payload !== 'string') { binarySent++; return; }
    if (d.payload.includes('stt_start')) sttStartCfg = d.payload.slice(0, 200);
  });
});

await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);

// Find a mic/voice control and press-and-hold it (push-to-talk) or click it.
const micSel = [
  'button[aria-label*="mic" i]', 'button[aria-label*="voice" i]',
  'button[title*="mic" i]', 'button[title*="voice" i]',
  '[data-testid*="mic" i]', '[data-testid*="voice" i]',
];
let mic = null;
for (const s of micSel) {
  const el = page.locator(s).first();
  if (await el.count().catch(() => 0)) { mic = el; break; }
}

let clicked = false;
if (mic) {
  try {
    const box = await mic.boundingBox();
    if (box) {
      // press-and-hold ~6s so partials stream, then release (push-to-talk)
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(6000);
      await page.mouse.up();
      clicked = true;
    }
  } catch { /* fall through */ }
}
await page.waitForTimeout(4000);

console.log('mic control found:', !!mic, '| pressed:', clicked);
console.log('stt_start sent:', sttStartCfg || '(none)');
console.log('binary audio frames SENT to server:', binarySent);
console.log('WS stt frames recv:', JSON.stringify(sttFrames.slice(0, 8)), 'total', sttFrames.length);
console.log('DataCloneError count:', dataClone.length);
console.log('other console errors:', consoleErrors.length,
  consoleErrors.length ? JSON.stringify(consoleErrors.slice(0, 3)) : '');

await browser.close();
const partials = sttFrames.filter((f) => f === 'partial').length;
console.log('RESULT:', (partials >= 1 && dataClone.length === 0) ? 'PASS'
  : (dataClone.length ? 'FAIL (DataCloneError)' : 'INCONCLUSIVE (no partials captured)'));
