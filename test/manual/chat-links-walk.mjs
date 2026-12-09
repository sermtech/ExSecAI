// UI walk of chat links in Chief's notices (2026-11-09, Step 2), in a real
// browser against a THROWAWAY dashboard. Never :3001: the chat panel WRITES
// chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/chat-links-walk.mjs [--keep]
//
//   --keep   leave the throwaway data root on disk (path printed)
//
// Seeds a Chief chat holding a [Fleet update] note in the server's own format
// (fleet-updates.js: "... [general/general/<chatId>]") and the chat it names.
// Phone: the address is a chip named after the chat; a tap opens that chat in
// place with "Back to Chief", and Back returns. Desktop full screen: a tap opens
// the chat BESIDE Chief, with no Back row. Sends nothing to a model.
// Screenshots go to $TEMP/chat-links-walk/. Exit 1 when any check fails.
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
const shots = path.join(os.tmpdir(), 'chat-links-walk');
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
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-linkwalk-'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'CHAT-SESSIONS'), { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'AGENTS'), { recursive: true });
fs.copyFileSync(path.join(CODE_ROOT, 'AGENTS', 'general-manager.md'), path.join(dataRoot, 'AGENTS', 'general-manager.md'));
function writeChat(id, title, messages, agent) {
  fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', `${id}.json`), JSON.stringify({
    id, title, titleSource: 'user', ...(agent ? { agent } : {}), createdAt: NOW - 600e3, updatedAt: NOW - 60e3, messages,
  }, null, 2));
}
const taxesId = `chat-${NOW - 5000}-taxes`;
const chiefId = `chat-${NOW}-chief`;
writeChat(taxesId, 'Taxes 2026', [
  { id: `m-${NOW}-t1`, role: 'user', content: 'About taxes this year', timestamp: NOW - 300e3 },
  { id: `m-${NOW}-t2`, role: 'assistant', content: 'Which year do you mean?', timestamp: NOW - 290e3 },
]);
writeChat(chiefId, 'Manager today', [
  { id: `m-${NOW}-r`, role: 'system', kind: 'agent_role', agent: 'general-manager', content: '[Agent switched to general-manager]', timestamp: NOW - 400e3 },
  { id: `m-${NOW}-c1`, role: 'user', content: 'Chief here walk', timestamp: NOW - 200e3 },
  { id: `m-${NOW}-c2`, role: 'assistant', timestamp: NOW - 100e3,
    content: `[Fleet update] Chats as of 12:00:\n- stopped running and asks the owner: General / "Taxes 2026" -- "Which year do you mean?" [general/general/${taxesId}]` },
], 'general-manager');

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

  async function openOnChief(ctxOpts, mode) {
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
    }, [chiefId, mode]);
    await p.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    await p.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
    await p.getByText('Chief here walk').first().waitFor({ timeout: 30_000 });
    await sleep(1500);
    return p;
  }

  // ---- phone
  page = await openOnChief({ viewport: { width: 430, height: 900 }, hasTouch: true, isMobile: true }, null);
  await page.screenshot({ path: path.join(shots, '01-phone-chief.png') });
  const chip = page.getByRole('link', { name: 'Open chat Taxes 2026' });
  check('phone: the address in the fleet note is a chip named after the chat', (await chip.count()) === 1);
  check('phone: the raw address is not shown', !(await page.getByText(`[general/general/${taxesId}]`).count()));
  await chip.tap();
  const opened = await page.getByText('About taxes this year').first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  await sleep(800);
  await page.screenshot({ path: path.join(shots, '02-phone-opened.png') });
  check('phone: a tap opens the named chat', opened);
  const back = page.getByRole('button', { name: 'Back to Chief' });
  check('phone: "Back to Chief" is offered', (await back.count()) === 1);
  const backBox = await back.boundingBox().catch(() => null);
  check('phone: the Back row sits in the lower part of the screen (thumb reach)', !!backBox && backBox.y > 600, JSON.stringify(backBox));
  await back.tap();
  const returned = await page.getByText('Chief here walk').first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  await sleep(800);
  await page.screenshot({ path: path.join(shots, '03-phone-back.png') });
  check('phone: Back returns to Chief', returned);
  check('phone: the Back row is gone after returning', (await page.getByRole('button', { name: /^Back to/ }).count()) === 0);
  await page.context().close();

  // ---- desktop full screen
  page = await openOnChief({ viewport: { width: 1600, height: 900 } }, 'fullscreen');
  await page.getByRole('link', { name: 'Open chat Taxes 2026' }).click();
  const besideShown = await page.getByText('About taxes this year').first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  await sleep(1200);
  await page.screenshot({ path: path.join(shots, '04-desktop-beside.png') });
  const panes = await page.locator('[data-split-pane]:not(.hidden)').count();
  check('desktop full screen: the chat opens', besideShown);
  check('desktop full screen: it opens BESIDE Chief (two panes)', panes === 2, `panes=${panes}`);
  check('desktop full screen: Chief stays on screen', await page.getByText('Chief here walk').first().isVisible());
  check('desktop full screen: no Back row (both are on screen)', (await page.getByRole('button', { name: /^Back to/ }).count()) === 0);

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
