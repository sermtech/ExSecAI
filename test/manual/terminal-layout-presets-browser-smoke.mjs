/**
 * REAL-BROWSER end-to-end for the terminal LAYOUT PRESETS (one, two side by
 * side, two stacked, two by two): one click shows 1, 2 or 4 of the project's
 * EXISTING terminals and never creates one.
 *
 * Spawns the dashboard against a THROWAWAY data root with one throwaway
 * workspace on port 3996 (never the live data root, never 3001/3002/8765),
 * makes four terminals over REST, then drives real Chrome through the BUILT
 * client and asserts on the server's saved layout as well as the DOM: pane count
 * and which terminals are in front per preset, the terminal count staying 4,
 * the active terminal going first, the preset surviving a reload, and the
 * buttons on /ide/<id>.
 *
 * Prereq: the client must be built (npx tsc -b && npx vite build in
 * scripts/dashboard/client; dist is gitignored).
 *
 * Usage:  node test/manual/terminal-layout-presets-browser-smoke.mjs [--headed]
 *         SMOKE_PORT=<port> to move off the default 3996.
 */
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3996);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');
if ([3001, 3002, 8765].includes(PORT)) throw new Error(`refusing port ${PORT}: it belongs to a live service`);

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-lpsmoke-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-lpsmoke-ws-'));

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

async function openWorkspaceTerminals() {
  await page.goto(`${ORIGIN}/workspaces/${wsId}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click({ timeout: 30000 });
}


const LABELS = {
  one: 'Layout: one terminal',
  side: 'Layout: two side by side',
  stacked: 'Layout: two stacked',
  grid: 'Layout: two by two',
};
const btn = (preset) => page.getByRole('button', { name: LABELS[preset], exact: true }).locator('visible=true').first();
const tabFor = (id) => page.locator(`[role="tab"][data-terminal-id="${id}"]`).locator('visible=true').first();

/** Per visible group, the name of its selected (in front) terminal. */
async function frontNames() {
  const groups = page.locator('[data-testid="terminal-group"]').locator('visible=true');
  const n = await groups.count();
  const names = [];
  for (let i = 0; i < n; i++) {
    const sel = groups.nth(i).locator('[role="tab"][aria-selected="true"]').first();
    names.push((await sel.locator('span.truncate').first().textContent())?.trim());
  }
  return names;
}
async function pressedPresets() {
  const out = [];
  for (const k of Object.keys(LABELS)) {
    if ((await btn(k).getAttribute('aria-pressed')) === 'true') out.push(k);
  }
  return out;
}
/** The saved layout as nested arrays: leaf = [front, ...background] names, split = {row|column: [...]}. */
function shapeOf(node, nameOf) {
  if (node.kind === 'leaf') return node.tabIds.map(nameOf);
  return { [node.orientation]: node.children.map(c => shapeOf(c, nameOf)) };
}

try {
  bootServer();
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}\n`);

  const ws = await api('POST', '/api/workspaces', { name: 'lp-smoke', directory: wsRoot });
  wsId = ws.body?.id;
  check('a throwaway workspace exists', ws.status < 300 && !!wsId, `${ws.status} ${JSON.stringify(ws.body).slice(0, 120)}`);

  const idByName = {};
  for (const name of ['t1', 't2', 't3', 't4']) {
    const r = await api('POST', `/api/terminal/projects/${wsId}/terminals`, { name });
    if (r.status >= 300) throw new Error(`create ${name}: ${r.status} ${JSON.stringify(r.body)}`);
    idByName[name] = r.body.id;
  }
  const nameOfId = Object.fromEntries(Object.entries(idByName).map(([n, id]) => [id, n]));
  const nameOf = (id) => nameOfId[id] ?? id;
  const layoutShape = async () => {
    const p = await project();
    return p.layout ? shapeOf(p.layout.root, nameOf) : null;
  };
  check('four terminals exist over REST', (await project()).terminals.length === 4);

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  page = await context.newPage();
  watch(page);

  await openWorkspaceTerminals();
  await btn('one').waitFor({ timeout: 30000 });
  for (const k of Object.keys(LABELS)) {
    check(`button "${LABELS[k]}" is on the Workspace page`, (await btn(k).count()) === 1);
  }
  check('a fresh project (one group of 4) reads as "one"',
    (await pressedPresets()).join() === 'one', (await pressedPresets()).join());
  check('one pane in front at the start', (await frontNames()).join() === 't1', (await frontNames()).join());

  // ---- each preset ----
  const steps = [
    ['side', ['t1', 't2'], { row: [['t1'], ['t2', 't3', 't4']] }],
    ['stacked', ['t1', 't2'], { column: [['t1'], ['t2', 't3', 't4']] }],
    ['grid', ['t1', 't2', 't3', 't4'], { column: [{ row: [['t1'], ['t2']] }, { row: [['t3'], ['t4']] }] }],
    ['one', ['t1'], ['t1', 't2', 't3', 't4']],
  ];
  for (const [preset, front, shape] of steps) {
    await btn(preset).click();
    const domOk = await poll(async () => (await frontNames()).join() === front.join(), 10000);
    check(`${preset}: ${front.length} pane(s) in front: ${front.join(', ')}`, !!domOk, `saw ${(await frontNames()).join()}`);
    check(`${preset}: its button is the only one pressed`, (await pressedPresets()).join() === preset, (await pressedPresets()).join());
    const saved = await poll(async () => JSON.stringify(await layoutShape()) === JSON.stringify(shape), 10000);
    check(`${preset}: the server saved that layout`, !!saved, JSON.stringify(await layoutShape()));
    check(`${preset}: still exactly 4 terminals on the server`, (await project()).terminals.length === 4);
  }

  // ---- the ACTIVE terminal goes first ----
  await tabFor(idByName.t3).click();
  await btn('side').click();
  const activeFirst = await poll(async () => (await frontNames()).join() === 't3,t1', 10000);
  check('side by side with t3 active puts t3 first, then t1', !!activeFirst, (await frontNames()).join());
  const savedActive = await poll(async () =>
    JSON.stringify(await layoutShape()) === JSON.stringify({ row: [['t3'], ['t1', 't2', 't4']] }), 10000);
  check('the server saved t3 | t1 (t2, t4 behind it)', !!savedActive, JSON.stringify(await layoutShape()));
  check('still exactly 4 terminals after every preset', (await project()).terminals.length === 4);

  // ---- a reload keeps the last preset ----
  await openWorkspaceTerminals();
  await btn('side').waitFor({ timeout: 30000 });
  const kept = await poll(async () => (await pressedPresets()).join() === 'side', 10000);
  check('after a reload "two side by side" is still highlighted', !!kept, (await pressedPresets()).join());
  check('and the same terminals are in front', (await frontNames()).join() === 't3,t1', (await frontNames()).join());

  // ---- /ide/<id> ----
  await page.goto(`${ORIGIN}/ide/${wsId}`, { waitUntil: 'domcontentloaded' });
  const ideButtons = await poll(async () => {
    for (const k of Object.keys(LABELS)) {
      if ((await page.locator('.ide-root').getByRole('button', { name: LABELS[k], exact: true }).count()) !== 1) return null;
    }
    return true;
  }, 30000);
  check('/ide/<id> shows the four layout buttons', !!ideButtons);

  check('no console errors during the whole run', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
} catch (err) {
  check('harness ran to completion', false, err.stack ?? err.message);
  if (page) {
    const shot = path.join(os.tmpdir(), 'exsecai-lpsmoke-failure.png');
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
