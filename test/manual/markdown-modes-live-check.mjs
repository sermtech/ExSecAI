/**
 * LIVE check of Phase 2 (one markdown editor) against the RUNNING dashboard.
 *
 * Two modes, Preview and Source, and a choice that is remembered per surface.
 * A side-by-side Split was built and removed on 2026-08-13 -- it was never
 * asked for -- so this also pins that it is gone.
 *
 * Touches the REAL data root, so per the 2026-07-27 data-loss record it
 * creates ONE uniquely-named file under TMP/ and deletes it in a finally
 * block. It never opens a file it did not create.
 *
 * Usage:  node test/manual/markdown-modes-live-check.mjs [--headed]
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HEADED = process.argv.includes('--headed');
const ORIGIN = (process.argv.find(a => a.startsWith('--origin=')) || '').split('=')[1]
  || 'http://127.0.0.1:3001';

const REL = `TMP/_md-modes-${Date.now().toString(36)}.md`;
const MARKER = 'ModesCheckHeading';
const BODY = `# ${MARKER}\n\nSome body prose.\n\n- [x] a task\n- [ ] another\n\n| a | b |\n| - | - |\n| 1 | 2 |\n`;

const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

const api = (p, init) => fetch(`${ORIGIN}${p}`, init);

let browser = null;
let created = false;
try {
  check('dashboard is answering', (await api('/api/status')).ok, ORIGIN);

  const mk = await (await api('/api/files/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: REL, type: 'file', content: BODY }),
  })).json();
  created = mk.ok === true;
  check('throwaway file created under TMP/', created, REL);
  if (!created) throw new Error('no fixture');

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(String(e)));

  const open = async () => {
    await page.goto(`${ORIGIN}/files?path=${encodeURIComponent(REL)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3500);
  };
  await open();

  const btn = (name) => page.getByRole('button', { name }).first();
  const monacoAlive = () => page.evaluate(() => !!window.monaco?.editor?.getEditors?.().length);
  const renderedHeadings = () => page.evaluate(
    (m) => Array.from(document.querySelectorAll('.prose-markdown h1')).filter(h => h.textContent?.includes(m)).length,
    MARKER,
  );

  check('two modes are offered, and Split is not one of them',
    (await btn(/^Preview$/).count()) > 0
    && (await btn(/^Source$/).count()) > 0
    && (await page.getByRole('button', { name: /split/i }).count()) === 0);

  check('opens in Preview with the document rendered', (await renderedHeadings()) === 1);

  await btn(/^Source$/).click();
  await page.waitForFunction(() => !!window.monaco?.editor?.getEditors?.().length, null, { timeout: 30000 });
  await page.waitForTimeout(1000);
  check('Source shows the editor', await monacoAlive());
  check('Source stops rendering the preview', (await renderedHeadings()) === 0);

  // --- mode is remembered ---
  await page.waitForTimeout(2600);   // let the auto-save settle before reloading
  await open();
  check('the chosen mode survives a reload', await monacoAlive());

  // --- and Preview puts it back ---
  await btn(/^Preview$/).click();
  await page.waitForTimeout(800);
  check('Preview returns to the rendered document', (await renderedHeadings()) === 1);
  check('Preview drops the editor', !(await monacoAlive()));

  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(CODE_ROOT, 'test/manual/_markdown-modes-live.png') });
} catch (err) {
  check('check completed', false, String(err).slice(0, 300));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (created) {
    const del = await api(`/api/files?path=${encodeURIComponent(REL)}`, { method: 'DELETE' })
      .then(r => r.ok).catch(() => false);
    console.log(`\n  cleanup: ${del ? 'removed' : 'FAILED TO REMOVE'} ${REL}`);
    if (!del) { console.log('  DELETE THIS FILE BY HAND.'); failed++; }
  }
}

console.log(`\n${results.filter(r => r.ok).length}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
