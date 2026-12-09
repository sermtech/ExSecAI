// UI walk of three chat-navigation gestures (2026-11-09), in a real browser against a
// THROWAWAY dashboard. Never :3001: the chat panel WRITES chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/chat-nav-gestures-walk.mjs [--keep]
//
//   --keep   leave the throwaway data root on disk (path printed)
//
// Phone (430x900, touch): HOLD the bottom bar's Chat tab opens the "Open chats" sheet and the
// panel stays open; a plain tap still toggles; a sideways finger swipe on the chat header steps to
// the next / previous open chat (a short one does nothing). Desktop full screen: Alt+] / Alt+[ step
// through the open chats and wrap. Fingers are CDP touch events (page.mouse is pointerType 'mouse',
// which the gestures ignore). The two open chats are General (main) and one seeded workspace chat,
// saved in chat_tabs. Sends nothing to a model.
// Screenshots go to $TEMP/chat-nav-gestures-walk/. Exit 1 when any check fails.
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
const shots = path.join(os.tmpdir(), 'chat-nav-gestures-walk');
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
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-gesturewalk-'));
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
const agentChatId = `ac-${(NOW - 1e6).toString(36)}-walk`;
{
  const t = NOW - 3600e3;
  const chatDir = path.join(wsDir, '.exsecai', 'agent', agentChatId);
  fs.mkdirSync(chatDir, { recursive: true });
  fs.writeFileSync(path.join(chatDir, 'chat.json'), JSON.stringify({
    id: agentChatId, title: 'Beta chat', backend: 'pi', model: null, contextLevel: null, claudeSessionId: null,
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
// Two open chats: main (General) and the workspace chat, as the server-side saved tab set.
fs.writeFileSync(path.join(cfg, 'advanced-settings.json'), JSON.stringify({
  chat_tabs: { tabs: [{ kind: 'agent', workspaceId: wsId, chatId: agentChatId }], activeKey: 'main' },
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
  await sleep(12_000); // the dashboard's boot kills orphaned headless Chromium
  browser = await chromium.launch();
  const errors = [];

  async function openPanel(ctxOpts, mode, openIt) {
    const ctx = await browser.newContext(ctxOpts);
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    p.on('response', (r) => {
      const u = new URL(r.url()).pathname;
      if (r.status() >= 500 && u !== '/api/verses/random') errors.push(`http ${r.status()} ${r.request().method()} ${u}`);
    });
    await p.addInitScript(([id, m]) => {
      localStorage.setItem('theme', 'midnight');
      if (m) localStorage.setItem('secretary-panel-mode', m);
      sessionStorage.setItem('secretary-main-chat-id', id);
    }, [alphaId, mode]);
    await p.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    if (openIt) {
      await p.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
      await p.getByText('Hello alpha').first().waitFor({ timeout: 30_000 });
    }
    await sleep(1500);
    return p;
  }
  // Which chat is in front: the selected tab, else the visible chat header's text and button labels.
  const front = async (p) => p.evaluate(() => {
    const sel = document.querySelector('[role="tablist"][aria-label="Open chats"] [role="tab"][aria-selected="true"]');
    if (sel) return (sel.getAttribute('aria-label') ?? '') + ' ' + sel.textContent;
    for (const h of document.querySelectorAll('[data-chat-header]')) {
      const r = h.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return h.textContent + ' ' + [...h.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join(' ');
    }
    return '';
  });
  const isAlpha = (s) => /Alpha chat/.test(s);
  const isBeta = (s) => /Beta chat/.test(s);
  const touch = async (cdp, type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  async function swipe(p, from, dx, dy = 0) {
    const cdp = await p.context().newCDPSession(p);
    await touch(cdp, 'touchStart', [{ x: from.x, y: from.y }]);
    const steps = 6;
    for (let i = 1; i <= steps; i++) await touch(cdp, 'touchMove', [{ x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps }]);
    await touch(cdp, 'touchEnd', []);
    await sleep(900);
  }

  // ---- phone
  page = await openPanel({ viewport: { width: 430, height: 900 }, hasTouch: true, isMobile: true }, null, false);
  const chatTab = page.getByRole('button', { name: /^Chat.*hold for open chats/ });
  check('phone: the bottom bar Chat tab is named with its hold hint', (await chatTab.count()) === 1);
  const tabBox = await chatTab.boundingBox();
  const tabPt = { x: tabBox.x + tabBox.width / 2, y: tabBox.y + tabBox.height / 2 };
  const pressed = () => chatTab.getAttribute('aria-pressed');
  check('phone: the panel starts closed', (await pressed()) === 'false');

  const cdp = await page.context().newCDPSession(page);
  await touch(cdp, 'touchStart', [tabPt]);
  await sleep(800);
  await touch(cdp, 'touchEnd', []);
  await sleep(900);
  await page.screenshot({ path: path.join(shots, '01-phone-long-press.png') });
  const sheet = page.getByRole('dialog', { name: 'Open chats' });
  check('long-press: the "Open chats" dialog is visible', await sheet.isVisible().catch(() => false));
  check('long-press: the panel is open and the release click did not close it', (await pressed()) === 'true', `aria-pressed=${await pressed()}`);
  await page.keyboard.press('Escape');
  await sleep(700);
  console.log(`      (sheet still visible after Escape: ${await sheet.isVisible().catch(() => false)})`);

  // plain tap: toggles
  const before = await pressed();
  await chatTab.tap();
  await sleep(700);
  const afterOne = await pressed();
  await chatTab.tap();
  await sleep(900);
  const afterTwo = await pressed();
  await page.screenshot({ path: path.join(shots, '02-phone-tap.png') });
  check('tap: a plain tap toggles the panel each time', before !== afterOne && afterOne !== afterTwo && afterTwo === 'true', `${before} -> ${afterOne} -> ${afterTwo}`);
  check('tap: a plain tap did not open the Open chats dialog', !(await sheet.isVisible().catch(() => false)));

  // header swipe
  await page.getByText('Hello alpha').first().waitFor({ timeout: 15_000 });
  const hb = await page.locator('[data-chat-header]:visible').first().boundingBox();
  const y = hb.y + hb.height / 2;
  await page.evaluate(() => {
    window.__ev = [];
    const h = [...document.querySelectorAll('[data-chat-header]')].find((e) => e.getBoundingClientRect().width > 0);
    for (const t of ['pointerdown', 'pointerup', 'pointercancel']) h.addEventListener(t, (e) => window.__ev.push(`${t}:${e.pointerType}`), true);
  });
  const f0 = await front(page);
  check('swipe: the panel starts on Alpha chat (main)', isAlpha(f0), f0.slice(0, 80));
  await swipe(page, { x: hb.x + hb.width * 0.85, y }, -30, 4);
  const fShort = await front(page);
  check('swipe: a short (30px) swipe changes nothing', isAlpha(fShort), fShort.slice(0, 80));
  await swipe(page, { x: hb.x + hb.width * 0.85, y }, -180, 6);
  await page.screenshot({ path: path.join(shots, '03-phone-swiped-left.png') });
  const f1 = await front(page);
  const evs = await page.evaluate(() => `${window.__ev.join(',')} touch-action=${getComputedStyle([...document.querySelectorAll('[data-chat-header]')].find((e) => e.getBoundingClientRect().width > 0)).touchAction}`);
  check('swipe: 180px LEFT shows the next open chat (Beta chat)', isBeta(f1), `${f1.slice(0, 60)} | header events: ${evs}`);
  const hb2 = await page.locator('[data-chat-header]:visible').first().boundingBox();
  await swipe(page, { x: hb2.x + hb2.width * 0.15, y: hb2.y + hb2.height / 2 }, 180, 6);
  await page.screenshot({ path: path.join(shots, '04-phone-swiped-right.png') });
  const f2 = await front(page);
  check('swipe: 180px RIGHT goes back to Alpha chat (only counts if LEFT moved to Beta first)', isBeta(f1) && isAlpha(f2), f2.slice(0, 80));
  await page.context().close();

  // ---- desktop full screen keys
  page = await openPanel({ viewport: { width: 1400, height: 900 } }, 'fullscreen', true);
  await page.screenshot({ path: path.join(shots, '05-desktop-start.png') });
  const d0 = await front(page);
  check('desktop: full screen starts on Alpha chat', isAlpha(d0), d0.slice(0, 80));
  await page.keyboard.press('Alt+BracketRight');
  await sleep(1000);
  const d1 = await front(page);
  await page.screenshot({ path: path.join(shots, '06-desktop-alt-next.png') });
  check('desktop: Alt+] shows the next open chat (Beta chat)', isBeta(d1), d1.slice(0, 80));
  await page.keyboard.press('Alt+BracketLeft');
  await sleep(1000);
  const d2 = await front(page);
  check('desktop: Alt+[ goes back to Alpha chat', isAlpha(d2), d2.slice(0, 80));
  await page.keyboard.press('Alt+BracketLeft');
  await sleep(1000);
  const d3 = await front(page);
  await page.screenshot({ path: path.join(shots, '07-desktop-wrap-back.png') });
  check('desktop: Alt+[ on the first chat wraps to the last (Beta chat)', isBeta(d3), d3.slice(0, 80));
  await page.keyboard.press('Alt+BracketRight');
  await sleep(1000);
  const d4 = await front(page);
  check('desktop: Alt+] on the last chat wraps to the first (Alpha chat)', isAlpha(d4), d4.slice(0, 80));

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
