/**
 * Pass/fail gate for FIRST-LOAD cost. Guards the two defects measured on
 * 2026-07-28, both of which were invisible on localhost and brutal over a real
 * network (Fast-3G first contentful paint: 37.9 SECONDS).
 *
 * B1 responses are compressed. The server mounted express.static with no
 *    compression middleware at all, so the 2151 KB entry chunk went out as
 *    2,206,360 raw bytes. Verified by header inspection, not inference.
 * B2 the Excalidraw vendor chunk is NOT on the critical path. It is 4732 KB and
 *    was `modulepreload`ed by index.html on EVERY first load, because the
 *    manualChunk became a catch-all (478 of its 586 modules are not Excalidraw)
 *    and the entry needed three symbols from it -- one being Vite's own
 *    __vitePreload helper -- which makes the whole pile a static dependency.
 * B3 the home page's JS transfer stays under budget.
 *
 * Timing is REPORTED, not gated: single-sample paint numbers are too noisy to
 * fail a build on. Bytes are deterministic, so bytes are what is gated.
 *
 * Usage: node test/manual/first-load-budget-gate.mjs [--port 3001] [--throttle]
 *   --throttle  also measure under Fast-3G + 4x CPU (slow: adds ~1 min)
 */
import { chromium } from 'playwright';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const THROTTLE = process.argv.includes('--throttle');

// Budget: the measured fix-B critical path was 2497 KB raw. 3000 KB leaves room
// for ordinary growth while still failing hard if a 4.7 MB vendor chunk returns.
const MAX_CRITICAL_JS_KB = 3000;

let failures = 0;
function gate(name, ok, detail) {
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});

async function loadHome({ throttle = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  if (throttle) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8, latency: 150,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  const encodings = new Map();
  page.on('response', r => {
    const enc = r.headers()['content-encoding'];
    if (r.url().endsWith('.js') || r.url().includes('/api/prompts')) {
      encodings.set(r.url().split('/').pop().slice(0, 40), enc || '(none)');
    }
  });
  await page.goto(ORIGIN, { waitUntil: 'domcontentloaded', timeout: throttle ? 120000 : 30000 });
  await page.waitForTimeout(throttle ? 20000 : 6000);

  const m = await page.evaluate(() => {
    const res = performance.getEntriesByType('resource');
    const js = res.filter(r => r.name.endsWith('.js'));
    const paint = performance.getEntriesByType('paint').find(p => p.name === 'first-contentful-paint');
    return {
      fcp: paint ? Math.round(paint.startTime) : null,
      jsFiles: js.length,
      jsKB: Math.round(js.reduce((n, r) => n + (r.transferSize || 0), 0) / 1024),
      decodedKB: Math.round(js.reduce((n, r) => n + (r.decodedBodySize || 0), 0) / 1024),
      excalidraw: js.filter(r => r.name.includes('vendor-excalidraw')).map(r => Math.round(r.transferSize / 1024)),
      totalKB: Math.round(res.reduce((n, r) => n + (r.transferSize || 0), 0) / 1024),
    };
  });
  await context.close();
  return { ...m, encodings };
}

console.log('home page, unthrottled');
const home = await loadHome();
console.log(`  first contentful paint ${home.fcp}ms | ${home.jsFiles} js files | js ${home.jsKB} KB transferred (${home.decodedKB} KB decoded) | all resources ${home.totalKB} KB`);

// B1 -- compression. transferSize == decodedBodySize means nothing was compressed.
const anyEncoded = [...home.encodings.values()].some(v => v === 'gzip' || v === 'br');
gate('B1 responses are compressed', anyEncoded,
  anyEncoded ? [...home.encodings.entries()].slice(0, 3).map(([k, v]) => `${k}:${v}`).join(' ')
    : `no Content-Encoding on any JS or /api/prompts; js decoded ${home.decodedKB} KB vs transferred ${home.jsKB} KB`);

// B2 -- the 4.7 MB vendor chunk must not be fetched to render the home page.
gate('B2 Excalidraw is off the critical path', home.excalidraw.length === 0,
  home.excalidraw.length ? `fetched ${home.excalidraw.join('+')} KB on the home page` : 'not requested');

// B3 -- byte budget for the critical path.
gate(`B3 home JS transfer under ${MAX_CRITICAL_JS_KB} KB`, home.jsKB <= MAX_CRITICAL_JS_KB, `${home.jsKB} KB`);

if (THROTTLE) {
  console.log('\nhome page, Fast-3G + 4x CPU (reported, not gated)');
  const slow = await loadHome({ throttle: true });
  console.log(`  first contentful paint ${slow.fcp}ms | js ${slow.jsKB} KB | all resources ${slow.totalKB} KB`);
}

await browser.close();
console.log(`\n${failures === 0 ? 'ALL GATES PASS' : failures + ' GATE FAILURES'}`);
process.exit(failures === 0 ? 0 : 1);
