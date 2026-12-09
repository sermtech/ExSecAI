/**
 * Check the drag-and-drop file work against the OWNER'S RUNNING dashboard
 * (default http://127.0.0.1:3001), in real Chrome.
 *
 * Deliberately conservative about the owner's data:
 *   - it creates a SCRATCH workspace pointing at a fresh temp dir on C:, so
 *     every byte written lands there and never in D:\ExSecAI-Data or in a real
 *     workspace, and it deletes that workspace entry afterwards;
 *   - it never deletes, sweeps or overwrites anything that already existed.
 * The 2026-07-27 record in CLAUDE.md is why this file is this careful.
 *
 * Usage: node test/manual/file-drop-live-dashboard-check.mjs [--headed] [--port 3001]
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from 'playwright';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');

const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-livecheck-ws-'));
fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# live check\n');

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

async function dropFileOn(page, selector, name, content, type = 'text/plain') {
  const dt = await page.evaluateHandle(([n, c, t]) => {
    const d = new DataTransfer();
    d.items.add(new File([c], n, { type: t }));
    return d;
  }, [name, content, type]);
  await page.dispatchEvent(selector, 'dragenter', { dataTransfer: dt });
  await page.dispatchEvent(selector, 'dragover', { dataTransfer: dt });
  await page.dispatchEvent(selector, 'drop', { dataTransfer: dt });
}

async function waitForFile(page, p, tries = 40) {
  for (let i = 0; i < tries && !fs.existsSync(p); i++) await page.waitForTimeout(250);
  return fs.existsSync(p);
}

let browser;
let scratchId = null;
try {
  const status = await fetch(`${ORIGIN}/api/status`);
  check('the running dashboard answers /api/status', status.ok, `${status.status}`);

  // Route-level proof the restart picked up the new code, before any UI work.
  const zip = await fetch(`${ORIGIN}/api/files/download-zip?path=CONFIG`);
  check('the new download-zip route exists on the running server', zip.status === 200,
    `${zip.status} ${zip.headers.get('content-disposition') || ''}`);

  const created = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'zz-drag-drop-live-check', directory: wsRoot }),
  })).json();
  scratchId = created.id;
  check('scratch workspace created on the running server', !!scratchId, JSON.stringify(created).slice(0, 120));

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));

  await page.goto(`${ORIGIN}/workspaces/${scratchId}`, { waitUntil: 'domcontentloaded' });
  await page.locator('[role="treeitem"][data-path="docs"]').waitFor({ timeout: 30000 });
  check('the workspace file rail renders against the live server', true);

  await dropFileOn(page, '[role="treeitem"][data-path="docs"]', 'live-row-drop.txt', 'row');
  check('a file dropped on the docs row landed in docs/',
    await waitForFile(page, path.join(wsRoot, 'docs', 'live-row-drop.txt')));

  await dropFileOn(page, '[role="treeitem"][data-path="README.md"]', 'live-parent-drop.txt', 'parent');
  check('a file dropped on a file row landed in its parent',
    await waitForFile(page, path.join(wsRoot, 'live-parent-drop.txt')));

  await page.locator('[role="treeitem"][data-path="docs"]').click();
  await page.waitForTimeout(300);

  const composer = page.locator('textarea').first();
  await composer.waitFor({ timeout: 15000 });
  await composer.fill('summarise this');
  await dropFileOn(page, 'textarea', 'live-composer.csv', 'a,b\n1,2\n', 'text/csv');
  check('a file dropped on the composer was saved into the selected folder',
    await waitForFile(page, path.join(wsRoot, 'docs', 'live-composer.csv')));

  let text = '';
  for (let i = 0; i < 20; i++) {
    text = await composer.inputValue();
    if (text.includes('live-composer.csv')) break;
    await page.waitForTimeout(250);
  }
  check('the composer references the saved path and kept the typed text',
    text.includes('live-composer.csv') && text.includes('summarise this'), JSON.stringify(text));

  await dropFileOn(page, 'textarea', 'live-report.docx', 'PK',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  check('a .docx dropped on the composer was saved (used to vanish silently)',
    await waitForFile(page, path.join(wsRoot, 'docs', 'live-report.docx')));

  // The workflow Context tab, on whatever workflows the owner actually has.
  await page.goto(`${ORIGIN}/workflows`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const firstWorkflow = page.locator('a[href^="/workflows/"], [data-workflow-id]').first();
  if (await firstWorkflow.count() > 0) {
    await firstWorkflow.click();
    await page.waitForTimeout(1500);
    const contextTab = page.getByRole('button', { name: /context/i }).first();
    const hasTab = await contextTab.count() > 0;
    check('the workflow detail view offers a Context tab', hasTab);
    if (hasTab) {
      await contextTab.click();
      await page.waitForTimeout(1000);
      const dropText = await page.getByText(/drop context documents/i).count();
      check('the Context tab renders its drop zone', dropText > 0);
    }
  } else {
    check('a workflow exists to open (skipped Context tab check)', true, 'no workflows on this instance');
  }

  check('no console errors across the whole run', consoleErrors.length === 0,
    consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  check('check ran to completion', false, err.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (scratchId) {
    const del = await fetch(`${ORIGIN}/api/workspaces/${scratchId}`, { method: 'DELETE' }).catch(() => null);
    console.log(`\nscratch workspace removed: ${del && del.ok ? 'yes' : 'FAILED - remove it by hand: ' + scratchId}`);
  }
  console.log(`scratch dir left for inspection: ${wsRoot}`);
}

console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
