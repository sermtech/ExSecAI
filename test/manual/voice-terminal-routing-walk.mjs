import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
/**
 * Walk for docs/plans/2026-11-19-voice-terminal-routing.md, on a THROWAWAY data root
 * and spare port (never the live root): voice-target by project position, the
 * out-of-range line, the panel recording the displayed terminal as last viewed AND
 * voice target, and a bare "show terminal" on a fresh page opening the last viewed.
 * The speech half (wake word -> delivery) is covered by the vitest suites, not here.
 * Prereq: client built. Usage: node test/manual/voice-terminal-routing-walk.mjs [--headed]
 * SMOKE_PORT=<port> to move off 3987.
 */

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3987);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');
if ([3001, 3002, 8765].includes(PORT)) throw new Error(`refusing port ${PORT}: it belongs to a live service`);

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-vtwalk-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-vtwalk-ws-'));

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

const sessions = async () => (await api('GET', '/api/terminal/sessions')).body;
const showTerminalEvent = (p, terminal) => p.evaluate((t) => window.dispatchEvent(
  new CustomEvent('exsecai:open-chat-panel', { detail: t ? { tab: 'terminal', terminal: t } : { tab: 'terminal' } })), terminal);
const consoleErrors = [];
let browser;

try {
  bootServer();
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\n`);

  const a = await api('POST', '/api/terminal/projects/general/terminals', { name: 'wa' });
  const b = await api('POST', '/api/terminal/projects/general/terminals', { name: 'wb' });
  check('two General terminals', a.status === 201 && b.status === 201, `${a.status} ${b.status}`);
  const idA = a.body.id;
  const idB = b.body.id;

  const two = await api('PUT', '/api/terminal/voice-target', { name: 'two', project: 'general' });
  check('"two" in General is the 2nd live terminal', two.status === 200 && two.body.sessionId === idB && two.body.project === 'general', JSON.stringify(two.body));
  const five = await api('PUT', '/api/terminal/voice-target', { name: 'terminal five', project: 'general' });
  check('"terminal five" is refused with the count line', five.status === 404 && five.body.code === 'out_of_range'
    && five.body.error === 'There is no terminal 5. This project has terminals 1 to 2.', JSON.stringify(five.body));

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Good', { exact: false }).first().waitFor({ timeout: 30000 });

  await showTerminalEvent(page, { id: idA, projectId: 'general' });
  const s1 = await poll(async () => { const s = await sessions(); return s.lastViewedSessionId === idA && s.voiceTargetSessionId === idA ? s : null; });
  check('showing terminal 1 records it as last viewed AND voice target', !!s1, JSON.stringify(await sessions()).slice(-120));

  await showTerminalEvent(page, { id: idB, projectId: 'general' });
  const s2 = await poll(async () => { const s = await sessions(); return s.lastViewedSessionId === idB && s.voiceTargetSessionId === idB ? s : null; });
  check('showing terminal 2 moves both', !!s2);
  const shownB = await poll(async () => page.locator(`[role="tab"][data-terminal-id="${idB}"]`).locator('visible=true').first().isVisible().catch(() => false), 15000);
  check('terminal 2 is on screen', !!shownB);

  // A terminal in ANOTHER project viewed last: only the server's last viewed can find
  // it from a fresh page (each project's own layout remembers only its own terminal).
  const ws = await api('POST', '/api/workspaces', { name: 'vt-walk', directory: wsRoot });
  const w = await api('POST', `/api/terminal/projects/${ws.body?.id}/terminals`, { name: 'ww' });
  check('a workspace terminal', ws.status < 300 && w.status === 201, `${ws.status} ${w.status}`);
  const idW = w.body.id;
  await showTerminalEvent(page, { id: idW, projectId: ws.body.id });
  check('showing the workspace terminal records it', !!(await poll(async () => (await sessions()).lastViewedSessionId === idW)));

  // A fresh page with no local memory: a bare "show terminal" must open the SERVER's last viewed.
  const page2 = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  page2.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
  await page2.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page2.getByText('Good', { exact: false }).first().waitFor({ timeout: 30000 });
  await poll(async () => page2.evaluate(() => document.readyState === 'complete'), 10000);
  await sleep(3000);
  await showTerminalEvent(page2, null);
  const shown2 = await poll(async () => page2.locator(`[role="tab"][data-terminal-id="${idW}"]`).locator('visible=true').first().isVisible().catch(() => false), 15000);
  check('a bare "show terminal" on a fresh page opens the last viewed (the workspace terminal)', !!shown2);

  check('no page errors', consoleErrors.filter(e => e.startsWith('pageerror')).length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  check('walk ran to completion', false, err.stack?.split('\n').slice(0, 2).join(' ') ?? String(err));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (child) await killServer();
  console.log(`\n${results.filter(r => r.ok).length}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
