// UI walk of the chat notice line and the phone toast placement (2026-11-09),
// in a real browser at phone width, against a THROWAWAY dashboard.
// Never :3001: the chat panel WRITES chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/chat-notices-walk.mjs [--keep]
//
//   --keep   leave the throwaway data root on disk (path printed)
//
// Checks that a notice about a chat (lib/chat-notice) draws UNDER the chat and
// leaves the chat header's switcher uncovered and tappable, that its action
// runs, and that an app-wide toast on a phone stands on the bottom tab bar
// instead of over the chat header. The toast comes from the palette's "Run
// supervisor now" on an empty throwaway root (no tasks, no model call).
// Screenshots go to $TEMP/chat-notices-walk/. Exit 1 when any check fails.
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
const shots = path.join(os.tmpdir(), 'chat-notices-walk');
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// ---------------------------------------------------------------- seed
const NOW = Date.now();
const vitePort = await freePort();
const port = await freePort();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-noticewalk-'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'CHAT-SESSIONS'), { recursive: true });
const TITLE = 'Walk chat';
const chatId = `chat-${NOW}-walk`;
fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', `${chatId}.json`), JSON.stringify({
  id: chatId, title: TITLE, titleSource: 'user', createdAt: NOW - 120e3, updatedAt: NOW,
  messages: [
    { id: `msg-${NOW}-u`, role: 'user', content: 'Hello walk', timestamp: NOW - 60e3 },
    { id: `msg-${NOW}-a`, role: 'assistant', content: 'Here you go.', timestamp: NOW },
  ],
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

  // The dashboard's boot kills orphaned headless Chromium (core/browser-cleanup.js); wait it out.
  await sleep(12_000);
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 430, height: 900 }, hasTouch: true, isMobile: true });
  page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    const p = new URL(r.url()).pathname;
    if (r.status() >= 500 && p !== '/api/verses/random') errors.push(`http ${r.status()} ${r.request().method()} ${p}`);
  });
  await page.addInitScript(([id]) => {
    if (!localStorage.getItem('theme')) localStorage.setItem('theme', 'midnight');
    sessionStorage.setItem('secretary-main-chat-id', id);
  }, [chatId]);
  const shot = async (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });

  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
  await page.getByText('Hello walk').first().waitFor({ timeout: 30_000 });
  await sleep(1500);
  const header = page.getByRole('button', { name: new RegExp(TITLE) }).first();
  await header.waitFor({ timeout: 10_000 });
  const headerBox = await header.boundingBox();
  await shot('01-chat-open');

  // 1. A chat notice with an action (the voice send's "Sent to X - Undo" shape).
  await page.evaluate(() => {
    window.__undone = 0;
    window.dispatchEvent(new CustomEvent('exsecai:chat-notice', { detail: {
      type: 'info', message: 'Sent to Walk chat', duration: 0, action: { label: 'Undo', onClick: () => { window.__undone += 1; } },
    } }));
  });
  const line = page.getByRole('status', { name: 'Chat notices' });
  const shown = await line.waitFor({ timeout: 5000 }).then(() => true, () => false);
  await shot('02-chat-notice');
  check('a chat notice shows on the chat notice line', shown && (await line.textContent()).includes('Sent to Walk chat'));
  const lineBox = await line.boundingBox();
  check('the notice line does not cover the chat header', !!lineBox && !!headerBox && !overlaps(lineBox, headerBox),
    JSON.stringify({ line: lineBox, header: headerBox }));
  const headerOnTop = await page.evaluate(([x, y, title]) => {
    const el = document.elementFromPoint(x, y);
    const b = el?.closest('button'); return !!b && (b.getAttribute('aria-label') ?? '').includes(title);
  }, [headerBox.x + headerBox.width / 2, headerBox.y + headerBox.height / 2, TITLE]);
  check('the chat switcher is still the topmost element at its centre (tappable)', headerOnTop);
  await line.getByRole('button', { name: 'Undo' }).tap();
  await sleep(300);
  check('Undo runs once', (await page.evaluate(() => window.__undone)) === 1);
  check('...and closes the notice', (await page.getByRole('status', { name: 'Chat notices' }).count()) === 0);

  // 2. An app-wide toast on a phone, with the chat open: on the tab bar, not over the chat header.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-palette')));
  await page.getByText('Run supervisor now').first().waitFor({ timeout: 10_000 });
  await page.getByText('Run supervisor now').first().click();
  const toast = page.getByRole('alert').filter({ hasText: /Supervisor run|supervisor run/ }).first();
  const toastShown = await toast.waitFor({ timeout: 10_000 }).then(() => true, () => false);
  await shot('03-phone-toast');
  check('the palette action toasts', toastShown);
  if (toastShown) {
    const toastBox = await toast.boundingBox();
    const tabbar = await page.getByRole('button', { name: /tap to close/ }).boundingBox();
    check('the toast does not cover the chat header', !overlaps(toastBox, headerBox), JSON.stringify({ toast: toastBox, header: headerBox }));
    check('the toast sits above the bottom tab bar, not on it', !!tabbar && toastBox.y + toastBox.height <= tabbar.y + 1, JSON.stringify({ toast: toastBox, tabbar }));
    const close = await toast.getByRole('button', { name: 'Dismiss' }).boundingBox();
    check('its close button is at least 44x44', !!close && close.width >= 44 && close.height >= 44, JSON.stringify(close));
    const cx = toastBox.x + toastBox.width / 3;
    const cy = toastBox.y + toastBox.height / 2;
    const stillThere = async () => (await page.getByRole('alert').filter({ hasText: /upervisor run/ }).count()) > 0;
    // A mouse drag is a text selection, not a swipe.
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 120, cy, { steps: 6 });
    await page.mouse.up();
    await sleep(300);
    check('a mouse drag does not dismiss the toast', await stillThere());
    // A real finger swipe (CDP touch events, which Chromium turns into touch pointer events).
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy }] });
    for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx + i * 20, y: cy }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(300);
    check('a sideways finger swipe dismisses the toast', !(await stillThere()));
  }

  // 3. With the phone navigator (chat list) open, a notice is still visible:
  //    the line sits outside the panes the sheet covers.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel', { detail: { intent: 'history' } })));
  await sleep(1200);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:chat-notice', { detail: { type: 'error', message: 'Rename failed: the server refused the new title', duration: 0 } })));
  const line2 = page.getByRole('status', { name: 'Chat notices' });
  await line2.waitFor({ timeout: 5000 });
  await shot('04-notice-over-navigator');
  const box2 = await line2.boundingBox();
  const lineOnTop = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[aria-label="Chat notices"]'), [box2.x + box2.width / 2, box2.y + box2.height / 2]);
  check('with the phone chat list open, the notice line is visible (topmost at its centre)', lineOnTop, JSON.stringify(box2));
  await line2.getByRole('button', { name: 'Dismiss' }).tap();

  // 4. With the chat CLOSED, a toast stays under the header (the bottom holds pinned page actions).
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:close-chat-panel')));
  await sleep(800);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-palette')));
  await page.getByText('Run supervisor now').first().waitFor({ timeout: 10_000 });
  await page.getByText('Run supervisor now').first().click();
  const toast2 = page.getByRole('alert').filter({ hasText: /upervisor run/ }).first();
  const shown2 = await toast2.waitFor({ timeout: 10_000 }).then(() => true, () => false);
  await shot('05-toast-chat-closed');
  const t2 = shown2 ? await toast2.boundingBox() : null;
  check('chat closed: the toast sits just under the header, not at the bottom', !!t2 && t2.y >= 52 && t2.y < 200, JSON.stringify(t2));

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
