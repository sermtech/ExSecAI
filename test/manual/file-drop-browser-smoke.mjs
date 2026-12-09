/**
 * REAL-BROWSER check for the drag-and-drop file work.
 *
 * Spawns the dashboard against a THROWAWAY data root (never the machine's, see
 * the 2026-07-27 data-loss record), drives real Chrome, and synthesizes an OS
 * file drop onto a specific folder row in the workspace file browser, then onto
 * the chat composer. Asserts on the FILESYSTEM, not just the DOM, so a green run
 * means bytes actually landed where the user aimed.
 *
 * Chrome is driven with channel 'chrome': the bundled chromium is firewall
 * blocked on this machine (documented in CLAUDE.md).
 *
 * Prereq: the client must be built (npx vite build), since the server only
 * serves client/dist when it exists.
 *
 * Usage:  node test/manual/file-drop-browser-smoke.mjs [--headed]
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3988);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-bsmoke-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-bsmoke-ws-'));
fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# smoke\n');

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', d => { serverLog += d.toString(); });
child.stderr.on('data', d => { serverLog += d.toString(); });

async function waitForServer(timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* not up */ }
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('server did not start in time');
}

/**
 * Synthesize a real drag sequence carrying a file. Playwright cannot drag from
 * the OS, but a DataTransfer built in page context is what the app's handlers
 * actually read, so this exercises the production code path end to end.
 */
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

let browser;
try {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}\n`);

  const created = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'browser-smoke', directory: wsRoot }),
  })).json();

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));

  await page.goto(`${ORIGIN}/workspaces/${created.id}`, { waitUntil: 'domcontentloaded' });

  // The file rail is part of the Agent surface, which is the default.
  const docsRow = page.locator('[role="treeitem"][data-path="docs"]');
  await docsRow.waitFor({ timeout: 30000 });
  check('workspace page renders the file tree with the docs folder', true);

  // --- A5: dropping onto a FOLDER ROW uploads into that folder.
  await dropFileOn(page, '[role="treeitem"][data-path="docs"]', 'dropped-on-folder.txt', 'row drop');
  const onFolder = path.join(wsRoot, 'docs', 'dropped-on-folder.txt');
  for (let i = 0; i < 40 && !fs.existsSync(onFolder); i++) await page.waitForTimeout(250);
  check('a file dropped on the docs row landed in docs/', fs.existsSync(onFolder),
    fs.existsSync(onFolder) ? fs.readFileSync(onFolder, 'utf8') : 'not found');

  // --- A5 (file row targets its parent): drop onto README.md, expect the root.
  await dropFileOn(page, '[role="treeitem"][data-path="README.md"]', 'dropped-on-file.txt', 'parent drop');
  const onParent = path.join(wsRoot, 'dropped-on-file.txt');
  for (let i = 0; i < 40 && !fs.existsSync(onParent); i++) await page.waitForTimeout(250);
  check('a file dropped on a file row landed in that file\'s parent', fs.existsSync(onParent));

  // --- A8: clicking a folder selects it, and the selection drives the composer.
  await docsRow.click();
  await page.waitForTimeout(300);

  // --- B3: dropping an OS file on the CHAT COMPOSER saves it into the selected
  // folder and inserts a reference into the composer text.
  const composer = page.locator('textarea').first();
  await composer.waitFor({ timeout: 15000 });
  const before = await composer.inputValue();
  await composer.fill(before + 'please read this');
  await dropFileOn(page, 'textarea', 'composer-drop.csv', 'a,b\n1,2\n', 'text/csv');
  const composerFile = path.join(wsRoot, 'docs', 'composer-drop.csv');
  for (let i = 0; i < 40 && !fs.existsSync(composerFile); i++) await page.waitForTimeout(250);
  check('a file dropped on the composer was saved into the selected folder', fs.existsSync(composerFile));

  let text = '';
  for (let i = 0; i < 20; i++) {
    text = await composer.inputValue();
    if (text.includes('composer-drop.csv')) break;
    await page.waitForTimeout(250);
  }
  check('the composer now references the saved path', text.includes('composer-drop.csv'), JSON.stringify(text));
  check('the text the user had already typed survived', text.includes('please read this'), JSON.stringify(text));

  // --- B4: a type the OLD path silently discarded.
  await dropFileOn(page, 'textarea', 'report.docx', 'PK-not-really',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const docx = path.join(wsRoot, 'docs', 'report.docx');
  for (let i = 0; i < 40 && !fs.existsSync(docx); i++) await page.waitForTimeout(250);
  check('a .docx dropped on the composer was saved (it used to vanish)', fs.existsSync(docx));

  // --- D3: the workflow Context tab. Exercised here rather than against the
  // owner's dashboard because it needs a workflow to exist, and creating one
  // there would write into the real data root.
  const wf = await (await fetch(`${ORIGIN}/api/workflows`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'browser-smoke-wf', description: 'context tab check' }),
  })).json();
  const wfId = wf.id || wf.workflow?.id;
  check('workflow created for the Context tab check', !!wfId);

  await page.goto(`${ORIGIN}/workflows/${wfId}`, { waitUntil: 'domcontentloaded' });
  const contextTab = page.getByRole('button', { name: /^context$/i }).first();
  await contextTab.waitFor({ timeout: 20000 });
  check('the workflow detail view offers a Context tab', true);
  await contextTab.click();
  await page.waitForTimeout(500);

  const emptyState = await page.getByText(/no context documents yet/i).count();
  check('the Context tab shows an empty state before anything is uploaded', emptyState > 0);

  await dropFileOn(page, 'text=/drop context documents/i', 'brief.txt', 'the brief');
  let listed = 0;
  for (let i = 0; i < 30; i++) {
    listed = await page.getByText('brief.txt').count();
    if (listed > 0) break;
    await page.waitForTimeout(250);
  }
  check('a dropped context document appears in the list (it used to vanish)', listed > 0);

  check('no console errors during the whole run', consoleErrors.length === 0,
    consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  check('harness ran to completion', false, err.message);
  console.log('\n--- server log tail ---\n' + serverLog.slice(-1500));
} finally {
  if (browser) await browser.close().catch(() => {});
  try { child.kill(); } catch { /* gone */ }
  fs.rmSync(dataRoot, { recursive: true, force: true });
  fs.rmSync(wsRoot, { recursive: true, force: true });
}

console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
