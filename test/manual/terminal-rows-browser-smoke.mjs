/**
 * REAL-BROWSER end-to-end for terminal ROW actions in both left panes
 * (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md, Phase C).
 *
 * Spawns the dashboard against a THROWAWAY data root with ONE throwaway
 * workspace on a spare port (never D:\ExSecAI-Data), drives real Chrome
 * (channel 'chrome') through the BUILT client, and asserts on the SERVER's
 * answers as well as the DOM:
 *
 *   Chat panel projects pane: rename a terminal from its row menu; close the
 *   idle one from its row (gone on the server and from the pane); start
 *   `Start-Sleep 60` in the other, click its close -> a confirm names it ->
 *   Cancel -> still running.
 *   Project page history pane (/workspaces/<id>): lists the remaining terminal;
 *   clicking it shows the Terminal surface with it focused; "+ New terminal"
 *   adds one and focuses it; closing that one from the history pane removes it
 *   from the server, the Terminal surface and the chat panel's pane.
 *   No console errors.
 *
 * Prereq: the client must be built (npx tsc -b && npx vite build in
 * scripts/dashboard/client; dist is gitignored).
 *
 * Usage:  node test/manual/terminal-rows-browser-smoke.mjs [--headed]
 *         SMOKE_PORT=<port> to move off the default 3993.
 */
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3993);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');
if ([3001, 3002, 8765].includes(PORT)) throw new Error(`refusing port ${PORT}: it belongs to a live service`);

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-trsmoke-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-trsmoke-ws-'));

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
const project = async () => (await api('GET', `/api/terminal/projects/${wsId}`)).body;
const termOf = async (id) => (await project()).terminals.find(t => t.id === id);

let browser;
let page;
const consoleErrors = [];
function watch(p) {
  p.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  p.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
}

/** A terminal's row in the chat panel's projects pane. */
const navRow = (id) => page.locator(`[data-nav-place="project"] [data-chat-key="${wsId}/terminal:${id}"]`).first();
/** A terminal's row in the project page's history pane. */
const historyRegion = () => page.getByRole('region', { name: 'Terminals' });
const historyRow = (id) => historyRegion().locator(`[data-terminal-id="${id}"]`);
/** The terminal tab on screen for `id` (the hidden chat-panel surface also renders tabs). */
const visibleTab = (id) => page.locator(`[role="tab"][data-terminal-id="${id}"]`).locator('visible=true').first();

async function openChatPane() {
  // The global FAB is suppressed on a workspace page; its header has 'Open chat'.
  const fab = page.getByTitle('Open Panel');
  const header = page.getByLabel('Open chat', { exact: true });
  if (await fab.isVisible().catch(() => false)) await fab.click();
  else if (await header.isVisible().catch(() => false)) await header.click();
  const plus = page.getByLabel('New chat in tr-smoke').first();
  if (!(await poll(async () => plus.isVisible().catch(() => false), 3000))) {
    const expandProjects = page.getByLabel('Expand projects').locator('visible=true').first();
    if (await expandProjects.isVisible().catch(() => false)) await expandProjects.click();
    else await page.getByLabel('Show chat history', { exact: true }).locator('visible=true').first().click();
  }
  const expand = page.getByRole('button', { name: 'Expand tr-smoke' });
  if (await expand.isVisible().catch(() => false)) await expand.click();
}

async function closeChatPanel() {
  // The projects pane overlays the panel with a scrim; Escape dismisses it first.
  await page.keyboard.press('Escape');
  const close = page.getByLabel('Close panel');
  if (await close.isVisible().catch(() => false)) await close.click();
}

