// UI walk of the Chief/General separation (docs/plans/2026-11-09-chief-general-routing.md)
// in a real browser, against a THROWAWAY dashboard. Never :3001: the chat panel WRITES
// chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/chief-general-walk.mjs [--keep]
//
// Sends nothing to a model. Screenshots go to $TEMP/chief-general-walk/. Exit 1 on any FAIL.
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
const shots = path.join(os.tmpdir(), 'chief-general-walk');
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
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-cgwalk-'));
const cfg = path.join(dataRoot, 'CONFIG');
fs.mkdirSync(cfg, { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'CHAT-SESSIONS'), { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'AGENTS'), { recursive: true });
fs.copyFileSync(path.join(CODE_ROOT, 'AGENTS', 'general-manager.md'), path.join(dataRoot, 'AGENTS', 'general-manager.md'));

/** A General chat, optionally holding the General Manager role. */
function seedChat(title, ageMs, agent) {
  const t = NOW - ageMs;
  const id = `chat-${t}-${title.toLowerCase().replace(/[^a-z]/g, '').slice(0, 6)}`;
  const messages = [
    ...(agent ? [{ id: `msg-${t}-r`, role: 'system', kind: 'agent_role', agent, content: `[Agent switched to ${agent}]`, timestamp: t - 90e3 }] : []),
    { id: `msg-${t}-u`, role: 'user', content: `About ${title}`, timestamp: t - 60e3 },
    { id: `msg-${t}-a`, role: 'assistant', content: 'Here you go.', timestamp: t },
  ];
  fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', `${id}.json`), JSON.stringify({
    id, title, titleSource: 'user', ...(agent ? { agent } : {}), createdAt: t - 120e3, updatedAt: t, messages,
  }, null, 2));
  return id;
}
const fixId = seedChat('Fix login bug', 20 * 60e3);
const taxId = seedChat('Taxes 2026', 3 * 3600e3);
const chiefId = seedChat('Chief today', 5 * 60e3, 'general-manager');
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
const generalChats = async () => {
  const listed = await (await fetch(`http://127.0.0.1:${port}/api/chat-projects`)).json();
  return listed.projects.find((p) => p.id === 'general')?.chats ?? [];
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
  await page.addInitScript(() => {
    if (!localStorage.getItem('theme')) localStorage.setItem('theme', 'midnight');
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
  });
  const shot = async (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });
  const group = (id) => page.locator(`aside [data-project-id="${id}"]`);
  const shows = (text) => page.getByText(text).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  const mainText = async () => (await page.locator('main, body').first().innerText());
  const openEvent = (detail) => page.evaluate(([name, d]) => window.dispatchEvent(new CustomEvent(name, { detail: d })), ['exsecai:open-chat-panel', detail]);

  // 1. Server picker.
  const cur = await (await fetch(`http://127.0.0.1:${port}/api/chat/current`)).json();
  check('server: /api/chat/current picks the newest General chat, not Chief', cur.chatId === fixId, `got ${cur.chatId}, want ${fixId} (chief ${chiefId})`);

  // 2. A fresh tab (no sessionStorage seed) opens on General.
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await openEvent(undefined);
  const onGeneral = await shows('About Fix login bug');
  await sleep(1500);
  await shot('01-fresh-tab');
  const onChief = (await page.getByText('About Chief today').count()) > 0;
  check('fresh tab: main surface shows a General chat, not Chief', onGeneral && !onChief, `general=${onGeneral} chief=${onChief}`);

  // 3. Voice number badges.
  const badgeNames = async (scope) => scope.locator('[data-testid="row-state"] [role="img"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.getAttribute('title') || ''));
  const row = (key) => group('general').locator(`[data-chat-key="general/${key}"]`);
  const fixBadge = row(fixId).locator('[data-testid="row-state"]').getByRole('img', { name: 'Voice: chat 1' });
  const taxBadge = row(taxId).locator('[data-testid="row-state"]').getByRole('img', { name: 'Voice: chat 2' });
  check('General rows carry voice badges inside row-state: Fix login bug = 1, Taxes 2026 = 2', (await fixBadge.count()) === 1 && (await taxBadge.count()) === 1,
    `fix=${await fixBadge.count()} tax=${await taxBadge.count()}`);
  const chiefBadges = await page.locator(`aside [data-project-id=":manager"] [role="img"][aria-label^="Voice: chat"]`).count()
    + (await page.locator(`aside [data-project-id=":manager"]`).getByRole('img', { name: /^Voice: chat/ }).count());
  const chiefAll = await page.locator(`aside [data-chat-key="general/${chiefId}"]`).getByRole('img', { name: /^Voice: chat/ }).count();
  const chiefRowCount = await page.locator(`aside [data-chat-key="general/${chiefId}"]`).count();
  check('Chief row exists and carries no voice badge', chiefRowCount >= 1 && chiefBadges === 0 && chiefAll === 0, `chiefRows=${chiefRowCount} groupBadges=${chiefBadges} rowBadges=${chiefAll}`);

  // 4. Chief's + offers Pi / Claude Code, no Terminal.
  await group('general-manager').getByRole('button', { name: 'New chat in Chief' }).click();
  await sleep(600);
  const items = await page.getByRole('menuitem').allInnerTexts();
  await shot('02-chief-plus-menu');
  const hasPi = (await page.getByRole('menuitem').filter({ hasText: /^pi\s*Pi$/ }).count()) === 1;
  const hasCc = (await page.getByRole('menuitem').filter({ hasText: /Claude Code$/ }).count()) === 1;
  const hasTerm = (await page.getByRole('menuitem').filter({ hasText: /Terminal/ }).count()) > 0;
  check("Chief's + menu offers Pi and Claude Code, no Terminal", hasPi && hasCc && !hasTerm, `pi=${hasPi} cc=${hasCc} term=${hasTerm} items=${JSON.stringify(items)}`);
  await page.keyboard.press('Escape');
  await sleep(400);

  // 5. Chief on the main surface, then the General voice opener.
  await page.locator(`aside [data-chat-key="general/${chiefId}"]`).first().click();
  const chiefShown = await shows('About Chief today');
  await shot('03-chief-open');
  check('(setup) Chief chat is on the main surface', chiefShown);
  await openEvent({ intent: 'general' });
  const backToGeneral = await until(async () => (await page.getByText('About Fix login bug').count()) > 0 && (await page.getByText('About Chief today').count()) === 0, 15_000);
  await shot('04-general-intent');
  check('intent general (no id): main surface switches from Chief to "Fix login bug"', backToGeneral);

  // 6. Intent with an explicit chat id.
  await openEvent({ intent: 'general', chatId: taxId });
  const taxes = await until(async () => (await page.getByText('About Taxes 2026').count()) > 0 && (await page.getByText('About Chief today').count()) === 0, 15_000);
  await shot('05-general-taxes');
  check('intent general + chatId: main surface shows "Taxes 2026"', taxes);

  // 7.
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
