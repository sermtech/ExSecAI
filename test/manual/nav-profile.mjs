/**
 * Profiles IN-APP navigation (SPA route changes), which is what the owner
 * actually experiences: click a sidebar link, wait for the page to settle,
 * measure where the time went.
 *
 * READ-ONLY: navigates and observes. Clicks only sidebar navigation links.
 *
 * For each route it reports:
 *   - click -> DOM settled (no mutation for 400ms): the felt latency
 *   - long tasks (>50ms main-thread blocks) during that window, which are the
 *     jank the user sees as "frozen"
 *   - JS chunks fetched during the navigation, and their transfer + total time
 *   - XHR/fetch calls made, with duration and payload size
 *   - DOM node count after settle: the render cost driver
 *
 * Usage: node test/manual/nav-profile.mjs [--port 3001] [--cold]
 *   --cold  reload the page before each route (measures first-visit cost,
 *           including the lazy route chunk); default is a warm SPA click.
 */
import { chromium } from 'playwright';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const COLD = process.argv.includes('--cold');

const ROUTES = [
  ['Dashboard', '/'],
  ['Tasks', '/tasks'],
  ['Prompts', '/prompts'],
  ['Projects', '/projects'],
  ['Agents', '/agents'],
  ['Skills', '/skills'],
  ['Memory', '/memory'],
  ['Analytics', '/analytics'],
];

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();

// Collect resource + long-task data from inside the page.
await page.addInitScript(() => {
  window.__perf = { longTasks: [], resources: [] };
  try {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) window.__perf.longTasks.push({ start: e.startTime, dur: e.duration });
    }).observe({ entryTypes: ['longtask'] });
  } catch { /* longtask unsupported */ }
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) {
      window.__perf.resources.push({
        name: e.name, start: e.startTime, dur: e.duration,
        size: e.transferSize, type: e.initiatorType,
      });
    }
  }).observe({ entryTypes: ['resource'] });
});

await page.goto(ORIGIN, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4000); // let the first load fully settle

console.log(`mode: ${COLD ? 'COLD (reload per route)' : 'WARM (SPA click)'}\n`);

for (const [label, route] of ROUTES) {
  if (COLD) {
    await page.goto(ORIGIN, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
  }
  // Reset counters right before the navigation.
  await page.evaluate(() => { window.__perf.longTasks = []; window.__perf.resources = []; window.__navStart = performance.now(); });

  const link = page.locator(`nav a[href="${route}"], a[href="${route}"]`).first();
  if (await link.count() === 0) { console.log(`${label}: no sidebar link found, skipping`); continue; }

  await link.click();

  // Settle = no DOM mutation for 400ms (or 15s ceiling).
  const settled = await page.evaluate(async () => {
    const start = window.__navStart;
    return await new Promise(resolve => {
      let timer;
      const done = () => { obs.disconnect(); resolve(performance.now() - start); };
      const obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, 400); });
      obs.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
      timer = setTimeout(done, 400);
      setTimeout(() => { obs.disconnect(); resolve(performance.now() - start); }, 15000);
    });
  });

  const perf = await page.evaluate(() => ({
    longTasks: window.__perf.longTasks,
    resources: window.__perf.resources.filter(r => r.start >= window.__navStart - 50),
    nodes: document.getElementsByTagName('*').length,
  }));

  const blocked = perf.longTasks.reduce((n, t) => n + t.dur, 0);
  const worst = perf.longTasks.slice().sort((a, b) => b.dur - a.dur)[0];
  const js = perf.resources.filter(r => r.name.endsWith('.js') || r.type === 'script');
  const api = perf.resources.filter(r => r.name.includes('/api/'));
  const jsKB = Math.round(js.reduce((n, r) => n + (r.size || 0), 0) / 1024);
  const apiKB = Math.round(api.reduce((n, r) => n + (r.size || 0), 0) / 1024);

  console.log(`${label.padEnd(10)} settled ${String(Math.round(settled)).padStart(5)}ms  |  blocked ${String(Math.round(blocked)).padStart(5)}ms in ${String(perf.longTasks.length).padStart(2)} long tasks (worst ${Math.round(worst?.dur || 0)}ms)  |  ${perf.nodes} DOM nodes`);
  if (js.length) console.log(`           js chunks: ${js.length} (${jsKB} KB)  slowest ${Math.round(Math.max(...js.map(r => r.dur)))}ms`);
  if (api.length) {
    console.log(`           api calls: ${api.length} (${apiKB} KB)`);
    for (const a of api.sort((x, y) => y.dur - x.dur).slice(0, 4)) {
      console.log(`             ${Math.round(a.dur).toString().padStart(5)}ms ${String(Math.round((a.size || 0) / 1024)).padStart(5)} KB  ${a.name.replace(ORIGIN, '')}`);
    }
  }
}

await browser.close();
