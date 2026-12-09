// UI walk of TWO TERMINALS side by side in the chat split view
// (docs/plans/2026-11-09-two-terminal-panes.md) in a real browser against a THROWAWAY
// dashboard. Never :3001: the chat panel WRITES chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/two-terminal-panes-walk.mjs [--keep]
//
//   --keep   leave the throwaway data root on disk (path printed)
//
// Desktop 1600x900, full screen, navigator open. A: terminals of General and the workspace
// split, a marker typed in each stays in its own pane. B: focus follows the pressed pane.
// C: reload restores both on their sides. D: chat|terminal, a second terminal of the same
// project picked: that pane shows two xterms, the chat side keeps the chat, a notice says so.
// E: docked shows one pane. F: no page errors or 5xx. Starts real shells on the throwaway
// root (types echo markers); sends nothing to a model. Screenshots go to
// $TEMP/two-terminal-panes-walk/. Exit 1 on failure.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { killDataRootProcesses } from './kill-data-root-processes.mjs';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLIENT = path.join(CODE_ROOT, 'scripts', 'dashboard', 'client');
const KEEP = process.argv.includes('--keep');
const shots = path.join(os.tmpdir(), 'two-terminal-panes-walk');
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

// ---------------------------------------------------------------- seed
const NOW = Date.now();
const vitePort = await freePort();
const port = await freePort();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-twoterm-'));
const cfg = path.join(dataRoot, 'CONFIG');
fs.mkdirSync(cfg, { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'CHAT-SESSIONS'), { recursive: true });
const iso = (ms) => new Date(ms).toISOString();
const alphaId = `chat-${NOW - 60e3}-alpha`;
{
  const t = NOW - 60e3;
  fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', `${alphaId}.json`), JSON.stringify({
    id: alphaId, title: 'Alpha chat', titleSource: 'user', createdAt: t - 120e3, updatedAt: t,
    messages: [
      { id: `msg-${t}-u`, role: 'user', content: 'Hello alpha', timestamp: t - 30e3 },
      { id: `msg-${t}-a`, role: 'assistant', content: 'Alpha here.', timestamp: t },
    ],
  }, null, 2));
}
const wsId = 'fw-walk01';
const wsDir = path.join(dataRoot, 'ws', 'Walk-project');
fs.mkdirSync(wsDir, { recursive: true });
fs.writeFileSync(path.join(cfg, 'workspaces.json'), JSON.stringify({ workspaces: {
  [wsId]: { id: wsId, name: 'Walk project', directory: wsDir.replace(/\\/g, '/'), createdAt: iso(NOW - 9e9), lastOpenedAt: iso(NOW - 3600e3), model: null, agent: null, color: '#3b82f6' },
} }, null, 2) + '\n');
const PANES = { fullscreen: { leftOpen: true, rightOpen: false, leftWidth: 260 } };
fs.writeFileSync(path.join(cfg, 'advanced-settings.json'), JSON.stringify({ chat_panes: PANES }, null, 2));

// ---------------------------------------------------------------- stack
const procs = [];
const logs = { server: '', vite: '' };
function run(name, cmd, args, opts) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...opts });
  p.stdout.on('data', (d) => { logs[name] += d; });
  p.stderr.on('data', (d) => { logs[name] += d; });
  procs.push(p);
  return p;
}
async function waitHttp(url, ms = 120_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if ((await fetch(url)).ok) return; } catch { /* not yet */ }
    await sleep(400);
  }
  throw new Error(`${url} did not answer`);
}
const api = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, body: json, text };
};

