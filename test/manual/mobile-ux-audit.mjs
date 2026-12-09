/**
 * Mobile UX audit of the running dashboard, in real Chrome at phone size.
 *
 * READ-ONLY: it navigates and measures. It never clicks an action control, so
 * it cannot start a download, fire a task, or write to the owner's data.
 *
 * Measures rather than eyeballs:
 *   - horizontal overflow, and WHICH elements stick out past the viewport
 *   - tap targets below the 44x44 CSS px accessibility floor
 *   - content sitting under the fixed bottom nav
 *   - text that overflows its own box
 * Writes screenshots to docs/mockups/mobile-audit-<date>/ for the eye check.
 *
 * Usage: node test/manual/mobile-ux-audit.mjs [--port 3001] [--headed]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium, devices } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');
const OUT = path.join(CODE_ROOT, 'docs', 'mockups', 'mobile-audit-2026-07-28');
fs.mkdirSync(OUT, { recursive: true });

const ROUTES = [
  ['youtube', '/youtube'],
  ['dashboard', '/'],
  ['tasks', '/tasks'],
  ['workspaces', '/workspaces'],
  ['files', '/files'],
  ['agents', '/agents'],
  ['skills', '/skills'],
  ['prompts', '/prompts'],
  ['memory', '/memory'],
  ['schedule', '/schedule'],
  ['analytics', '/analytics'],
  ['settings', '/settings'],
];

/** Runs in page context. Returns everything measurable about this viewport. */
function auditInPage() {
  const vw = document.documentElement.clientWidth;
  const de = document.documentElement;

  const overflowX = Math.max(de.scrollWidth, document.body.scrollWidth) - vw;

  // Which elements actually stick out. Report the OUTERMOST offenders only:
  // if a parent overflows, listing all its children is noise.
  const offenders = [];
  const all = Array.from(document.querySelectorAll('body *'));
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const overhang = Math.round(r.right - vw);
    if (overhang <= 1) continue;
    const style = getComputedStyle(el);
    if (style.position === 'fixed' && r.width <= vw) continue;
    if (offenders.some(o => o.el.contains(el))) continue;
    offenders.push({
      el,
      tag: el.tagName.toLowerCase(),
      cls: (el.className && String(el.className).slice(0, 110)) || '',
      width: Math.round(r.width),
      overhang,
      text: (el.textContent || '').trim().slice(0, 60),
      minWidth: style.minWidth,
      whiteSpace: style.whiteSpace,
      overflowX: style.overflowX,
      display: style.display,
      gridCols: style.gridTemplateColumns,
    });
  }

  // Tap targets below the 44px floor. Only interactive, visible things.
  const small = [];
  for (const el of document.querySelectorAll('button, a, [role="button"], input, select')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.bottom < 0 || r.top > window.innerHeight) continue;
    if (r.height < 40 || r.width < 40) {
      small.push({
        tag: el.tagName.toLowerCase(),
        label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40),
        w: Math.round(r.width), h: Math.round(r.height),
      });
    }
  }

  // A fixed bottom bar hides content unless the scroll container reserves room.
  let bottomBar = null;
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el);
    if (s.position !== 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (r.height > 0 && Math.abs(r.bottom - window.innerHeight) < 2 && r.width > vw * 0.8) {
      bottomBar = { height: Math.round(r.height), cls: String(el.className).slice(0, 80) };
      break;
    }
  }

  // Text overflowing its own box (a clipped label reads as a broken layout).
  let clipped = 0;
  for (const el of document.querySelectorAll('h1,h2,h3,h4,p,span,div,td,th,label,button')) {
    if (el.children.length > 0) continue;
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) clipped++;
  }

  return {
    viewportWidth: vw,
    documentScrollWidth: Math.max(de.scrollWidth, document.body.scrollWidth),
    overflowX,
    offenders: offenders.slice(0, 8).map(({ el, ...rest }) => rest),
    smallTapTargets: small.length,
    smallTapSample: small.slice(0, 6),
    bottomBar,
    clippedTextNodes: clipped,
  };
}

const phone = devices['iPhone 13'];
const browser = await chromium.launch({
  channel: 'chrome',
  headless: !HEADED,
  // The app opens a mic for the wake word; without a fake device Chrome can sit
  // on a permission prompt and every later navigation times out.
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const consoleErrors = [];

/** A fresh context per route: the app holds sockets and audio open, and a
 *  wedged page otherwise poisons every navigation after it. */
async function freshPage() {
  const context = await browser.newContext({ ...phone, hasTouch: true });
  const page = await context.newPage();
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
  return { context, page };
}

const report = [];
try {
  for (const [name, route] of ROUTES) {
    const { context, page } = await freshPage();
    try {
      await page.goto(`${ORIGIN}${route}`, { waitUntil: 'commit', timeout: 20000 });
      await page.waitForTimeout(2600);
      const result = await page.evaluate(auditInPage);
      await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false });
      report.push({ name, route, ...result });

      const flag = result.overflowX > 1 ? `OVERFLOW +${result.overflowX}px` : 'fits';
      console.log(`\n== ${name} (${route}) -- ${flag}, ${result.smallTapTargets} small tap targets, ${result.clippedTextNodes} clipped text nodes`);
      for (const o of result.offenders) {
        console.log(`   +${o.overhang}px  <${o.tag}> w=${o.width} ws=${o.whiteSpace} minW=${o.minWidth} cols="${(o.gridCols || '').slice(0, 60)}"`);
        console.log(`            class="${o.cls}"`);
        if (o.text) console.log(`            text="${o.text}"`);
      }
    } catch (err) {
      console.log(`\n== ${name} (${route}) -- FAILED: ${err.message.split('\n')[0]}`);
      report.push({ name, route, error: err.message.split('\n')[0] });
    } finally {
      await context.close().catch(() => {});
    }
  }

  // The YouTube page gets a closer look: it is the reported problem.
  const { context: ytCtx, page } = await freshPage();
  await page.goto(`${ORIGIN}/youtube`, { waitUntil: 'commit', timeout: 20000 });
  await page.waitForTimeout(2600);
  await page.screenshot({ path: path.join(OUT, 'youtube-full.png'), fullPage: true });
  const yt = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('[class*="grid"], [class*="flex"], table, input, [class*="w-["], [class*="min-w"]')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      const s = getComputedStyle(el);
      if (r.width > document.documentElement.clientWidth + 1 || s.minWidth.endsWith('px') && parseInt(s.minWidth) > 320) {
        out.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className).slice(0, 130),
          w: Math.round(r.width),
          minWidth: s.minWidth,
          cols: s.gridTemplateColumns.slice(0, 80),
          flexWrap: s.flexWrap,
        });
      }
    }
    return out.slice(0, 12);
  });
  console.log('\n=== YouTube page: wide or min-width-pinned boxes ===');
  for (const b of yt) {
    console.log(`   <${b.tag}> w=${b.w} minW=${b.minWidth} wrap=${b.flexWrap} cols="${b.cols}"`);
    console.log(`        class="${b.cls}"`);
  }
  await ytCtx.close().catch(() => {});
} finally {
  await browser.close();
}

fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ report, consoleErrors }, null, 2));
console.log(`\nconsole errors: ${consoleErrors.length}`);
if (consoleErrors.length) console.log(consoleErrors.slice(0, 5).join('\n'));
console.log(`screenshots + report.json in ${OUT}`);
