/**
 * REAL-BROWSER end-to-end for project terminals
 * (docs/plans/2026-10-14-project-terminals-spec.md).
 *
 * Spawns the dashboard against a THROWAWAY data root with ONE throwaway
 * workspace on a spare port (never D:\ExSecAI-Data: terminals register and
 * checkpoint into <DATA_ROOT>/TERMINALS), drives real Chrome (channel 'chrome'
 * -- the bundled chromium is firewall-blocked on this box) through the BUILT
 * client, and asserts on the SERVER's answers as well as the DOM:
 *
 *   Workspace page: create 3 terminals and split; rename one; a failing command
 *   turns its dot to failed (exit 7); a 32 s command finishing in a terminal not
 *   on screen toasts; a reload keeps the terminals, names and layout; the server
 *   is KILLED and rebooted over the same root, the terminals come back stopped,
 *   one is started (same id and name), one is closed. Then the chat panel's
 *   navigator and /ide/<id> list the same terminals.
 *
 * Prereq: the client must be built (npx tsc -b && npx vite build in
 * scripts/dashboard/client; dist is gitignored).
 *
 * Usage:  node test/manual/project-terminals-browser-smoke.mjs [--headed]
 *         SMOKE_PORT=<port> to move off the default 3989.
 */
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3989);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');
if ([3001, 3002, 8765].includes(PORT)) throw new Error(`refusing port ${PORT}: it belongs to a live service`);

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ptsmoke-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ptsmoke-ws-'));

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

// ---------- the server, as a child we can kill and boot again ----------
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

/**
 * Kill the server HARD (no graceful shutdown: a crash, or a restart that never
 * reached shutdownAll), then its orphaned shells by PID -- a killed parent
 * leaves its PTYs running, holding the workspace folder open.
 */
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
const groupsOf = (node) => (!node ? 0 : node.kind === 'leaf' ? 1 : node.children.reduce((n, c) => n + groupsOf(c), 0));

let browser;
let page;
const consoleErrors = [];
/** While the server is deliberately down, the page's reconnect attempts fail by design. */
let outage = false;
const OUTAGE_NOISE = /net::ERR_CONNECTION_(REFUSED|RESET)/;
function watch(p) {
  p.on('console', m => {
    if (m.type() !== 'error') return;
    if (outage && OUTAGE_NOISE.test(m.text())) return;
    consoleErrors.push(m.text());
  });
  p.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
}

async function visibleTabNames() {
  const loc = page.locator('[role="tab"][data-terminal-id]');
  const n = await loc.count();
  const names = [];
  for (let i = 0; i < n; i++) {
    const t = loc.nth(i);
    if (await t.isVisible()) names.push((await t.locator('span.truncate').first().textContent())?.trim());
  }
  return names;
}
const tabFor = (id) => page.locator(`[role="tab"][data-terminal-id="${id}"]`).locator('visible=true').first();
/** The group (tab strip + body) a terminal's tab sits in. */
const groupOf = (id) => tabFor(id).locator('xpath=ancestor::*[@data-testid="terminal-group"][1]');

