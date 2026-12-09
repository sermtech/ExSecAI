/**
 * REAL-BROWSER check for the workspace explorer lift
 * (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md, Phase A):
 * the file rail, the Changes panel, the editor modal and the Ctrl+P palette are
 * ONE instance owned by /workspaces/:id and shared by the Agent and Terminal
 * surfaces.
 *
 * Spawns the dashboard against a THROWAWAY data root with ONE throwaway
 * workspace on a spare port (never D:\ExSecAI-Data -- EXSECAI_DATA_DIR is set
 * user-wide to the live root, so it is passed inline here), drives real Chrome
 * (channel 'chrome') through the BUILT client, and checks:
 *
 *   Agent: the rail is open; select folder "src", widen the rail, open
 *   src/app.ts in the editor. Switch to Terminal: rail, width, selection and
 *   the editor are all still there. Close the editor; a terminal opens and runs
 *   a command BESIDE the rail (the server's scrollback proves it ran). Ctrl+P
 *   with the xterm focused does NOT open the palette; with focus outside it, it
 *   does, and a pick opens the editor over the running shell. The Terminal
 *   strip's Changes toggle opens the one Changes panel. Back on Agent the rail
 *   is the same width.
 *
 * NOTE: the editor modal's backdrop covers the surface tabs, so a user cannot
 * click Terminal while it is open; the switch with the editor open is driven by
 * dispatching the tab's click event (state carry-over, not a reachable gesture).
 *
 * Phase B (open terminal here + drop a path): from Agent, "Open terminal here"
 * on folder "src" creates a terminal whose cwd and prompt are <project>\src and
 * switches to Terminal with it in front; the server refuses "../elsewhere" with
 * 400 bad_subdir and adds nothing; dragging package.json from the tree onto
 * that terminal types its quoted ABSOLUTE path and presses no Enter.
 *
 * Prereq: the client must be built (npx tsc -b && npx vite build in
 * scripts/dashboard/client; dist is gitignored).
 *
 * Usage:  node test/manual/workspace-explorer-browser-smoke.mjs [--headed]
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

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx tsc -b && npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-wesmoke-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-wesmoke-ws-'));
fs.mkdirSync(path.join(wsRoot, 'src'));
fs.writeFileSync(path.join(wsRoot, 'src', 'app.ts'), 'export const app = 1;\n');
fs.writeFileSync(path.join(wsRoot, 'package.json'), '{ "name": "we-smoke" }\n');

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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
/** Kill the server by PID, then any shell it left behind, by PID. */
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
let browser;
let page;
const consoleErrors = [];
const project = async () => (await api('GET', `/api/terminal/projects/${wsId}`)).body;

const rail = () => page.getByRole('separator', { name: 'Resize files panel' });
const railWidth = async () => {
  // The separator sits on the rail's right edge; its parent is the rail column.
  const box = await rail().locator('xpath=..').boundingBox();
  return box ? Math.round(box.width) : null;
};
const treeItem = (p) => page.locator(`[role="treeitem"][data-path="${p}"]`).first();
const editor = (p) => page.getByRole('dialog', { name: new RegExp(`(Editing|Viewing) ${p.replace('.', '\\.')}`) });
const palette = () => page.getByRole('dialog', { name: 'Search workspace files' });
const surfaceTab = (name) => page.getByRole('tab', { name, exact: true });