async function openHistoryPane() {
  await page.getByRole('tab', { name: 'Agent', exact: true }).click({ timeout: 30000 });
  if (!(await historyRegion().isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Show chat history' }).click({ timeout: 20000 });
  }
  await historyRegion().waitFor({ timeout: 15000 });
}

try {
  bootServer();
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}\n`);

  const ws = await api('POST', '/api/workspaces', { name: 'tr-smoke', directory: wsRoot });
  wsId = ws.body?.id;
  check('a throwaway workspace exists', ws.status < 300 && !!wsId, `${ws.status} ${JSON.stringify(ws.body).slice(0, 120)}`);

  const a = await api('POST', `/api/terminal/projects/${wsId}/terminals`, {});
  const b = await api('POST', `/api/terminal/projects/${wsId}/terminals`, {});
  check('two terminals created in it', a.status === 201 && b.status === 201, `${a.status} ${b.status}`);
  const idA = a.body.id;
  const idB = b.body.id;
  const nameA = a.body.name;
  const nameB = b.body.name;
  const idleBoth = await poll(async () => {
    const p = await project();
    return p.terminals.length === 2 && p.terminals.every(t => t.activity.status === 'idle');
  }, 40000);
  check('both shells reach idle (shell integration up)', !!idleBoth, JSON.stringify((await project()).terminals.map(t => [t.name, t.activity.status])));

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  page = await context.newPage();
  watch(page);

  // ---- 1. Chat panel projects pane ----
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Expand projects').or(page.getByTitle('Open Panel')).first().waitFor({ timeout: 30000 });
  await openChatPane();
  const both = await poll(async () =>
    (await navRow(idA).isVisible().catch(() => false)) && (await navRow(idB).isVisible().catch(() => false)), 15000);
  check('the projects pane lists both terminals', !!both);

  // Rename A -> build, from the row menu.
  await navRow(idA).getByRole('button', { name: `More options for ${nameA}` }).click();
  await page.getByRole('menuitem', { name: /Rename/ }).click();
  const input = page.getByRole('textbox', { name: 'New terminal name' });
  await input.fill('build');
  await input.press('Enter');
  check('rename from the pane is saved on the server', !!(await poll(async () => (await termOf(idA))?.name === 'build', 10000)));
  check('the row shows the new name', !!(await poll(async () => ((await navRow(idA).textContent()) ?? '').includes('build'), 10000)));

  // Close B (idle) from its row: no confirm, gone everywhere.
  await navRow(idB).hover();
  await navRow(idB).getByRole('button', { name: `Close terminal ${nameB}` }).click();
  check('closing the idle terminal asks nothing', (await page.getByRole('alertdialog').count()) === 0);
  check('the idle terminal is gone from the server', !!(await poll(async () => !(await termOf(idB)), 10000)));
  check('and its row is gone from the pane', !!(await poll(async () => (await navRow(idB).count()) === 0, 10000)));

  // Start a 60 s command in "build", then try to close it: confirm, cancel.
  const typed = await api('POST', '/api/terminal/input', { sessionId: idA, text: 'Start-Sleep 60', key: 'enter' });
  check('a 60 s command was typed into "build"', typed.status === 200, `${typed.status} ${JSON.stringify(typed.body)}`);
  check('the server sees it running', !!(await poll(async () => (await termOf(idA))?.activity.status === 'running', 20000)));
  await sleep(3000); // so the confirm has a run time worth naming
  await navRow(idA).hover();
  await navRow(idA).getByRole('button', { name: 'Close terminal build' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.waitFor({ timeout: 10000 });
  const dialogText = (await dialog.textContent()) ?? '';
  check('closing the busy terminal asks first, naming it and its run time',
    dialogText.includes('build') && /running for [1-9]\d*s/.test(dialogText), dialogText.slice(0, 160));
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await sleep(1000);
  const stillA = await termOf(idA);
  check('Cancel leaves it alive and still running', !!stillA && stillA.alive && stillA.activity.status === 'running',
    JSON.stringify(stillA?.activity));
  check('and still listed in the pane', await navRow(idA).isVisible().catch(() => false));

  // ---- 2. The project page's history pane ----
  await closeChatPanel();
  await page.goto(`${ORIGIN}/workspaces/${wsId}`, { waitUntil: 'domcontentloaded' });
  await openHistoryPane();
  const listed = await poll(async () => (await historyRow(idA).count()) === 1 && (await historyRegion().locator('[data-terminal-id]').count()) === 1, 15000);
  check('the history pane lists the remaining terminal (and only it)', !!listed,
    `${await historyRegion().locator('[data-terminal-id]').count()} rows`);
  check('its row carries the running dot', (await historyRow(idA).locator('[data-testid="terminal-dot"][data-kind="running"]').count()) === 1);

  await historyRow(idA).click();
  const onTerminal = await poll(async () =>
    (await page.getByRole('tab', { name: 'Terminal', exact: true }).getAttribute('aria-selected')) === 'true'
      && (await visibleTab(idA).getAttribute('aria-selected').catch(() => null)) === 'true', 15000);
  check('clicking it shows the Terminal surface with it focused', !!onTerminal);

  await openHistoryPane();
  await historyRegion().getByRole('button', { name: 'New terminal' }).click();
  const made = await poll(async () => {
    const p = await project();
    return p.terminals.length === 2 ? p.terminals.find(t => t.id !== idA) : null;
  }, 15000);
  check('+ New terminal creates one in this project', !!made, JSON.stringify((await project()).terminals.map(t => t.name)));
  const idC = made?.id;
  const focusedNew = idC && await poll(async () =>
    (await page.getByRole('tab', { name: 'Terminal', exact: true }).getAttribute('aria-selected')) === 'true'
      && (await visibleTab(idC).getAttribute('aria-selected').catch(() => null)) === 'true', 15000);
  check('and shows it focused on the Terminal surface', !!focusedNew);

  // Close the new one from the history pane: gone from server, surface and chat pane.
  if (idC) {
    await poll(async () => (await termOf(idC))?.activity.status === 'idle', 30000);
    await openHistoryPane();
    await historyRow(idC).hover();
    await historyRow(idC).getByRole('button', { name: `Close terminal ${made.name}` }).click();
    check('closing it from the history pane removes it on the server', !!(await poll(async () => !(await termOf(idC)), 10000)));
    check('and from the history pane', !!(await poll(async () => (await historyRow(idC).count()) === 0, 10000)));
    check('and from the Terminal surface', !!(await poll(async () =>
      (await page.locator(`[role="tab"][data-terminal-id="${idC}"]`).count()) === 0, 10000)));
    await openChatPane();
    check('and from the chat panel projects pane (build still listed there)', !!(await poll(async () =>
      (await navRow(idC).count()) === 0 && await navRow(idA).isVisible().catch(() => false), 10000)));
  }

  check('no console errors during the whole run', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
} catch (err) {
  check('harness ran to completion', false, err.stack ?? err.message);
  if (page) {
    const shot = path.join(os.tmpdir(), 'exsecai-trsmoke-failure.png');
    await page.screenshot({ path: shot }).catch(() => {});
    console.log(`screenshot: ${shot}`);
  }
  console.log('\n--- server log tail ---\n' + serverLog.slice(-2500));
} finally {
  if (browser) await browser.close().catch(() => {});
  // Close every terminal through the API so no shell keeps the workspace
  // folder as its cwd, then kill the server and any shell it leaves behind.
  try {
    if (wsId) for (const t of (await project()).terminals) await api('DELETE', `/api/terminal/sessions/${t.id}`);
  } catch { /* server already gone */ }
  if (child && child.exitCode === null) await killServer().catch((e) => console.log(`cleanup: ${e.message}`));
  for (const dir of [dataRoot, wsRoot]) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch (e) { console.log(`cleanup: could not remove ${dir}: ${e.message}`); }
  }
}

console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