async function openWorkspaceTerminals() {
  await page.goto(`${ORIGIN}/workspaces/${wsId}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click({ timeout: 30000 });
}

/** Type a command into a terminal's xterm through the real keyboard. */
async function typeInto(id, command) {
  await tabFor(id).click();
  const term = groupOf(id).locator('.xterm').locator('visible=true').first();
  await term.click();
  await page.keyboard.type(command, { delay: 15 });
  await page.keyboard.press('Enter');
}

try {
  bootServer();
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}\n`);

  const ws = await api('POST', '/api/workspaces', { name: 'pt-smoke', directory: wsRoot });
  wsId = ws.body?.id;
  check('a throwaway workspace exists', ws.status < 300 && !!wsId, `${ws.status} ${JSON.stringify(ws.body).slice(0, 120)}`);

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  page = await context.newPage();
  watch(page);

  // ---- 1. Workspace page: three terminals, split ----
  await openWorkspaceTerminals();
  await page.getByRole('button', { name: 'Open a terminal' }).click({ timeout: 20000 });
  await poll(async () => (await project()).terminals.length === 1);
  await page.getByRole('button', { name: 'New terminal', exact: true }).click();
  await poll(async () => (await project()).terminals.length === 2);
  await page.getByRole('button', { name: 'Split terminal right' }).click();
  const three = await poll(async () => {
    const p = await project();
    return p.terminals.length === 3 && groupsOf(p.layout?.root) === 2 ? p : null;
  });
  check('three terminals created, split into two groups (server layout)', !!three,
    JSON.stringify((await project()).layout).slice(0, 200));
  const ids = (three ?? await project()).terminals.map(t => t.id);
  const [idA, idB, idC] = ids;
  const domGroups = await page.locator('[data-testid="terminal-group"]').locator('visible=true').count();
  check('the page shows two terminal groups', domGroups === 2, `saw ${domGroups}`);
  check('the page shows three terminal tabs', (await visibleTabNames()).length === 3, (await visibleTabNames()).join(', '));

  // ---- 2. Rename one ----
  await tabFor(idA).locator('span.truncate').first().dblclick();
  const nameInput = page.getByLabel('Terminal name').locator('visible=true').first();
  await nameInput.fill('build');
  await nameInput.press('Enter');
  const renamed = await poll(async () => (await project()).terminals.find(t => t.id === idA)?.name === 'build');
  check('rename is saved on the server', !!renamed);
  check('the tab shows the new name', !!(await poll(async () => (await visibleTabNames()).includes('build'), 5000)));

  // ---- 3. A failing command: status failed, exit 7 ----
  await poll(async () => (await project()).terminals.find(t => t.id === idC)?.activity.status === 'idle', 30000);
  await typeInto(idC, 'cmd /c exit 7');
  const failedDot = await poll(async () =>
    (await tabFor(idC).locator('[aria-label="Failed (exit 7)"]').count()) > 0, 30000);
  const rowC = (await project()).terminals.find(t => t.id === idC);
  check('a failing command turns the dot to "Failed (exit 7)"', !!failedDot,
    `server: ${JSON.stringify(rowC?.activity)}`);
  check('the server agrees: failed, exitCode 7', rowC?.activity.status === 'failed' && rowC?.activity.exitCode === 7);

  // ---- 4. A 32 s command off screen toasts when it finishes ----
  // idA ("build") and idB share the first group; start the sleep in idA, then
  // bring idB to the front so idA is not on screen when it ends.
  await poll(async () => (await project()).terminals.find(t => t.id === idA)?.activity.status === 'idle', 30000);
  await typeInto(idA, 'Start-Sleep 32');
  const running = await poll(async () => (await tabFor(idA).locator('[aria-label="Running"]').count()) > 0, 15000);
  check('the sleeping terminal shows Running', !!running);
  await tabFor(idB).click();
  const toast = await poll(async () =>
    (await page.getByText(/build: finished after 3\ds/).count()) > 0, 60000);
  check('the finish toast names the off-screen terminal', !!toast);
  const unread = await poll(async () => (await tabFor(idA).getAttribute('data-unread')) === 'true', 5000);
  check('its tab is marked unread', !!unread);

  // ---- 5. Reload: same terminals, names, layout ----
  const layoutBefore = JSON.stringify((await project()).layout);
  const namesBefore = (await visibleTabNames()).slice().sort();
  await openWorkspaceTerminals();
  const namesAfter = await poll(async () => {
    const n = await visibleTabNames();
    return n.length === 3 ? n : null;
  }, 20000);
  check('after a reload the same three terminals and names are shown',
    JSON.stringify((namesAfter ?? []).slice().sort()) === JSON.stringify(namesBefore), `${namesAfter} vs ${namesBefore}`);
  check('after a reload the layout is the same (two groups, server layout unchanged)',
    (await page.locator('[data-testid="terminal-group"]').locator('visible=true').count()) === 2
      && JSON.stringify((await project()).layout) === layoutBefore);

  // ---- 6. Kill the server, boot it again: terminals listed STOPPED ----
  await sleep(6000); // one checkpoint tick, so the stopped tiles have output to show
  outage = true;
  await killServer();
  check('the server was killed', child.exitCode !== null || child.signalCode !== null, `exit=${child.exitCode} signal=${child.signalCode}`);
  bootServer();
  await waitForServer();
  const afterBoot = await project();
  check('after the restart all three are listed, stopped, under the same ids',
    afterBoot.terminals.length === 3
      && afterBoot.terminals.every(t => ids.includes(t.id) && !t.alive && t.activity.status === 'stopped'),
    JSON.stringify(afterBoot.terminals.map(t => [t.name, t.alive, t.activity.status])));
  await openWorkspaceTerminals();
  outage = false; // a fresh page load: from here every error counts again
  const stoppedDots = await poll(async () =>
    (await page.locator('[role="tab"][data-terminal-id] [aria-label="Stopped"]').locator('visible=true').count()) === 3, 20000);
  check('the page shows three Stopped dots', !!stoppedDots);
  const tile = page.getByTestId('stopped-terminal').locator('visible=true').first();
  check('a stopped tile is shown instead of a shell', await tile.isVisible().catch(() => false));

  // Start the renamed one: same id, same name.
  await tabFor(idA).click();
  await groupOf(idA).getByTestId('stopped-terminal').locator('visible=true').getByRole('button', { name: 'Start shell' }).click();
  const started = await poll(async () => {
    const t = (await project()).terminals.find(x => x.id === idA);
    return t?.alive ? t : null;
  }, 20000);
  check('Start shell brings it back under the same id and name', !!started && started.name === 'build',
    JSON.stringify(started));
  const xtermBack = await poll(async () => (await groupOf(idA).locator('.xterm').locator('visible=true').count()) > 0, 15000);
  check('the started terminal shows a live xterm again', !!xtermBack);

  // ---- 6b. Restart keeps the id, and the open view types into the new shell ----
  await poll(async () => (await project()).terminals.find(t => t.id === idA)?.activity.status === 'idle', 30000);
  const tail = async () => (await api('GET', `/api/terminal/voice-read?sessionId=${idA}`)).body?.text ?? '';
  await typeInto(idA, "echo ('PRE'+'RESTART')");
  check('marker printed before the restart', !!(await poll(async () => (await tail()).includes('PRERESTART'), 15000)));
  await page.getByRole('button', { name: 'Restart terminal' }).locator('visible=true').first().click();
  const restarted = await poll(async () => {
    const p = await project();
    const t = p.terminals.find(x => x.id === idA);
    const text = await tail();
    return p.terminals.length === 3 && t?.alive && t.activity.status === 'idle'
      && /PS .*>/.test(text) && !text.includes('PRERESTART') ? t : null;
  }, 30000);
  check('Restart: a fresh shell (marker gone) under the same id and name, nothing added', !!restarted && restarted.name === 'build',
    JSON.stringify((await project()).terminals.map(t => [t.id.slice(0, 8), t.name, t.alive, t.activity.status])));
  await typeInto(idA, 'cmd /c exit 3');
  const afterRestart = await poll(async () => (await tabFor(idA).locator('[aria-label="Failed (exit 3)"]').count()) > 0, 30000);
  check('the open view drives the restarted shell (exit 3 shows)', !!afterRestart);

  // ---- 7. Close one ----
  await tabFor(idB).hover();
  await tabFor(idB).getByRole('button', { name: /^Close terminal/ }).click();
  const closed = await poll(async () => !(await project()).terminals.some(t => t.id === idB), 15000);
  check('closing removes it from the server', !!closed);
  const tabGone = await poll(async () => (await page.locator(`[role="tab"][data-terminal-id="${idB}"]`).count()) === 0, 10000);
  check('and from the page', !!tabGone);
  const remaining = [idA, idC];

  // ---- 8. The chat panel lists the project's terminals ----
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Expand projects').or(page.getByTitle('Open Panel')).first().waitFor({ timeout: 30000 });
  if (await page.getByTitle('Open Panel').count()) await page.getByTitle('Open Panel').click();
  const plus = page.getByLabel('New chat in pt-smoke').first();
  if (!(await plus.isVisible().catch(() => false))) await page.getByLabel('Expand projects').click();
  const expand = page.getByRole('button', { name: 'Expand pt-smoke' });
  if (await expand.isVisible().catch(() => false)) await expand.click();
  const navRows = await poll(async () => {
    let n = 0;
    for (const id of remaining) {
      if (await page.locator(`[data-chat-key="${wsId}/terminal:${id}"]`).first().isVisible().catch(() => false)) n++;
    }
    return n === remaining.length;
  }, 15000);
  check('the chat panel navigator lists the project\'s two terminals', !!navRows);
  if (navRows) {
    await page.locator(`[data-chat-key="${wsId}/terminal:${idA}"]`).first().click();
    const shownInPanel = await poll(async () => (await page.locator(`[role="tab"][data-terminal-id="${idA}"]`).locator('visible=true').count()) > 0, 15000);
    check('opening a navigator row shows that terminal in the chat panel', !!shownInPanel);
  }

  // ---- 9. /ide/<id> shows the same terminals ----
  await page.goto(`${ORIGIN}/ide/${wsId}`, { waitUntil: 'domcontentloaded' });
  const ideTabs = await poll(async () => {
    const shown = [];
    for (const id of remaining) {
      if ((await page.locator(`.ide-root [role="tab"][data-terminal-id="${id}"]`).count()) > 0) shown.push(id);
    }
    return shown.length === remaining.length ? shown : null;
  }, 30000);
  check('/ide/<id> lists the same two terminals', !!ideTabs);

  check('no console errors during the whole run', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
} catch (err) {
  check('harness ran to completion', false, err.stack ?? err.message);
  if (page) {
    const shot = path.join(os.tmpdir(), 'exsecai-ptsmoke-failure.png');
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
