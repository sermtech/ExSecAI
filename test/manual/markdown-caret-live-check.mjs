/**
 * LIVE check of the /files markdown caret fix against the RUNNING dashboard.
 *
 * Unlike markdown-caret-repro.mjs (which boots its own server on a throwaway
 * data root), this one talks to the dashboard the user actually restarted, so
 * it proves the shipped bundle is the fixed one. It therefore touches the REAL
 * data root, and the rule from the 2026-07-27 data-loss record applies: it
 * writes ONE file, under TMP/, with a unique name, and deletes it in a finally
 * block whatever happens. It never opens or types into a file it did not
 * create.
 *
 * Usage:  node test/manual/markdown-caret-live-check.mjs [--headed] [--origin=http://127.0.0.1:3001]
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HEADED = process.argv.includes('--headed');
const ORIGIN = (process.argv.find(a => a.startsWith('--origin=')) || '').split('=')[1]
  || 'http://127.0.0.1:3001';

const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
const REL = `TMP/_caret-live-check-${stamp}.md`;

const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

// Big enough that the render round trip used to lose the race with typing.
const BODY = Array.from({ length: 1600 }, (_, i) =>
  i % 8 === 0 ? `## Section ${i}` : `Line ${i} with **bold**, \`code\`, [a link](x) and enough prose to be realistic.`,
).join('\n');

const api = (p, init) => fetch(`${ORIGIN}${p}`, init);

let browser = null;
let created = false;
try {
  const status = await api('/api/status');
  check('dashboard is answering', status.ok, `${ORIGIN} -> ${status.status}`);

  const mk = await (await api('/api/files/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: REL, type: 'file', content: BODY }),
  })).json();
  created = mk.ok === true;
  check('throwaway file created under TMP/', created, REL);
  if (!created) throw new Error('cannot proceed without the fixture');

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(String(e)));

  await page.goto(`${ORIGIN}/files?path=${encodeURIComponent(REL)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);

  const editBtn = page.getByRole('button', { name: /^Source$/ }).first();
  const gotEdit = await editBtn.waitFor({ timeout: 25000 }).then(() => true).catch(() => false);
  check('the markdown surface offers Source', gotEdit);
  if (!gotEdit) throw new Error('never reached the editor');
  await editBtn.click();

  const monacoUp = await page.waitForFunction(
    () => !!window.monaco?.editor?.getEditors?.().length, null, { timeout: 30000 },
  ).then(() => true).catch(() => false);
  check('Monaco is reachable', monacoUp);
  if (!monacoUp) throw new Error('no Monaco instance');

  // L2: the preview node stays, its rendered markdown does not.
  const previewWhileEditing = await page.evaluate(() => {
    const pane = document.querySelector('.prose-markdown');
    return { present: !!pane, headings: pane ? pane.querySelectorAll('h1,h2,h3,p').length : -1 };
  });
  check('L2: preview renders nothing while editing',
    previewWhileEditing.headings === 0,
    `node ${previewWhileEditing.present ? 'kept' : 'gone'}, ${previewWhileEditing.headings} rendered elements`);

  // Sampler: attribute every caret move to the keystrokes in that window.
  await page.evaluate(() => {
    const ed = window.monaco.editor.getEditors()[0];
    window.__c = { jumps: [], typed: 0 };
    ed.onDidChangeModelContent(() => { window.__c.typed++; });
    let last = null;
    window.__cTimer = setInterval(() => {
      const p = ed.getPosition(); if (!p) return;
      const now = { line: p.lineNumber, col: p.column, typed: window.__c.typed };
      if (last) {
        const d = now.typed - last.typed;
        if (now.line !== last.line || now.col - last.col !== d) {
          window.__c.jumps.push({ from: `${last.line}:${last.col}`, to: `${now.line}:${now.col}`, typedBetween: d });
        }
      }
      last = now;
    }, 200);
  });

  const armAt = async (line, col) => {
    await page.evaluate(([l, c]) => {
      const ed = window.monaco.editor.getEditors()[0];
      ed.focus(); ed.setPosition({ lineNumber: l, column: c });
    }, [line, col]);
    await page.waitForTimeout(700);
    await page.evaluate(() => { window.__c.jumps.length = 0; });
  };

  // Latency: how long until a character is really in the model.
  await armAt(400, 10);
  const lat = [];
  for (let i = 0; i < 25; i++) {
    const t = Date.now();
    await page.keyboard.type('q', { delay: 0 });
    await page.waitForFunction(n => window.__c.typed >= n, i + 1, { timeout: 15000 }).catch(() => {});
    lat.push(Date.now() - t);
    await page.waitForTimeout(60);
  }
  lat.sort((a, b) => a - b);
  const median = lat[Math.floor(lat.length / 2)];
  console.log(`    keystroke latency: median ${median}ms, worst ${lat[lat.length - 1]}ms`);
  check('responsive on a 110 KB file (median under 80ms)', median < 80,
    `median ${median}ms, worst ${lat[lat.length - 1]}ms`);

  // Normal typing across several auto-save cycles.
  await armAt(400, 10);
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    for (let i = 0; i < 4; i++) { await page.keyboard.type('x', { delay: 0 }); await page.waitForTimeout(120); }
    await page.waitForTimeout(2800);
  }
  const normal = await page.evaluate(() => window.__c.jumps.slice());
  for (const j of normal.slice(0, 6)) console.log(`    JUMP ${j.from} -> ${j.to} (typed ${j.typedBetween})`);
  check('caret stable through normal typing + auto-saves', normal.length === 0,
    `${normal.length} unexplained move(s)`);

  // Faster than any plausible round trip -- the case that used to jump.
  await armAt(500, 10);
  for (let i = 0; i < 60; i++) await page.keyboard.type('f', { delay: 0 });
  await page.waitForTimeout(2500);
  const fast = await page.evaluate(() => window.__c.jumps.slice());
  for (const j of fast.slice(0, 6)) console.log(`    JUMP ${j.from} -> ${j.to} (typed ${j.typedBetween})`);
  check('caret stable when typing outruns the round trip', fast.length === 0,
    `${fast.length} unexplained move(s)`);

  // Saving still works -- a fix that protects the caret by not saving is no fix.
  const onDisk = await (await api(`/api/files/content?path=${encodeURIComponent(REL)}`)).json();
  check('auto-save still reached disk', (onDisk.content || '').length > BODY.length,
    `${(onDisk.content || '').length} bytes vs ${BODY.length} seeded`);

  // L2 again: switching back must render the document.
  await page.evaluate(() => clearInterval(window.__cTimer));
  await page.getByRole('button', { name: /^Preview$/ }).first().click();
  await page.waitForTimeout(800);
  const backToPreview = await page.evaluate(() =>
    document.querySelector('.prose-markdown')?.querySelectorAll('h2').length ?? 0);
  check('preview renders again after switching back', backToPreview > 10, `${backToPreview} headings`);

  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(CODE_ROOT, 'test/manual/_caret-live-check.png') });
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
