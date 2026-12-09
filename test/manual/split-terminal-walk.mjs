// UI walk of a TERMINAL PANE in the chat split view
// (docs/plans/2026-11-09-split-terminal-pane.md) in a real browser, against a THROWAWAY
// dashboard. Never :3001: the chat panel WRITES chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/split-terminal-walk.mjs [--keep]
//
//   --keep   leave the throwaway data root on disk (path printed)
//
// Starts ONE real shell on the throwaway root (it types one echo) and sends nothing to a
// model. Screenshots go to $TEMP/split-terminal-walk/. Exit 1 when any check fails.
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
const shots = path.join(os.tmpdir(), 'split-terminal-walk');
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
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-splitterm-'));
const cfg = path.join(dataRoot, 'CONFIG');
fs.mkdirSync(cfg, { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'CHAT-SESSIONS'), { recursive: true });
const iso = (ms) => new Date(ms).toISOString();
const generalId = `chat-${NOW - 600e3}-walkg1`;
fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', `${generalId}.json`), JSON.stringify({
  id: generalId, title: 'Fix login bug', titleSource: 'user', createdAt: NOW - 700e3, updatedAt: NOW - 600e3,
  messages: [
    { id: 'msg-u', role: 'user', content: 'About Fix login bug', timestamp: NOW - 650e3 },
    { id: 'msg-a', role: 'assistant', content: 'Here you go.', timestamp: NOW - 600e3 },
  ],
}, null, 2));
const wsId = 'fw-walk01';
const wsDir = path.join(dataRoot, 'ws', 'Walk-project');
const agentChatId = `ac-${(NOW - 1e6).toString(36)}-walk`;
{
  const t = NOW - 3600e3;
  const chatDir = path.join(wsDir, '.exsecai', 'agent', agentChatId);
  fs.mkdirSync(chatDir, { recursive: true });
  fs.writeFileSync(path.join(chatDir, 'chat.json'), JSON.stringify({
    id: agentChatId, title: 'Redesign', backend: 'pi', model: null, contextLevel: null, claudeSessionId: null,
    pinned: false, archived: false, fastOverride: null, createdAt: iso(t - 600e3), updatedAt: iso(t),
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(chatDir, 'events.jsonl'), [
    { type: 'user_message', text: 'Redesign the header', id: 'am-u1', ts: iso(t - 300e3) },
    { type: 'assistant_message', text: 'Done.', id: 'am-a1', ts: iso(t) },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
}
fs.writeFileSync(path.join(cfg, 'workspaces.json'), JSON.stringify({ workspaces: {
  [wsId]: { id: wsId, name: 'Walk project', directory: wsDir.replace(/\\/g, '/'), createdAt: iso(NOW - 9e9), lastOpenedAt: iso(NOW - 3600e3), model: null, agent: null, color: '#3b82f6' },
} }, null, 2) + '\n');
fs.writeFileSync(path.join(cfg, 'advanced-settings.json'), JSON.stringify({
  chat_panes: { fullscreen: { leftOpen: true, rightOpen: false, leftWidth: 260 } },
}, null, 2));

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
async function until(pred, ms = 10_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pred()) return true; await sleep(300); }
  return false;
}

let browser;
let page;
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
  const termRow = `${wsId}/terminal:${termId}`;

  // The dashboard's boot kills orphaned headless Chromium (core/browser-cleanup.js); wait it out.
  await sleep(12_000);
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    const p = new URL(r.url()).pathname;
    if (r.status() >= 500 && p !== '/api/verses/random') errors.push(`http ${r.status()} ${r.request().method()} ${p}`);
  });
  await page.addInitScript(([chatId]) => {
    if (!localStorage.getItem('theme')) localStorage.setItem('theme', 'midnight');
    if (!localStorage.getItem('secretary-panel-mode')) localStorage.setItem('secretary-panel-mode', 'fullscreen');
    sessionStorage.setItem('secretary-main-chat-id', chatId);
  }, [generalId]);
  const shot = async (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });
  const visiblePanes = () => page.locator('[data-split-pane]:not(.hidden)');
  const terminalPane = () => page.locator('[data-split-pane]:not(.hidden)').filter({ has: page.locator('.xterm') });
  const openPanel = async () => {
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
    await page.locator('[data-chat-panel-open]').first().waitFor({ timeout: 30_000 });
    await sleep(3000);
  };

  await openPanel();
  // Open the project chat, then Ctrl+click the terminal row (AC1).
  await page.locator('aside').getByText('Redesign', { exact: true }).first().click();
  await sleep(2500);
  await page.locator(`aside [data-chat-key="${termRow}"]`).first().click({ modifiers: ['Control'] });
  const two = await until(async () => (await visiblePanes().count()) === 2);
  await sleep(1500);
  await shot('01-terminal-beside-chat');
  check('AC1: Ctrl+click on a terminal row shows it beside the chat', two && (await terminalPane().count()) === 1);
  check('AC1: the chat keeps focus', (await terminalPane().getAttribute('data-focused')) === 'false');
  const box = await terminalPane().boundingBox();
  check('AC4: the terminal fits its pane (about half the width)', !!box && box.width > 300 && box.width < 800, box ? `w=${Math.round(box.width)}` : 'no box');

  // AC3/AC4: a press focuses the terminal; typing reaches the same live shell.
  await terminalPane().locator('.xterm').first().click();
  await sleep(800);
  check('AC3: a press in the terminal pane focuses it', (await terminalPane().getAttribute('data-focused')) === 'true');
  await page.keyboard.type('echo split-walk-ok', { delay: 15 });
  await page.keyboard.press('Enter');
  const echoed = await until(async () => ((await api('GET', `/api/terminal/voice-read?sessionId=${termId}`)).body?.text ?? '').includes('split-walk-ok'), 15_000);
  await shot('02-typed');
  check('AC4: typing in the terminal pane reaches the shell', echoed);

  // AC5: saved server-side, restored on reload.
  const savedTabs = (await api('GET', '/api/settings')).body?.chat_tabs;
  check('AC5: the split with its terminal is saved', JSON.stringify(savedTabs ?? {}).includes(`terminal:${wsId}/${termId}`), JSON.stringify(savedTabs?.split ?? null));
  await openPanel();
  const restored = await until(async () => (await visiblePanes().count()) === 2 && (await terminalPane().count()) === 1, 15_000);
  await shot('03-reloaded');
  check('AC5: a reload restores the terminal beside the chat', restored);

  // AC7: docked shows the focused pane alone.
  await page.evaluate(() => localStorage.setItem('secretary-panel-mode', 'docked'));
  await openPanel();
  await sleep(1000);
  await shot('04-docked');
  check('AC7: docked shows one pane', (await visiblePanes().count()) === 1);
  await page.evaluate(() => localStorage.setItem('secretary-panel-mode', 'fullscreen'));

  // AC6: the remembered terminal is closed elsewhere -> the chat alone, no error.
  const closed = await api('DELETE', `/api/terminal/sessions/${termId}`);
  check('(setup) the terminal closes over REST', closed.status < 300, String(closed.status));
  await openPanel();
  const single = await until(async () => (await visiblePanes().count()) === 1, 15_000);
  await shot('05-terminal-gone');
  check('AC6: a remembered terminal that is gone leaves one chat', single);

  check('no page errors or 5xx', errors.length === 0, errors.slice(0, 3).join(' | '));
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
