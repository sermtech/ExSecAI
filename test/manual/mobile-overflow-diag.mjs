/**
 * Diagnostic companion to mobile-layout-gate.mjs -- prints WHICH element is
 * clipped out of reach, with enough identity (tag, classes, ancestor chain,
 * text) to find it in the source. Read-only; changes nothing.
 *
 * Usage: node test/manual/mobile-overflow-diag.mjs [/route ...] [--port 3001]
 */
import { chromium, devices } from 'playwright';

const argv = process.argv.slice(2);
const portArg = argv.indexOf('--port');
const PORT = portArg > -1 ? Number(argv[portArg + 1]) : 3001;
const routes = argv.filter(a => a.startsWith('/'));
const ROUTES = routes.length ? routes : ['/memory', '/settings', '/schedule', '/analytics', '/prompts', '/files'];
const ORIGIN = `http://127.0.0.1:${PORT}`;

function describe() {
  const vw = document.documentElement.clientWidth;
  const out = [];
  const seen = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right <= vw + 1) continue;
    let anc = el.parentElement, clipper = null, clipperCls = '';
    while (anc) {
      const ox = getComputedStyle(anc).overflowX;
      if (ox === 'clip' || ox === 'hidden') {
        const ar = anc.getBoundingClientRect();
        if (r.right > ar.right + 1) {
          clipper = Math.round(r.right - ar.right);
          clipperCls = anc.tagName.toLowerCase() + '.' + String(anc.className).slice(0, 50);
        }
        break;
      }
      anc = anc.parentElement;
    }
    if (clipper && !seen.some(s => s.contains(el))) {
      seen.push(el);
      const chain = [];
      let p = el.parentElement;
      for (let i = 0; i < 5 && p; i++) {
        chain.push(p.tagName.toLowerCase() + '[' + String(p.className).slice(0, 45) + ']');
        p = p.parentElement;
      }
      out.push({
        tag: el.tagName.toLowerCase(),
        cls: String(el.className).slice(0, 120),
        lostPx: clipper,
        width: Math.round(r.width),
        left: Math.round(r.left),
        clipper: clipperCls,
        text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 90),
        html: el.outerHTML.slice(0, 200),
        chain,
      });
    }
  }
  return { vw, out };
}

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
for (const route of ROUTES) {
  const context = await browser.newContext({ ...devices['iPhone 13'], hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}${route}`, { waitUntil: 'commit', timeout: 20000 });
  await page.waitForTimeout(2600);
  const { vw, out } = await page.evaluate(describe);
  console.log(`\n===== ${route} (viewport ${vw}) -- ${out.length} clipped =====`);
  for (const o of out) {
    console.log(`\n  <${o.tag}> loses ${o.lostPx}px  (width ${o.width}, left ${o.left})`);
    console.log(`    class : ${o.cls}`);
    console.log(`    clipper: ${o.clipper}`);
    console.log(`    text  : ${o.text}`);
    console.log(`    html  : ${o.html.replace(/\n/g, ' ')}`);
    console.log(`    chain : ${o.chain.join(' < ')}`);
  }
  await context.close();
}
await browser.close();
