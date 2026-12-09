/**
 * LIVE check of Phase 1 (one markdown renderer) against the RUNNING dashboard.
 *
 * The claim it settles: the two capture surfaces carried `prose prose-sm
 * dark:prose-invert`, Tailwind Typography classes for a plugin this project
 * does not install, so they matched NOTHING and capture notes rendered with
 * browser defaults. That was established by grepping the built CSS; this
 * measures it against the stylesheet the browser actually loaded, which is
 * the stronger form.
 *
 * Read-only: it writes nothing and creates nothing.
 *
 * Usage:  node test/manual/markdown-view-live-check.mjs [--headed]
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HEADED = process.argv.includes('--headed');
const ORIGIN = (process.argv.find(a => a.startsWith('--origin=')) || '').split('=')[1]
  || 'http://127.0.0.1:3001';

const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

let browser = null;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(String(e)));

  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);

  // Measure both wrappers against the stylesheet the browser really loaded.
  const measured = await page.evaluate(() => {
    const make = (cls) => {
      const host = document.createElement('div');
      host.className = cls;
      host.innerHTML = '<h1>H</h1><table><tbody><tr><td>c</td></tr></tbody></table>';
      document.body.appendChild(host);
      const h1 = host.querySelector('h1');
      const td = host.querySelector('td');
      const out = {
        h1Size: getComputedStyle(h1).fontSize,
        h1Weight: getComputedStyle(h1).fontWeight,
        tdBorder: getComputedStyle(td).borderTopWidth,
        color: getComputedStyle(host).color,
      };
      host.remove();
      return out;
    };
    return {
      old: make('prose prose-sm dark:prose-invert max-w-none'),
      now: make('prose-markdown'),
      bare: make('some-class-that-does-not-exist'),
    };
  });
  console.log('   old classes:', JSON.stringify(measured.old));
  console.log('   prose-markdown:', JSON.stringify(measured.now));

  check('the OLD capture classes styled nothing (identical to no class at all)',
    JSON.stringify(measured.old) === JSON.stringify(measured.bare));
  check('prose-markdown really styles the content',
    JSON.stringify(measured.now) !== JSON.stringify(measured.bare));
  check('prose-markdown gives tables a border, which the old classes did not',
    measured.now.tdBorder !== measured.old.tdBorder,
    `${measured.now.tdBorder} vs ${measured.old.tdBorder}`);

  // Deliberately NOT checked here: that a given page mounts the renderer.
  // The first version asserted `count >= 0`, which cannot fail. Which surfaces
  // use MarkdownView is settled by the unit tests and by the single-source
  // guard, not by whether a panel happened to be open when this ran.

  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(CODE_ROOT, 'test/manual/_markdown-view-live.png') });
} catch (err) {
  check('check completed', false, String(err).slice(0, 300));
} finally {
  if (browser) await browser.close().catch(() => {});
}

console.log(`\n${results.filter(r => r.ok).length}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