try {
  bootServer();
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}\n`);

  const ws = await api('POST', '/api/workspaces', { name: 'we-smoke', directory: wsRoot });
  wsId = ws.body?.id;
  check('a throwaway workspace exists', ws.status < 300 && !!wsId, `${ws.status}`);

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  page = await context.newPage();
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));

  // ---- 1. Agent: rail open, select src, widen, open package.json ----
  await page.goto(`${ORIGIN}/workspaces/${wsId}`, { waitUntil: 'domcontentloaded' });
  await treeItem('src').waitFor({ timeout: 30000 });
  check('Agent: the file rail is open on load (desktop)', await rail().isVisible());
  await treeItem('src').click();
  check('Agent: folder "src" is selected', (await treeItem('src').getAttribute('aria-selected')) === 'true');

  const w0 = await railWidth();
  const sep = await rail().boundingBox();
  await page.mouse.move(sep.x + sep.width / 2, sep.y + 200);
  await page.mouse.down();
  await page.mouse.move(sep.x + sep.width / 2 + 90, sep.y + 200, { steps: 6 });
  await page.mouse.up();
  const w1 = await railWidth();
  check('Agent: the rail was widened by dragging', w1 > w0 + 50, `${w0} -> ${w1}`);

  // A file click selects ITS folder, so open one inside "src" to keep it selected.
  await treeItem('src/app.ts').click();
  await editor('src/app.ts').waitFor({ timeout: 15000 });
  check('Agent: src/app.ts is open in the editor', await editor('src/app.ts').isVisible());

  // ---- 2. Switch to Terminal with the editor open (see NOTE in the header) ----
  await surfaceTab('Terminal').dispatchEvent('click');
  check('Terminal surface is now selected', (await surfaceTab('Terminal').getAttribute('aria-selected')) === 'true');
  check('Terminal: the editor is still open on src/app.ts', await editor('src/app.ts').isVisible());
  check('Terminal: the rail is still open', await rail().isVisible());
  check('Terminal: the rail kept its width', (await railWidth()) === w1, `${await railWidth()} vs ${w1}`);
  check('Terminal: "src" is still selected', (await treeItem('src').getAttribute('aria-selected')) === 'true');
  check('the explorer rail is mounted exactly once', (await page.getByRole('separator', { name: 'Resize files panel' }).count()) === 1);

  await page.keyboard.press('Escape');
  await editor('src/app.ts').waitFor({ state: 'hidden', timeout: 5000 });

  // ---- 3. A terminal runs beside the rail ----
  await page.getByRole('button', { name: 'Open a terminal' }).click({ timeout: 20000 });
  const row = await poll(async () => {
    const t = (await project()).terminals?.[0];
    return t && t.activity?.status === 'idle' ? t : null;
  }, 30000);
  check('a terminal was created and is idle', !!row, JSON.stringify((await project()).terminals?.map(t => t.activity)));
  const xterm = page.locator('.xterm').locator('visible=true').first();
  await xterm.click();
  await page.keyboard.type("echo ('EXPLORER'+'OK')", { delay: 15 });
  await page.keyboard.press('Enter');
  const tail = async () => (await api('GET', `/api/terminal/voice-read?sessionId=${row.id}`)).body?.text ?? '';
  check('the terminal ran a command typed beside the rail', !!(await poll(async () => (await tail()).includes('EXPLOREROK'), 15000)));
  const xb = await xterm.boundingBox();
  const rb = await rail().locator('xpath=..').boundingBox();
  check('the terminal sits to the right of the rail, both on screen',
    !!xb && !!rb && xb.x >= rb.x + rb.width - 2 && await rail().isVisible(), `rail ${JSON.stringify(rb)} xterm ${JSON.stringify(xb)}`);

  // ---- 4. Ctrl+P: not from a focused xterm; yes from elsewhere ----
  await xterm.click();
  await page.keyboard.press('Control+p');
  await sleep(600);
  check('Ctrl+P with the xterm focused does NOT open the palette', (await palette().count()) === 0);

  await page.getByText('we-smoke', { exact: true }).first().click(); // the page header name: focus leaves the xterm
  await page.keyboard.press('Control+p');
  await palette().waitFor({ timeout: 5000 }).catch(() => {});
  check('Ctrl+P with focus outside the xterm opens the palette on Terminal', await palette().isVisible().catch(() => false));
  await palette().getByRole('textbox').fill('package');
  await palette().getByRole('button', { name: /package\.json/ }).first().click({ timeout: 15000 });
  await editor('package.json').waitFor({ timeout: 15000 }).catch(() => {});
  check('a palette pick opens the editor over the terminal', await editor('package.json').isVisible().catch(() => false));
  const stillAlive = (await project()).terminals.find(t => t.id === row.id);
  check('the shell is still alive under the editor', !!stillAlive?.alive);
  await page.keyboard.press('Escape');
  await editor('package.json').waitFor({ state: 'hidden', timeout: 5000 });

  // ---- 5. The Terminal strip's Changes toggle opens the one Changes panel ----
  await page.getByTitle('Toggle the Changes panel').click();
  const changesHeader = page.getByTitle('Close panel');
  check('Terminal: the Changes toggle opens the Changes panel', await changesHeader.isVisible({ timeout: 5000 }).catch(() => false));
  await changesHeader.click();

  // ---- 6. Back to Agent: same rail ----
  await surfaceTab('Agent').click();
  check('Agent again: the rail is open with the same width', (await rail().isVisible()) && (await railWidth()) === w1, `${await railWidth()} vs ${w1}`);
  check('Agent again: one Files toggle and one Changes toggle (no duplicate explorer)',
    (await page.getByTitle('Toggle the Files rail (Ctrl+B)').count()) === 1
      && (await page.getByTitle('Toggle the Changes panel').count()) === 1);

  // ---- 7. Phase B: "Open terminal here" on a subfolder, from the Agent surface ----
  const before = (await project()).terminals.map(t => t.id);
  await treeItem('src').click({ button: 'right' });
  await page.getByRole('button', { name: 'Open terminal here' }).click({ timeout: 5000 });
  const here = await poll(async () => {
    const t = (await project()).terminals.find(x => !before.includes(x.id));
    return t && t.activity?.status === 'idle' ? t : null;
  }, 30000);
  const wsDir = (await api('GET', `/api/workspaces/${wsId}`)).body?.directory;
  check('Open terminal here: a new terminal whose cwd is the folder', !!here && here.cwd === path.join(wsDir, 'src'), `${here?.cwd} vs ${path.join(wsDir ?? '', 'src')}`);
  check('Open terminal here: the page switched to the Terminal surface', (await surfaceTab('Terminal').getAttribute('aria-selected')) === 'true');
  const tailOf = async (id) => (await api('GET', `/api/terminal/voice-read?sessionId=${id}`)).body?.text ?? '';
  const promptLine = await poll(async () => (await tailOf(here.id)).split('\n').find(l => /^PS .*>/.test(l)), 15000);
  check('Open terminal here: its prompt is in <project>\\src', !!promptLine && promptLine.startsWith(`PS ${path.join(wsDir, 'src')}>`), JSON.stringify(promptLine));
  check('Open terminal here: the new terminal is the one in front',
    (await page.locator(`[role="tab"][data-terminal-id="${here.id}"]`).first().getAttribute('aria-selected')) === 'true');

  // ---- 8. The server refuses a folder outside the project, and spawns nothing ----
  const nBefore = (await project()).terminals.length;
  const out = await api('POST', `/api/terminal/projects/${wsId}/terminals`, { subdir: '../elsewhere' });
  check('a terminal in "../elsewhere" is refused 400 bad_subdir', out.status === 400 && out.body?.code === 'bad_subdir', JSON.stringify(out));
  check('and no terminal was added', (await project()).terminals.length === nBefore);

  // ---- 9. Drag a file from the tree onto the terminal: its quoted path, no Enter ----
  const visibleXterm = page.locator('.xterm').locator('visible=true').first();
  await treeItem('package.json').dragTo(visibleXterm);
  // The path is joined with the workspace record's OWN separator (it stores
  // `C:/...`), so compare with separators folded; PowerShell takes either.
  const fold = (s) => s.replace(/\\/g, '/');
  const quoted = fold(`'${path.join(wsDir, 'package.json')}'`);
  const typed = await poll(async () => fold((await tailOf(here.id)).replace(/\n/g, '')).includes(quoted), 10000);
  check('a dropped file types its quoted ABSOLUTE path at the prompt', typed, JSON.stringify((await tailOf(here.id)).slice(-300)));
  await sleep(1500);
  const after = (await project()).terminals.find(t => t.id === here.id);
  check('the drop pressed no Enter (no command finished in that shell)', after?.activity?.lastFinish === null && after?.activity?.status === 'idle', JSON.stringify(after?.activity));

  check('no console errors during the run', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
} catch (err) {
  check('harness ran to completion', false, err.stack ?? err.message);
  if (page) {
    const shot = path.join(os.tmpdir(), 'exsecai-wesmoke-failure.png');
    await page.screenshot({ path: shot }).catch(() => {});
    console.log(`screenshot: ${shot}`);
  }
  console.log('\n--- server log tail ---\n' + serverLog.slice(-2500));
} finally {
  if (browser) await browser.close().catch(() => {});
  try {
    if (wsId) for (const t of (await project()).terminals ?? []) await api('DELETE', `/api/terminal/sessions/${t.id}`);
  } catch { /* server already gone */ }
  if (child && child.exitCode === null) await killServer().catch((e) => console.log(`cleanup: ${e.message}`));
  for (const dir of [dataRoot, wsRoot]) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch (e) { console.log(`cleanup: could not remove ${dir}: ${e.message}`); }
  }
}

console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
