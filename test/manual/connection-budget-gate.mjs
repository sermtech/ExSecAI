/**
 * Pass/fail gate for the connection budget. This is the acceptance test for
 * "why does every page take seconds to load".
 *
 * Root cause it guards against (measured 2026-07-28): the app held SIX
 * EventSource connections open at once, and a browser allows exactly six
 * HTTP/1.1 connections per origin. With the pool exhausted, every later request
 * queued -- a route's lazy JS chunk, its API calls, everything. A fetch that
 * curl answers in 46ms timed out past 5000ms from inside the page, and a full
 * load of /tasks once timed out at 30s.
 *
 * Gates:
 *   C1 at most ONE open EventSource per page, so five sockets stay free
 *   C2 a fetch from inside the idle app completes fast (no queuing)
 *   C3 an in-app navigation actually renders the target route quickly
 *
 * C3 is the one the user feels; C1 and C2 are why.
 *
 * Usage: node test/manual/connection-budget-gate.mjs [--port 3001]
 */
import { chromium } from 'playwright';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const MAX_EVENTSOURCES = 1;
const MAX_FETCH_MS = 750;      // curl does this in ~40ms; generous slack
const MAX_NAV_MS = 2500;       // click -> the route's own content on screen

let failures = 0;
function gate(name, ok, detail) {
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

const TRACK = () => {
  window.__conn = { sse: [], ws: [] };
  const ES = window.EventSource;
  window.EventSource = function (url, ...a) {
    const es = new ES(url, ...a);
    window.__conn.sse.push({ url: String(url), es });
    return es;
  };
  window.EventSource.prototype = ES.prototype;
  const WS = window.WebSocket;
  window.WebSocket = function (url, ...a) {
    const ws = new WS(url, ...a);
    window.__conn.ws.push({ url: String(url), ws });
    return ws;
  };
  window.WebSocket.prototype = WS.prototype;
};

const liveConns = (page) => page.evaluate(() => ({
  // readyState 2 === CLOSED for EventSource; 3 === CLOSED for WebSocket.
  sse: window.__conn.sse.filter(x => x.es.readyState !== 2).map(x => x.url.replace(location.origin, '')),
  ws: window.__conn.ws.filter(x => x.ws.readyState === 1).map(x => x.url.replace(location.origin.replace('http', 'ws'), '')),
}));

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});

// --- C1 + C2, on the routes that mount the most streams ---
for (const route of ['/', '/tasks', '/schedule']) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(TRACK);
  try {
    await page.goto(`${ORIGIN}${route}`, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForTimeout(6000);
    const conns = await liveConns(page);
    console.log(`\n${route}`);
    gate('C1 at most one open EventSource', conns.sse.length <= MAX_EVENTSOURCES,
      `${conns.sse.length} open: ${conns.sse.join(' ') || 'none'}${conns.ws.length ? `  (+${conns.ws.length} websockets, exempt from the limit)` : ''}`);

    const fetchMs = await page.evaluate(async () => {
      const t = performance.now();
      const out = await Promise.race([
        fetch('/api/status?probe=' + Math.random()).then(() => 'ok'),
        new Promise(r => setTimeout(() => r('TIMEOUT'), 8000)),
      ]);
      return { out, ms: Math.round(performance.now() - t) };
    });
    gate('C2 an in-app fetch is not queued', fetchMs.out === 'ok' && fetchMs.ms <= MAX_FETCH_MS,
      `${fetchMs.out} in ${fetchMs.ms}ms (curl: ~40ms)`);
  } catch (err) {
    gate(`${route} loads at all`, false, err.message.split('\n')[0]);
  } finally {
    await context.close();
  }
}

// --- C3: the felt symptom. Click a nav link, wait for that route's OWN content ---
{
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(TRACK);
  console.log('\nin-app navigation (click, then wait for the route to render)');
  try {
    await page.goto(ORIGIN, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForTimeout(6000);

    // Each route names a string that appears ONLY once that route has rendered,
    // so this cannot pass on a skeleton or on the previous page still showing.
    // The marker must be text that page ACTUALLY renders. '/agents' renders the
    // heading "Agent Roster", not "Agents" -- an earlier version of this gate
    // used "Agents" and reported the page as never rendering when it was in
    // fact painting in 171ms. A gate that lies costs more than no gate.
    for (const [route, marker] of [['/prompts', 'Prompt Library'], ['/skills', 'Skills'], ['/agents', 'Agent Roster']]) {
      const t0 = Date.now();
      await page.locator(`a[href="${route}"]`).first().click();
      let ok = false;
      while (Date.now() - t0 < 12000) {
        const seen = await page.evaluate((m) => {
          const main = document.querySelector('main');
          return !!main && main.innerText.includes(m);
        }, marker);
        if (seen) { ok = true; break; }
        await page.waitForTimeout(100);
      }
      const ms = Date.now() - t0;
      gate(`C3 ${route} renders promptly`, ok && ms <= MAX_NAV_MS,
        ok ? `${ms}ms` : `NEVER rendered "${marker}" within 12s (url is ${page.url().replace(ORIGIN, '')})`);
      await page.goto(ORIGIN, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(3000);
    }
  } catch (err) {
    gate('navigation probe ran', false, err.message.split('\n')[0]);
  } finally {
    await context.close();
  }
}

await browser.close();
console.log(`\n${failures === 0 ? 'ALL GATES PASS' : failures + ' GATE FAILURES'}`);
process.exit(failures === 0 ? 0 : 1);
