/**
 * REAL-BROWSER end-to-end for ONE TOP TAB PER TERMINAL in the chat panel
 * (2026-10-15, components/chat/chat-tabs.ts).
 *
 * Spawns the dashboard against a THROWAWAY data root with ONE throwaway
 * workspace on a spare port (never D:\ExSecAI-Data), drives real Chrome
 * (channel 'chrome') through the BUILT client:
 *
 *   One terminal in the workspace and one in General, both opened from the
 *   navigator -> two top tabs labelled "<project> / <terminal>"; each shows its
 *   own project's surface with a sized xterm; the strip and Alt+N jump between
 *   them; a terminal closed on the server loses its tab. No console errors.
 *
 * Prereq: the client must be built (npx tsc -b && npx vite build in
 * scripts/dashboard/client; dist is gitignored).
 *
 * Usage:  node test/manual/terminal-tabs-browser-smoke.mjs [--headed]
 *         SMOKE_PORT=<port> to move off the default 3998.
 */
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3998);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');
if ([3001, 3002, 8765].includes(PORT)) throw new Error(`refusing port ${PORT}: it belongs to a live service`);

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ttsmoke-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ttsmoke-ws-'));

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx tsc -b && npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---------- the server ----------
let child = null;
let serverLog = '';
function bootServer() {
  child = spawn(process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
    cwd: CODE_ROOT,
    env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => { serverLog += d.toString(); });
  child.stderr.on('data', d => { serverLog += d.toString(); });
}

async function waitForServer(timeoutMs = 90000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* not up */ }
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    await sleep(500);
  }
  throw new Error('server did not start in time');
}

/** Every process below `pid` (the shells node-pty spawned), deepest first. */
function descendants(pid) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'], { encoding: 'utf8' });
  const kids = new Map();
  for (const line of out.split(/\r?\n/)) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (!p) continue;
    if (!kids.has(pp)) kids.set(pp, []);
    kids.get(pp).push(p);
  }
  const all = [];
  const walk = (p) => { for (const k of kids.get(p) ?? []) { walk(k); all.push(k); } };
  walk(pid);
  return all;
}

/** Kill the server, then any shell it left behind, by PID. */
async function killServer() {
  const orphans = descendants(child.pid);
  const exited = new Promise(r => child.once('exit', r));
  child.kill();
  await exited;
  for (const pid of orphans) {
    try { process.kill(pid); } catch { /* already gone */ }
  }
  await sleep(500);
}