let browser;
let page;
let ctx;
const origin = `http://127.0.0.1:${vitePort}`;
try {
  run('server', process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js'), `--data-root=${dataRoot}`], {
    cwd: CODE_ROOT, env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(port), HTTPS_PORT: String(port + 1), NODE_ENV: 'test' },
  });
  await waitHttp(`http://127.0.0.1:${port}/api/tasks`);
  run('vite', process.execPath, [path.join(CLIENT, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(vitePort), '--strictPort'], {
    cwd: CLIENT, env: { ...process.env, PORT: String(port), HTTPS_PORT: String(port + 1) },
  });
  await waitHttp(`${origin}/`);
  console.log(`dashboard :${port}, vite :${vitePort}, data root ${dataRoot}\n`);

  const mk = async (project, name) => {
    const made = await api('POST', `/api/terminal/projects/${project}/terminals`, { name });
    if (made.status !== 201) throw new Error(`create terminal ${project}/${name} ${made.status}: ${made.text}`);
    return made.body.id;
  };
  const idG = await mk('general', 'gen-shell');
  const idW = await mk(wsId, 'ws-shell');
  const idW2 = await mk(wsId, 'ws-logs');
  const gTab = { kind: 'terminal', projectId: 'general', id: idG };
  const wTab = { kind: 'terminal', projectId: wsId, id: idW };
  const gKey = `terminal:general/${idG}`;
  const wKey = `terminal:${wsId}/${idW}`;
  const SPLIT_A = { tabs: [gTab, wTab], activeKey: gKey, split: { open: true, otherKey: wKey, side: 'left' } };
  const SPLIT_D = { tabs: [wTab], activeKey: 'main', split: { open: true, otherKey: wKey, side: 'left' } };

  await sleep(12_000); // the dashboard's boot kills orphaned headless Chromium
  browser = await chromium.launch();
  const errors = [];

  async function openPanel() {
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
    await page.locator('[data-chat-panel-open]').first().waitFor({ timeout: 30_000 });
    await sleep(3000);
  }
  // A fresh context per scenario, seeded server-side BEFORE the page loads.
  async function start(chatTabs, mode = 'fullscreen') {
    await ctx?.close();
    const put = await api('PUT', '/api/settings', { chat_tabs: chatTabs, chat_panes: PANES });
    if (put.status !== 200) throw new Error(`seed settings ${put.status}: ${put.text}`);
    ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('response', (r) => {
      const u = new URL(r.url()).pathname;
      if (r.status() >= 500 && u !== '/api/verses/random') errors.push(`http ${r.status()} ${r.request().method()} ${u}`);
    });
    await page.addInitScript(([id, m]) => {
      localStorage.setItem('theme', 'midnight');
      localStorage.setItem('secretary-panel-mode', m);
      sessionStorage.setItem('secretary-main-chat-id', id);
    }, [alphaId, mode]);
    await openPanel();
  }
  const panes = () => page.locator('[data-split-pane]:not(.hidden)');
  const pane = (side) => page.locator(`[data-split-pane="${side}"]:not(.hidden)`);
  const focused = async () => {
    const out = {};
    for (const el of await panes().all()) out[await el.getAttribute('data-split-pane')] = await el.getAttribute('data-focused');
    return out;
  };
  const until = async (pred, ms = 12_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return true; await sleep(300); } return false; };
  const row = (key) => page.locator(`aside [data-chat-key="${key}"][role="button"]`).first();
  const shot = (n) => page.screenshot({ path: path.join(shots, `${n}.png`) });
  const shellText = async (id) => (await api('GET', `/api/terminal/voice-read?sessionId=${id}`)).body?.text ?? '';
  const xterms = (side) => pane(side).locator('.xterm').count();

  // ---- A
  await start(SPLIT_A);
  await shot('A1-start');
  const nL = await xterms('left');
  const nR = await xterms('right');
  check('A: both panes show an xterm (General left, workspace right)', nL === 1 && nR === 1, `left=${nL} right=${nR}`);
  await pane('left').locator('.xterm').first().click();
  await sleep(600);
  await page.keyboard.type('echo AAA111', { delay: 15 });
  await page.keyboard.press('Enter');
  await pane('right').locator('.xterm').first().click();
  await sleep(600);
  await page.keyboard.type('echo BBB222', { delay: 15 });
  await page.keyboard.press('Enter');
  const got = await until(async () => (await shellText(idG)).includes('AAA111') && (await shellText(idW)).includes('BBB222'), 15_000);
  await sleep(1000);
  await shot('A2-typed');
  const tG = await shellText(idG);
  const tW = await shellText(idW);
  check('A: each shell received its own marker', got, `left shell has AAA111=${tG.includes('AAA111')}, right shell has BBB222=${tW.includes('BBB222')}`);
  check('A: no marker crossed over (shell text)', !tG.includes('BBB222') && !tW.includes('AAA111'), `left has BBB222=${tG.includes('BBB222')}, right has AAA111=${tW.includes('AAA111')}`);

  // ---- B
  const fR = await focused();
  check('B: after clicking the right pane it is focused and the left is not', fR.right === 'true' && fR.left === 'false', JSON.stringify(fR));
  await pane('left').locator('.xterm').first().click();
  await sleep(600);
  const fL = await focused();
  check('B: clicking the left pane moves focus back', fL.left === 'true' && fL.right === 'false', JSON.stringify(fL));
  await pane('right').locator('.xterm').first().click();
  await sleep(1500); // let the saved split catch up with the focus change

  // ---- C
  const saved = (await api('GET', '/api/settings')).body?.chat_tabs;
  const savedStr = JSON.stringify(saved ?? {});
  check('C: GET /api/settings chat_tabs names both terminals', savedStr.includes(gKey) && savedStr.includes(wKey), JSON.stringify(saved));
  await openPanel();
  const back = await until(async () => (await xterms('left')) === 1 && (await xterms('right')) === 1, 15_000);
  await shot('C-reloaded');
  console.log('after reload, saved chat_tabs =', JSON.stringify((await api('GET', '/api/settings')).body?.chat_tabs));
  // Which terminal is on which side: type a probe in the left pane and see which shell gets it.
  let leftIsG = false;
  if (back) {
    await pane('left').locator('.xterm').first().click();
    await sleep(600);
    await page.keyboard.type('echo LEFTPROBE', { delay: 15 });
    await page.keyboard.press('Enter');
    await until(async () => (await shellText(idG)).includes('LEFTPROBE') || (await shellText(idW)).includes('LEFTPROBE'), 10_000);
    leftIsG = (await shellText(idG)).includes('LEFTPROBE') && !(await shellText(idW)).includes('LEFTPROBE');
  }
  check('C: a reload restores both terminals on the same sides', back && leftIsG, `two xterms=${back} (left=${await xterms('left')} right=${await xterms('right')}), left pane is the General shell=${leftIsG}`);

  // ---- D
  await start(SPLIT_D);
  await shot('D1-start');
  const d0 = { left: await xterms('left'), right: await xterms('right') };
  check('D: start: chat LEFT, workspace terminal RIGHT', d0.left === 0 && d0.right === 1 && (await pane('left').innerText()).includes('Alpha here.'), JSON.stringify(d0));
  await pane('left').getByText('Alpha here.').first().click();
  await sleep(1000);
  await row(`${wsId}/terminal:${idW2}`).click();
  const two = await until(async () => (await xterms('right')) === 2, 15_000);
  await sleep(1500);
  await shot('D2-picked-second');
  const d1 = { left: await xterms('left'), right: await xterms('right') };
  check('D: the terminal pane now shows two xterms side by side', two, JSON.stringify(d1));
  check('D: the chat side still shows the chat', (await pane('left').innerText()).includes('Alpha here.') && d1.left === 0, JSON.stringify(d1));
  const notice = await page.locator('[aria-label="Chat notices"]').innerText().catch(() => '');
  check('D: the chat notice mentions "side by side"', notice.includes('side by side'), JSON.stringify(notice.slice(0, 120)));

  // ---- E
  await start(SPLIT_A, 'docked');
  await sleep(1000);
  await shot('E-docked');
  check('E: docked shows one pane', (await panes().count()) === 1, `visible panes=${await panes().count()}`);

  check('F: no page errors or 5xx', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (err) {
  check('walk ran to the end', false, err.stack?.split('\n').slice(0, 3).join(' / '));
  await page?.screenshot({ path: path.join(shots, '00-failed.png') }).catch(() => {});
  console.log(logs.server.slice(-1500), '\n---\n', logs.vite.slice(-1500));
} finally {
  await browser?.close();
  for (const p of procs) if (p.exitCode === null) p.kill();
  await sleep(1500);
  const leaked = await killDataRootProcesses(dataRoot);
  if (leaked.length) console.log(`cleanup: stopped ${leaked.length} process(es) left on the throwaway root (terminal host)`);
  await sleep(500);
  fs.writeFileSync(path.join(shots, 'server.log'), logs.server);
  if (KEEP) console.log(`kept data root ${dataRoot}`); else fs.rmSync(dataRoot, { recursive: true, force: true });
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed; screenshots in ${shots}`);
  process.exit(failed ? 1 : 0);
}
