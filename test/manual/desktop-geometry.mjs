/**
 * Desktop regression check for compact-only ergonomics work: dumps the bounding
 * box of every interactive control on a route at 1280x900 plus a screenshot, so
 * a before/after run can be diffed byte-for-byte. Reasoning about whether an
 * `lg:` variant really restores the old rendering is not evidence; this is.
 *
 * Usage: node test/manual/desktop-geometry.mjs <tag> /route [/route ...]
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const tag = process.argv[2];
const routes = process.argv.slice(3).filter(a => a.startsWith('/'));
if (!tag || !routes.length) { console.error('usage: <tag> /route ...'); process.exit(1); }

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const out = {};
for (const route of routes) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:3001${route}`, { waitUntil: 'commit', timeout: 20000 });
  await page.waitForTimeout(2600);
  out[route] = await page.evaluate(() => Array.from(
    document.querySelectorAll('button,a,[role="button"],input,select'))
    .map(el => {
      const r = el.getBoundingClientRect();
      return [el.tagName.toLowerCase(), (el.textContent || '').trim().slice(0, 18),
        Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)].join('|');
    }));
  const name = route === '/' ? 'home' : route.replace(/\//g, '_').slice(1);
  await page.screenshot({ path: `TMP/desktop-${tag}-${name}.png` });
  await ctx.close();
}
await browser.close();
writeFileSync(`TMP/desktop-${tag}.json`, JSON.stringify(out, null, 1));
console.log(`TMP/desktop-${tag}.json`);
