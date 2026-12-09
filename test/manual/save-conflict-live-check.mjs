/**
 * LIVE check that an auto-save can no longer destroy someone else's write.
 *
 * The /files editor auto-saves two seconds after you stop typing. Before the
 * conditional write, a file an agent touched while you had it open was
 * overwritten by that timer -- automatically, with nothing shown and nothing
 * asked. This drives the real dashboard and asserts on the FILE, not the DOM:
 * the agent's text must still be on disk afterwards.
 *
 * Touches the REAL data root, so per the 2026-07-27 data-loss record it
 * creates ONE uniquely-named file under TMP/ and deletes it in a finally
 * block. It never opens a file it did not create.
 *
 * Usage:  node test/manual/save-conflict-live-check.mjs [--headed]
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HEADED = process.argv.includes('--headed');
/**
 * This one changes the SERVER, so a dashboard that has not been restarted will
 * fail it for the right reason. `--spawn` boots a fresh one on a throwaway
 * data root, which is how the code gets proven before the user restarts.
 */
const SPAWN = process.argv.includes('--spawn');
const PORT = Number(process.env.SMOKE_PORT || 3993);
const ORIGIN = SPAWN
  ? `http://127.0.0.1:${PORT}`
  : ((process.argv.find(a => a.startsWith('--origin=')) || '').split('=')[1] || 'http://127.0.0.1:3001');

let child = null;
let dataRoot = null;
if (SPAWN) {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-conflict-'));
  child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts/dashboard/server/index.js')], {
    cwd: CODE_ROOT,
    env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 90000 && !up) {
    try { up = (await fetch(`${ORIGIN}/api/status`)).ok; } catch { /* not yet */ }
    if (!up) await new Promise(r => setTimeout(r, 500));
  }
  if (!up) { console.error('spawned server never came up'); process.exit(2); }
}

const REL = `TMP/_save-conflict-${Date.now().toString(36)}.md`;
const ORIGINAL = '# Conflict check\n\noriginal body\n';
const THEIRS = '# Conflict check\n\nWRITTEN-BY-AN-AGENT\n';

const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

const api = (p, init) => fetch(`${ORIGIN}${p}`, init);
const readDisk = async () =>
  (await (await api(`/api/files/content?path=${encodeURIComponent(REL)}`)).json()).content ?? '';

let browser = null;
let created = false;
try {
  check('dashboard is answering', (await api('/api/status')).ok, ORIGIN);

  const mk = await (await api('/api/files/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: REL, type: 'file', content: ORIGINAL }),
  })).json();
  created = mk.ok === true;
  check('throwaway file created under TMP/', created, REL);
  if (!created) throw new Error('no fixture');

  // --- the route itself refuses a stale write ---
  const stale = await api('/api/files/content', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: REL, content: 'clobbered', expectedModified: '1999-01-01T00:00:00.000Z' }),
  });
  const staleBody = await stale.json();
  check('the route refuses a write based on a stale mtime', stale.status === 409, `status ${stale.status}`);
  check('the refusal carries the current text, so no second fetch is needed',
    staleBody?.current?.content === ORIGINAL);
  check('the refused write did not touch the file', (await readDisk()) === ORIGINAL);

  // --- and accepts one that is in step ---
  const fresh = await (await api(`/api/files/content?path=${encodeURIComponent(REL)}`)).json();
  const ok = await api('/api/files/content', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: REL, content: ORIGINAL, expectedModified: fresh.modified }),
  });
  const okBody = await ok.json();
  check('a write in step with disk is accepted', ok.status === 200);
  check('and reports the new mtime, so the next save can chain', !!okBody.modified);

  // --- the editor: type, let an agent write, let the auto-save fire ---
  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  // The 409 is the POINT of this check, and Chrome logs every failed request
  // as a console error. Only that one line is excused -- narrowly, by status
  // and by the fact that it is a resource message, so a real application error
  // still fails the check.
  const isExpected409 = (text) =>
    /Failed to load resource/.test(text) && /status of 409/.test(text);
  page.on('console', m => {
    if (m.type() === 'error' && !isExpected409(m.text())) consoleErrors.push(m.text());
  });
  page.on('pageerror', e => consoleErrors.push(String(e)));

  await page.goto(`${ORIGIN}/files?path=${encodeURIComponent(REL)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  await page.getByRole('button', { name: /^Source$/ }).first().click();
  await page.waitForFunction(() => !!window.monaco?.editor?.getEditors?.().length, null, { timeout: 30000 });
  await page.waitForTimeout(600);

  await page.evaluate(() => {
    const ed = window.monaco.editor.getEditors()[0];
    ed.focus();
    ed.setPosition({ lineNumber: 3, column: 1 });
    ed.trigger('t', 'type', { text: 'MY-EDIT ' });
  });

  // An agent writes while the debounce is still counting down.
  await api('/api/files/content', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: REL, content: THEIRS }),
  });

  // Let the two-second auto-save fire and settle.
  await page.waitForTimeout(5000);

  const afterAutosave = await readDisk();
  check('THE DEFECT: the auto-save did not destroy the agent write',
    afterAutosave.includes('WRITTEN-BY-AN-AGENT'),
    afterAutosave.trim().split('\n').pop());
  check('and did not write the local draft over it', !afterAutosave.includes('MY-EDIT'));

  const notice = page.getByText(/something else changed this file/i);
  check('the editor says so instead of failing silently',
    await notice.waitFor({ timeout: 8000 }).then(() => true).catch(() => false));

  const stillMine = await page.evaluate(() => window.monaco.editor.getEditors()[0].getValue());
  check('the local draft is still in the editor', stillMine.includes('MY-EDIT'));

  // --- resolving: take theirs ---
  await page.getByRole('button', { name: /discard mine, load theirs/i }).click();
  await page.waitForTimeout(1200);
  const loaded = await page.evaluate(() => window.monaco.editor.getEditors()[0].getValue());
  check('"load theirs" brings the agent text into the editor',
    loaded.includes('WRITTEN-BY-AN-AGENT') && !loaded.includes('MY-EDIT'));
  check('the notice clears once resolved',
    await notice.count().then(n => n === 0).catch(() => false));

  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(CODE_ROOT, 'test/manual/_save-conflict-live.png') });
} catch (err) {
  check('check completed', false, String(err).slice(0, 300));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (created && !SPAWN) {
    const del = await api(`/api/files?path=${encodeURIComponent(REL)}`, { method: 'DELETE' })
      .then(r => r.ok).catch(() => false);
    console.log(`\n  cleanup: ${del ? 'removed' : 'FAILED TO REMOVE'} ${REL}`);
    if (!del) { console.log('  DELETE THIS FILE BY HAND.'); failed++; }
  }
  if (child) try { child.kill(); } catch { /* gone */ }
  if (dataRoot) try { fs.rmSync(dataRoot, { recursive: true, force: true }); } catch { /* locked */ }
}

console.log(`\n${results.filter(r => r.ok).length}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
