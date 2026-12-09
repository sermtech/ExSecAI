/**
 * Throwaway first-load measurement against the running dashboard.
 * Read-only: navigates, reads the Performance API, never writes to the app.
 *
 *   node test/manual/_perf/firstload.mjs [url]
 *
 * Runs four profiles:
 *   baseline            - as the owner sees it today (EventSource live)
 *   no-eventsource      - window.EventSource stubbed to a no-op (isolates first
 *                         load from the six-connection exhaustion bug)
 *   throttled           - 4x CPU + Fast-3G-ish network, EventSource stubbed
 *   throttled-live      - 4x CPU + Fast-3G-ish, EventSource live
 */
import { chromium } from 'playwright';

const URL = process.argv[2] || 'http://127.0.0.1:3001/';

const STUB_ES = `
  class NoopES {
    constructor() { this.readyState = 0; }
    addEventListener() {} removeEventListener() {} close() {}
  }
  NoopES.CONNECTING = 0; NoopES.OPEN = 1; NoopES.CLOSED = 2;
  window.EventSource = NoopES;
`;

const COLLECT = () => {
  const nav = performance.getEntriesByType('navigation')[0];
  const paints = Object.fromEntries(
    performance.getEntriesByType('paint').map((p) => [p.name, Math.round(p.startTime)]),
  );
  const res = performance.getEntriesByType('resource');
  const sum = (arr, f) => arr.reduce((a, r) => a + (f(r) || 0), 0);
  const js = res.filter((r) => r.name.endsWith('.js') || r.name.endsWith('.mjs'));
  const css = res.filter((r) => r.name.endsWith('.css'));
  const api = res.filter((r) => r.name.includes('/api/'));
  const byBytes = [...res]
    .sort((a, b) => (b.transferSize || 0) - (a.transferSize || 0))
    .slice(0, 12)
    .map((r) => ({
      url: r.name.split('/').pop().slice(0, 44),
      transferKB: Math.round((r.transferSize || 0) / 1024),
      ms: Math.round(r.duration),
      start: Math.round(r.startTime),
    }));
  return {
    nav: {
      responseEnd: Math.round(nav.responseEnd),
      domInteractive: Math.round(nav.domInteractive),
      domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
      loadEvent: Math.round(nav.loadEventEnd),
    },
    paints,
    counts: { resources: res.length, js: js.length, css: css.length, api: api.length },
    transferKB: {
      js: Math.round(sum(js, (r) => r.transferSize) / 1024),
      css: Math.round(sum(css, (r) => r.transferSize) / 1024),
      api: Math.round(sum(api, (r) => r.transferSize) / 1024),
      all: Math.round(sum(res, (r) => r.transferSize) / 1024),
    },
    decodedKB: {
      js: Math.round(sum(js, (r) => r.decodedBodySize) / 1024),
      api: Math.round(sum(api, (r) => r.decodedBodySize) / 1024),
    },
    apiCalls: api
      .map((r) => ({
        url: r.name.replace(/^https?:\/\/[^/]+/, ''),
        kb: Math.round((r.transferSize || 0) / 1024),
        ms: Math.round(r.duration),
        start: Math.round(r.startTime),
      }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 12),
    biggest: byBytes,
    longTasks: window.__longTasks || [],
    longTaskTotalMs: Math.round((window.__longTasks || []).reduce((a, t) => a + t.d, 0)),
  };
};

const LONGTASK_OBS = `
  window.__longTasks = [];
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        window.__longTasks.push({ s: Math.round(e.startTime), d: Math.round(e.duration) });
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
`;

async function run(browser, { name, stubES, throttle }) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(LONGTASK_OBS);
  if (stubES) await ctx.addInitScript(STUB_ES);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (throttle) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      // "Fast 3G" as Chrome DevTools defines it
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  const t0 = Date.now();
  await page.goto(URL, { waitUntil: 'load', timeout: 120000 });
  // let the app settle: first paint + initial queries
  await page.waitForTimeout(throttle ? 12000 : 6000);
  const m = await page.evaluate(COLLECT);
  m.profile = name;
  m.wallClockToLoadMs = Date.now() - t0;
  m.pageErrors = errs;
  await ctx.close();
  return m;
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const out = [];
for (const p of [
  { name: 'baseline (EventSource live)', stubES: false, throttle: false },
  { name: 'no-eventsource', stubES: true, throttle: false },
  { name: 'throttled 4xCPU/Fast3G, no-eventsource', stubES: true, throttle: true },
  { name: 'throttled 4xCPU/Fast3G, EventSource live', stubES: false, throttle: true },
]) {
  out.push(await run(browser, p));
}
await browser.close();
console.log(JSON.stringify(out, null, 1));
