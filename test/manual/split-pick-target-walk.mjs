// UI walk of "click a side of the split, then pick from the navigator what that side shows",
// in a real browser against a THROWAWAY dashboard. Never :3001: the chat panel WRITES
// chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/split-pick-target-walk.mjs [--keep]
//
//   --keep   leave the throwaway data root on disk (path printed)
//
// Desktop 1600x900, full screen, navigator open. A: Alpha LEFT + pinned General Gamma RIGHT,
// click the right transcript, pick workspace chat Beta. B: same, pick General Delta. C: click
// right, click back left, pick: replaces LEFT. D: Beta LEFT + terminal RIGHT, click the
// terminal, pick Delta. E: no page errors or 5xx. Starts one real shell on the throwaway root;
// sends nothing to a model. Screenshots go to $TEMP/split-pick-target-walk/. Exit 1 on failure.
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
const shots = path.join(os.tmpdir(), 'split-pick-target-walk');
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
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-pickwalk-'));
const cfg = path.join(dataRoot, 'CONFIG');
fs.mkdirSync(cfg, { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'CHAT-SESSIONS'), { recursive: true });
const iso = (ms) => new Date(ms).toISOString();
const generalIds = {};
for (const [i, name] of ['Alpha', 'Gamma', 'Delta'].entries()) {
  const t = NOW - (i + 1) * 60e3;
  const id = `chat-${t}-${name.toLowerCase()}`;
  generalIds[name] = id;
  fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', `${id}.json`), JSON.stringify({
    id, title: `${name} chat`, titleSource: 'user', createdAt: t - 120e3, updatedAt: t,
    messages: [
      { id: `msg-${t}-u`, role: 'user', content: `Hello ${name.toLowerCase()}`, timestamp: t - 30e3 },
      { id: `msg-${t}-a`, role: 'assistant', content: `${name} here.`, timestamp: t },
    ],
  }, null, 2));
}
const wsId = 'fw-walk01';
const wsDir = path.join(dataRoot, 'ws', 'Walk-project');
const betaId = `ac-${(NOW - 1e6).toString(36)}-walk`;
{
  const t = NOW - 3600e3;
  const chatDir = path.join(wsDir, '.exsecai', 'agent', betaId);
  fs.mkdirSync(chatDir, { recursive: true });
  fs.writeFileSync(path.join(chatDir, 'chat.json'), JSON.stringify({
    id: betaId, title: 'Beta chat', backend: 'pi', model: null, contextLevel: null, claudeSessionId: null,
    pinned: false, archived: false, fastOverride: null, createdAt: iso(t - 600e3), updatedAt: iso(t),
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(chatDir, 'events.jsonl'), [
    { type: 'user_message', text: 'Hello beta', id: 'am-u1', ts: iso(t - 300e3) },
    { type: 'assistant_message', text: 'Beta here.', id: 'am-a1', ts: iso(t) },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
}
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

  const made = await api('POST', `/api/terminal/projects/${wsId}/terminals`, { name: 'server' });
  if (made.status !== 201) throw new Error(`create terminal ${made.status}: ${made.text}`);
  const termId = made.body.id;
  const termKey = `terminal:${wsId}/${termId}`;

  await sleep(12_000); // the dashboard's boot kills orphaned headless Chromium
  browser = await chromium.launch();
  const errors = [];

  const betaTab = { kind: 'agent', workspaceId: wsId, chatId: betaId };
  const SPLIT_A = { // Alpha focused LEFT (main), General Gamma pinned RIGHT
    tabs: [], activeKey: 'main', split: { open: true, otherKey: `general:${generalIds.Gamma}`, side: 'left' },
  };
  const SPLIT_D = { // Beta focused LEFT, terminal RIGHT
    tabs: [betaTab, { kind: 'terminal', projectId: wsId, id: termId }], activeKey: `agent:${wsId}/${betaId}`,
    split: { open: true, otherKey: termKey, side: 'left' },
  };

  // A fresh context per scenario, seeded server-side BEFORE the page loads.
  async function start(chatTabs, mainChatName) {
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
    await page.addInitScript(([id]) => {
      localStorage.setItem('theme', 'midnight');
      localStorage.setItem('secretary-panel-mode', 'fullscreen');
      sessionStorage.setItem('secretary-main-chat-id', id);
    }, [generalIds[mainChatName]]);
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
    await page.locator('[data-chat-panel-open]').first().waitFor({ timeout: 30_000 });
    await sleep(3000);
  }
  const panes = () => page.locator('[data-split-pane]:not(.hidden)');
  const pane = (side) => page.locator(`[data-split-pane="${side}"]:not(.hidden)`);
  // What each visible pane shows: the seeded "<Name> here." line, or "terminal".
  const contents = async () => {
    const out = {};
    for (const el of await panes().all()) {
      const side = await el.getAttribute('data-split-pane');
      const txt = await el.innerText().catch(() => '');
      const m = /(Alpha|Beta|Gamma|Delta) here\./.exec(txt);
      const isTerm = (await el.locator('.xterm').count()) > 0;
      out[side] = m ? m[1] : isTerm ? 'terminal' : `?(${txt.replace(/\s+/g, ' ').slice(0, 40)})`;
    }
    return out;
  };
  const target = async () => {
    for (const el of await panes().all()) if ((await el.getAttribute('data-pick-target')) === 'true') return el.getAttribute('data-split-pane');
    return 'none';
  };
  const focused = async () => {
    for (const el of await panes().all()) if ((await el.getAttribute('data-focused')) === 'true') return el.getAttribute('data-split-pane');
    return 'none';
  };
  const until = async (pred, ms = 12_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return true; await sleep(300); } return false; };
  const show = (c) => JSON.stringify(c);
  const row = (key) => page.locator(`aside [data-chat-key="${key}"][role="button"]`).first();
  const shot = (n) => page.screenshot({ path: path.join(shots, `${n}.png`) });
  const settled = async (want) => until(async () => { const c = await contents(); return Object.entries(want).every(([k, v]) => c[k] === v); });

  // ---- A
  await start(SPLIT_A, 'Alpha');
  let c = await contents();
  await shot('A1-start');
  check('A: start: Alpha LEFT, Gamma RIGHT', c.left === 'Alpha' && c.right === 'Gamma', show(c));
  await pane('right').getByText('Gamma here.').first().click();
  await sleep(1200);
  c = await contents();
  await shot('A2-clicked-right');
  const tA = await target();
  check('A: a click in the RIGHT transcript moves the pick target right', tA === 'right', `target=${tA} focused=${await focused()}`);
  check('A: ...and the left still shows Alpha (nothing swapped)', c.left === 'Alpha', show(c));
  await row(`${wsId}/${betaId}`).click();
  await settled({ right: 'Beta' });
  c = await contents();
  await shot('A3-picked-beta');
  check('A: picking workspace chat Beta shows it RIGHT, Alpha stays LEFT', c.right === 'Beta' && c.left === 'Alpha', show(c));

  // ---- B
  await start(SPLIT_A, 'Alpha');
  await pane('right').getByText('Gamma here.').first().click();
  await sleep(1200);
  await row(`general/${generalIds.Delta}`).click();
  await settled({ right: 'Delta' });
  c = await contents();
  await shot('B-picked-delta');
  check('B: picking General Delta shows it RIGHT, Alpha stays LEFT', c.right === 'Delta' && c.left === 'Alpha', show(c));

  // ---- C
  await start(SPLIT_A, 'Alpha');
  await pane('right').getByText('Gamma here.').first().click();
  await sleep(1000);
  const tR = await target();
  await pane('left').getByText('Alpha here.').first().click();
  await sleep(1200);
  const tL = await target();
  await shot('C1-clicked-back-left');
  check('C: click right then back left: pick target returns left', tR === 'right' && tL === 'left', `after right=${tR}, after left=${tL}`);
  await row(`general/${generalIds.Delta}`).click();
  await settled({ left: 'Delta' });
  c = await contents();
  await shot('C2-picked-delta');
  check('C: a pick replaces the LEFT side and the right keeps Gamma', c.left === 'Delta' && c.right === 'Gamma', show(c));

  // ---- D
  await start(SPLIT_D, 'Alpha');
  c = await contents();
  await shot('D1-start');
  check('D: start: Beta LEFT, terminal RIGHT', c.left === 'Beta' && c.right === 'terminal', show(c));
  await pane('right').locator('.xterm').first().click();
  await sleep(1200);
  const tD = await target();
  await shot('D2-clicked-terminal');
  check('D: a click in the terminal pane moves the pick target right', tD === 'right', `target=${tD} focused=${await focused()}`);
  await row(`general/${generalIds.Delta}`).click();
  await settled({ right: 'Delta' });
  c = await contents();
  await shot('D3-picked-delta');
  check('D: picking a chat shows it RIGHT, Beta stays LEFT', c.right === 'Delta' && c.left === 'Beta', show(c));

  check('E: no page errors or 5xx', errors.length === 0, errors.slice(0, 3).join(' | '));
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
