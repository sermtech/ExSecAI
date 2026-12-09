/**
 * Finds the ACTUAL cause of the mobile horizontal overflow by applying candidate
 * fixes in the live page and re-measuring, instead of reasoning from CSS.
 *
 * READ-ONLY with respect to the owner's data: it only mutates styles in a
 * throwaway browser tab. Nothing is written to disk or to the server.
 *
 * Usage: node test/manual/mobile-overflow-probe.mjs [--port 3001]
 */
import { chromium, devices } from 'playwright';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});

async function open(route) {
  const context = await browser.newContext({ ...devices['iPhone 13'], hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}${route}`, { waitUntil: 'commit', timeout: 20000 });
  await page.waitForTimeout(2600);
  return { context, page };
}

const overflow = (page) => page.evaluate(() =>
  Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth);

console.log('=== 1. Which element forces the document wider than the phone? ===');
{
  const { context, page } = await open('/');
  console.log('dashboard overflow, untouched:', await overflow(page), 'px');

  // Candidate: the header cluster (clock + heartbeat + Fast/Phoenix toggles).
  const afterHeader = await page.evaluate(() => {
    const cluster = document.querySelector('header .flex.items-center.gap-4, header [class*="gap-4"][class*="md:gap-6"]')
      || Array.from(document.querySelectorAll('div')).find(d => d.className && String(d.className).includes('gap-4 md:gap-6'));
    if (!cluster) return 'cluster not found';
    cluster.style.display = 'none';
    return Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth;
  });
  console.log('dashboard overflow with the header cluster hidden:', afterHeader, 'px');

  // What inside the cluster is the widest single child?
  const parts = await page.evaluate(() => {
    const cluster = Array.from(document.querySelectorAll('div')).find(d => d.className && String(d.className).includes('gap-4 md:gap-6'));
    if (!cluster) return [];
    cluster.style.display = '';
    return Array.from(cluster.children).map(c => ({
      tag: c.tagName.toLowerCase(),
      cls: String(c.className).slice(0, 70),
      w: Math.round(c.getBoundingClientRect().width),
      text: (c.textContent || '').trim().slice(0, 40),
    }));
  });
  for (const p of parts) console.log(`   child w=${p.w} <${p.tag}> "${p.text}"  class="${p.cls}"`);
  await context.close();
}

console.log('\n=== 2. The YouTube page: what pins the column at ~521px? ===');
{
  const { context, page } = await open('/youtube');
  console.log('youtube overflow, untouched:', await overflow(page), 'px');

  const before = await page.evaluate(() => {
    const a = document.querySelector('aside');
    return { aside: Math.round(a.getBoundingClientRect().width), grid: Math.round(a.parentElement.getBoundingClientRect().width) };
  });
  console.log('aside width:', before.aside, ' grid width:', before.grid, ' viewport: 390');

  // Probe A: give the grid items min-width:0 (the standard grid/flex fix).
  const probeA = await page.evaluate(() => {
    const a = document.querySelector('aside');
    const grid = a.parentElement;
    for (const child of grid.children) child.style.minWidth = '0';
    return {
      aside: Math.round(a.getBoundingClientRect().width),
      overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth,
    };
  });
  console.log('probe A (min-width:0 on grid items) -> aside', probeA.aside, 'overflow', probeA.overflow);

  // Probe B: on top of A, let the two save buttons wrap.
  const probeB = await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll('aside div')).find(d => String(d.className).includes('flex gap-2 mt-2'));
    if (row) row.style.flexWrap = 'wrap';
    const a = document.querySelector('aside');
    return {
      aside: Math.round(a.getBoundingClientRect().width),
      overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth,
      found: !!row,
    };
  });
  console.log('probe B (+ wrap the save buttons) -> aside', probeB.aside, 'overflow', probeB.overflow, 'rowFound', probeB.found);

  // What is the min-content width of each direct child of the aside? That names
  // the true driver rather than inferring it.
  const drivers = await page.evaluate(() => {
    const a = document.querySelector('aside');
    const out = [];
    for (const child of a.children) {
      const prev = child.style.width;
      child.style.width = 'min-content';
      const w = Math.round(child.getBoundingClientRect().width);
      child.style.width = prev;
      out.push({ w, cls: String(child.className).slice(0, 60), text: (child.textContent || '').trim().slice(0, 45) });
    }
    return out.sort((x, y) => y.w - x.w);
  });
  console.log('   aside children by min-content width:');
  for (const d of drivers) console.log(`      min-content ${d.w}px  "${d.text}"  class="${d.cls}"`);

  await context.close();
}

console.log('\n=== 3. Does the bottom nav overflow on its own, or inherit it? ===');
{
  const { context, page } = await open('/');
  const res = await page.evaluate(() => {
    const nav = Array.from(document.querySelectorAll('div')).find(d => String(d.className).includes('fixed bottom-0'));
    const before = nav ? Math.round(nav.getBoundingClientRect().width) : -1;
    const cluster = Array.from(document.querySelectorAll('div')).find(d => d.className && String(d.className).includes('gap-4 md:gap-6'));
    if (cluster) cluster.style.display = 'none';
    return { before, after: nav ? Math.round(nav.getBoundingClientRect().width) : -1 };
  });
  console.log(`bottom nav width: ${res.before}px with the overflow, ${res.after}px once the header cluster is hidden (viewport 390)`);
  await context.close();
}

await browser.close();
