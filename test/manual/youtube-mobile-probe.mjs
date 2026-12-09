/**
 * Pins down why the YouTube page's own content column is ~521px wide inside a
 * 390px phone viewport, and why the overhang is CLIPPED (unreachable) rather
 * than scrollable. Applies candidate fixes live and re-measures.
 *
 * Read-only with respect to the owner's data; styles are mutated in a throwaway tab.
 */
import { chromium, devices } from 'playwright';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const context = await browser.newContext({ ...devices['iPhone 13'], hasTouch: true });
const page = await context.newPage();
await page.goto(`${ORIGIN}/youtube`, { waitUntil: 'commit', timeout: 20000 });
await page.waitForTimeout(2800);

const info = await page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  // The PAGE aside, not the app shell sidebar: the one inside the routed content.
  const aside = Array.from(document.querySelectorAll('aside'))
    .find(a => String(a.className).includes('lg:sticky'));
  if (!aside) return { error: 'page aside not found' };
  const grid = aside.parentElement;
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), width: Math.round(r.width), right: Math.round(r.right) }; };

  // Walk up and record every ancestor's width and clipping, to find who clips.
  const chain = [];
  let el = aside;
  while (el && el !== document.documentElement) {
    const s = getComputedStyle(el);
    chain.push({
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || '').slice(0, 70),
      ...rect(el),
      overflowX: s.overflowX,
      display: s.display,
      cols: s.gridTemplateColumns.slice(0, 40),
      minWidth: s.minWidth,
    });
    el = el.parentElement;
  }

  // Min-content width of each direct child of the PAGE aside: the real driver.
  const drivers = [];
  for (const child of aside.children) {
    const prev = child.style.width;
    child.style.width = 'min-content';
    drivers.push({
      w: Math.round(child.getBoundingClientRect().width),
      cls: String(child.className).slice(0, 60),
      text: (child.textContent || '').trim().slice(0, 45),
    });
    child.style.width = prev;
  }
  drivers.sort((a, b) => b.w - a.w);

  return { vw, aside: rect(aside), grid: rect(grid), gridCols: getComputedStyle(grid).gridTemplateColumns, chain, drivers };
});

console.log('viewport', info.vw);
console.log('page aside', info.aside, '  grid', info.grid, '  grid-template-columns:', info.gridCols);
console.log('\nancestor chain (who is too wide, and who clips):');
for (const c of info.chain) {
  console.log(`  <${c.tag}> w=${c.width} left=${c.left} right=${c.right} overflowX=${c.overflowX} display=${c.display} minW=${c.minWidth}`);
  console.log(`        class="${c.cls}"`);
}
console.log('\npage aside children by min-content width:');
for (const d of info.drivers) console.log(`  ${d.w}px  "${d.text}"  class="${d.cls}"`);

// Candidate fix: min-width:0 on the grid items of the PAGE grid.
const fixed = await page.evaluate(() => {
  const aside = Array.from(document.querySelectorAll('aside')).find(a => String(a.className).includes('lg:sticky'));
  const grid = aside.parentElement;
  for (const child of grid.children) child.style.minWidth = '0';
  const r = aside.getBoundingClientRect();
  const main = grid.querySelector('main');
  return {
    aside: Math.round(r.width),
    main: main ? Math.round(main.getBoundingClientRect().width) : -1,
    docOverflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth,
  };
});
console.log('\nwith min-width:0 on the page grid items -> aside', fixed.aside, 'main', fixed.main, 'docOverflow', fixed.docOverflow);

await page.screenshot({ path: 'docs/mockups/mobile-audit-2026-07-28/youtube-after-minw0.png' });
await browser.close();