const api = async (method, p, body) => {
  const res = await fetch(`${ORIGIN}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
};

/** Poll until `fn` returns a truthy value or the deadline passes (then the last value). */
async function poll(fn, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return v;
    await sleep(300);
  }
}

let wsId = null;
const project = async (key) => (await api('GET', `/api/terminal/projects/${key}`)).body;

let browser;
let page;
const consoleErrors = [];
function watch(p) {
  p.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  p.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
}

/** A terminal's navigator row, wherever it is listed (project group or Active group). */
const navRow = (projectId, id) => page.locator(`[data-chat-key="${projectId}/terminal:${id}"]`).locator('visible=true').first();
/** The chat panel's top tab strip. */
const strip = () => page.getByRole('tablist', { name: 'Open chats' });
const topTab = (label) => strip().getByRole('tab', { name: label });
const terminalTopTabs = async () => (await strip().getByRole('tab').allInnerTexts()).filter(t => t.includes('>_'));
/** The surface's own tab for a terminal, on screen. */
const shownSurfaceTab = (id) => page.locator(`[role="tab"][data-terminal-id="${id}"]`).locator('visible=true');
/** Height of the tallest xterm on screen (0 when none shows). */
const shownXtermHeight = () => page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('.xterm')]
  .map(el => el.getBoundingClientRect().height)));

async function openChatPane() {
  const fab = page.getByTitle('Open Panel');
  if (await fab.isVisible().catch(() => false)) await fab.click();
  const plus = page.getByLabel('New chat in tt-smoke').first();
  if (!(await poll(async () => plus.isVisible().catch(() => false), 3000))) {
    const expandProjects = page.getByLabel('Expand projects').locator('visible=true').first();
    if (await expandProjects.isVisible().catch(() => false)) await expandProjects.click();
    else await page.getByLabel('Show chat history', { exact: true }).locator('visible=true').first().click();
  }
  for (const name of ['Expand tt-smoke', 'Expand General']) {
    const expand = page.getByRole('button', { name });
    if (await expand.isVisible().catch(() => false)) await expand.click();
  }
}

try {
  bootServer();
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}\n`);

  const ws = await api('POST', '/api/workspaces', { name: 'tt-smoke', directory: wsRoot });
  wsId = ws.body?.id;
  check('a throwaway workspace exists', ws.status < 300 && !!wsId, `${ws.status} ${JSON.stringify(ws.body).slice(0, 120)}`);

  const a = await api('POST', `/api/terminal/projects/${wsId}/terminals`, { name: 'ws-term' });
  const g = await api('POST', '/api/terminal/projects/general/terminals', { name: 'gen-term' });
  check('one terminal in the workspace, one in General', a.status === 201 && g.status === 201, `${a.status} ${g.status}`);
  const idA = a.body.id;
  const idG = g.body.id;

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  page = await context.newPage();
  watch(page);

  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Expand projects').or(page.getByTitle('Open Panel')).first().waitFor({ timeout: 30000 });
  await openChatPane();
  check('the navigator lists both terminals', !!(await poll(async () =>
    (await navRow(wsId, idA).isVisible().catch(() => false)) && (await navRow('general', idG).isVisible().catch(() => false)), 15000)));

  // Open both from the navigator: two top tabs, not one.
  await navRow(wsId, idA).click();
  await openChatPane();
  await navRow('general', idG).click();
  const two = await poll(async () => (await terminalTopTabs()).length === 2, 10000);
  check('two terminals of two projects are TWO top tabs', !!two, JSON.stringify(await terminalTopTabs()));
  const tabA = topTab(/tt-smoke \/\s*ws-term/);
  const tabG = topTab(/General \/\s*gen-term/);
  check('each tab is labelled "<project> / <terminal>"', (await tabA.count()) === 1 && (await tabG.count()) === 1);
  check('the last opened (General) is active', (await tabG.getAttribute('aria-selected')) === 'true');
  check('General\'s surface shows its terminal and not the workspace one', !!(await poll(async () =>
    (await shownSurfaceTab(idG).count()) > 0 && (await shownSurfaceTab(idA).count()) === 0, 15000)));
  const hG = await poll(async () => { const h = await shownXtermHeight(); return h > 200 ? h : 0; }, 15000);
  check('its xterm fills the panel (sized, not collapsed)', hG > 200, `${hG}px`);

  // Jump back with the top strip.
  await tabA.click();
  check('clicking the workspace tab activates it', (await tabA.getAttribute('aria-selected')) === 'true');
  check('the workspace surface now shows its terminal, General\'s is hidden', !!(await poll(async () =>
    (await shownSurfaceTab(idA).count()) > 0 && (await shownSurfaceTab(idG).count()) === 0, 15000)));
  const hA = await poll(async () => { const h = await shownXtermHeight(); return h > 200 ? h : 0; }, 15000);
  check('its xterm fills the panel too', hA > 200, `${hA}px`);
  check('both tabs are still open', (await terminalTopTabs()).length === 2);

  // Alt+N jumps too (tab 1 is main, so the terminals are 2 and 3).
  const order = await strip().getByRole('tab').allInnerTexts();
  const gIndex = order.findIndex(t => t.includes('gen-term'));
  await page.keyboard.press(`Alt+Digit${gIndex + 1}`);
  check('Alt+N activates the General terminal tab', !!(await poll(async () => (await tabG.getAttribute('aria-selected')) === 'true', 5000)));

  // Closing the shell elsewhere takes its tab with it.
  await api('DELETE', `/api/terminal/sessions/${idG}`);
  check('a terminal closed on the server loses its top tab', !!(await poll(async () => (await tabG.count()) === 0, 15000)),
    JSON.stringify(await terminalTopTabs()));
  check('the other terminal\'s tab stays', (await tabA.count()) === 1);

  check('no console errors during the whole run', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
} catch (err) {
  check('harness ran to completion', false, err.stack ?? err.message);
  if (page) {
    const shot = path.join(os.tmpdir(), 'exsecai-ttsmoke-failure.png');
    await page.screenshot({ path: shot }).catch(() => {});
    console.log(`screenshot: ${shot}`);
  }
  console.log('\n--- server log tail ---\n' + serverLog.slice(-2500));
} finally {
  if (browser) await browser.close().catch(() => {});
  try {
    for (const key of [wsId, 'general'].filter(Boolean)) {
      for (const t of (await project(key)).terminals) await api('DELETE', `/api/terminal/sessions/${t.id}`);
    }
  } catch { /* server already gone */ }
  if (child && child.exitCode === null) await killServer().catch((e) => console.log(`cleanup: ${e.message}`));
  for (const dir of [dataRoot, wsRoot]) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch (e) { console.log(`cleanup: could not remove ${dir}: ${e.message}`); }
  }
}

console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
