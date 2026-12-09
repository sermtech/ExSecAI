// UI walk: Chief is one tap away from the app header at every width, and is listed on the
// navigator's Agents tab (2026-12-07). Real browser, THROWAWAY dashboard on free ports.
// Never :3001: the chat panel WRITES chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/chief-everywhere-walk.mjs [--keep]
//
// Sends nothing to a model. Screenshots go to $TEMP/chief-everywhere-walk/. Exit 1 on a failed check.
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
const shots = path.join(os.tmpdir(), 'chief-everywhere-walk');
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

const NOW = Date.now();
const vitePort = await freePort();
const port = await freePort();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-chiefwalk-'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'CHAT-SESSIONS'), { recursive: true });
for (const slug of ['general-manager', 'researcher']) {
  fs.cpSync(path.join(CODE_ROOT, 'AGENTS', slug), path.join(dataRoot, 'AGENTS', slug), { recursive: true });
}

function seedChat(title, ageMs, agent) {
  const t = NOW - ageMs;
  const id = `chat-${t}-${title.toLowerCase().replace(/[^a-z]/g, '').slice(0, 6)}`;
  fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', `${id}.json`), JSON.stringify({
    id, title, titleSource: 'user', ...(agent ? { agent } : {}), createdAt: t - 120e3, updatedAt: t,
    messages: [
      { id: `msg-${t}-u`, role: 'user', content: `About ${title}`, timestamp: t - 60e3 },
      { id: `msg-${t}-a`, role: 'assistant', content: 'Here you go.', timestamp: t },
    ],
  }, null, 2));
  return id;
}
const plain = seedChat('Fix login bug', 20 * 60e3);
const activeGm = seedChat('Chief today', 10 * 60e3, 'general-manager');
const olderGm = seedChat('Chief last week', 2 * 3600e3, 'general-manager');

const procs = [];
const logs = { server: '', vite: '' };
function run(name, cmd, args, opts) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...opts });
  p.stdout.on('data', (d) => { logs[name] += d; });
  p.stderr.on('data', (d) => { logs[name] += d; });
  procs.push(p);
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
const errors = [];
const watch = (p) => {
  p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  p.on('response', (r) => {
    const at = new URL(r.url()).pathname;
    if (r.status() >= 500 && at !== '/api/verses/random') errors.push(`http ${r.status()} ${r.request().method()} ${at}`);
  });
};
/** Every header control lies inside the viewport: nothing pushed off either edge. */
const headerFits = () => page.evaluate(() => {
  const boxes = [...document.querySelectorAll('header.app-header button, header.app-header a')].map((el) => el.getBoundingClientRect());
  return boxes.every((b) => b.left >= 0 && b.right <= window.innerWidth + 0.5);
});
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

  // 1. Desktop: the app header's button opens the active Chief chat; the Agents tab lists Chief.
  const desk = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  page = await desk.newPage();
  watch(page);
  await page.addInitScript(([chatId]) => {
    localStorage.setItem('theme', 'midnight');
    sessionStorage.setItem('secretary-main-chat-id', chatId);
  }, [plain]);
  // The first load compiles the whole app in the dev server: allow it minutes, not the default 30 s.
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 240_000 });
  const headerBtn = page.locator('header.app-header').getByRole('button', { name: /^Open Chief/ });
  await headerBtn.waitFor({ timeout: 240_000 });
  await sleep(1500);
  check('desktop: the app header has an "Open Chief" button and every header control fits', await headerFits());
  await page.screenshot({ path: path.join(shots, '01-desktop-header.png') });
  await headerBtn.click();
  const opened = await page.getByText('About Chief today').first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
  check('desktop: a click opens the ACTIVE Chief chat', opened);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel', { detail: { intent: 'history' } })));
  await page.getByRole('tab', { name: /Agents/ }).click();
  const group = page.locator('[data-project-id="general-manager"]');
  const listed = await group.first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
  check('desktop: the Agents tab lists a Chief group', listed);
  // A collapsed group lists only the chat on screen: expand it to see them all.
  if (listed && (await group.locator(`[data-chat-key="general/${olderGm}"]`).count()) === 0) await group.getByRole('button').first().click();
  await sleep(500);
  check('...holding both Chief chats, the active one included',
    (await group.locator(`[data-chat-key="general/${activeGm}"]`).count()) === 1 && (await group.locator(`[data-chat-key="general/${olderGm}"]`).count()) === 1);
  check('...beside the other agents', (await page.locator('[data-project-id="researcher"]').count()) === 1);
  await page.screenshot({ path: path.join(shots, '02-desktop-agents-tab.png') });
  await page.close();

  // 2. Phone: the app header fits, stays on screen above the open chat sheet, and its button opens Chief.
  for (const width of [430, 375]) {
    const phone = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    page = await phone.newPage();
    watch(page);
    await page.addInitScript(([chatId]) => {
      localStorage.setItem('theme', 'midnight');
      sessionStorage.setItem('secretary-main-chat-id', chatId);
    }, [plain]);
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await page.locator('header.app-header').getByRole('button', { name: /^Open Chief/ }).waitFor({ timeout: 30_000 });
    await sleep(1500);
    check(`phone ${width}: the app header has "Open Chief" and every header control fits`, await headerFits());
    await page.screenshot({ path: path.join(shots, `03-phone-${width}-header.png`) });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
    await page.getByText('About Fix login bug').first().waitFor({ timeout: 20_000 });
    await sleep(1200); // the sheet's slide-in
    const btn = page.locator('header.app-header').getByRole('button', { name: /^Open Chief/ });
    const box = await btn.boundingBox();
    const onTop = !!box && await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('header.app-header'), [box.x + box.width / 2, box.y + box.height / 2]);
    check(`phone ${width}: with a chat open, "Open Chief" is still on screen and not covered`, onTop, JSON.stringify(box));
    await page.screenshot({ path: path.join(shots, `04-phone-${width}-chat.png`) });
    await btn.click();
    check(`phone ${width}: a tap opens the active Chief chat`, await page.getByText('About Chief today').first().waitFor({ timeout: 20_000 }).then(() => true, () => false));
    await page.screenshot({ path: path.join(shots, `05-phone-${width}-chief.png`) });
    await page.close();
  }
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
  if (leaked.length) console.log(`cleanup: stopped ${leaked.length} process(es) left on the throwaway root`);
  await sleep(500);
  fs.writeFileSync(path.join(shots, 'server.log'), logs.server);
  if (KEEP) console.log(`kept data root ${dataRoot}`); else fs.rmSync(dataRoot, { recursive: true, force: true });
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed; screenshots in ${shots}`);
  process.exit(failed ? 1 : 0);
}
