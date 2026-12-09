// UI walk of the navigator's "General Manager" group (nav-model#MANAGER_GROUP_ID,
// nav-adapter#toNavProjects) in a real browser, against a THROWAWAY dashboard.
// Never :3001: the chat panel WRITES chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/manager-group-walk.mjs [--keep]
//
//   --keep   leave the throwaway data root on disk (path printed)
//
// Sends nothing to a model: the group's + only creates an empty chat and sets its role.
// Screenshots go to $TEMP/manager-group-walk/. Exit 1 when any check fails.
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
const shots = path.join(os.tmpdir(), 'manager-group-walk');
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
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-mgrwalk-'));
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
const plainA = seedChat('Fix login bug', 20 * 60e3);
seedChat('Taxes 2026', 3 * 3600e3);
const activeGm = seedChat('Manager today', 10 * 60e3, 'general-manager');
const olderGm = seedChat('Manager last week', 2 * 3600e3, 'general-manager');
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
  await page.addInitScript(([chatId]) => {
    if (!localStorage.getItem('theme')) localStorage.setItem('theme', 'midnight');
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    sessionStorage.setItem('secretary-main-chat-id', chatId);
  }, [plainA]);
  const shot = async (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });
  const group = (id) => page.locator(`aside [data-project-id="${id}"]`);

  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
  await page.getByText('Fix login bug').first().waitFor({ timeout: 30_000 });
  await sleep(1500);
  await shot('01-navigator');

  // 1. The group exists, sits before General, and holds the OLDER manager chat; General holds none.
  const ids = await page.locator('aside [data-project-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-project-id')));
  check('a "Chief" group is listed (on the Agents tab, with the agent groups)', ids.indexOf('general-manager') >= 0, ids.join(','));
  check('...named "Chief"', (await group('general-manager').getByText('Chief', { exact: true }).count()) === 1);
  check('the older manager chat is in the group', (await group('general-manager').locator(`[data-chat-key="general/${olderGm}"]`).count()) === 1);
  check('General lists no manager chat', (await group('general').locator(`[data-chat-key="general/${olderGm}"], [data-chat-key="general/${activeGm}"]`).count()) === 0);
  check('General still lists its own chats', (await group('general').getByText('Taxes 2026', { exact: true }).count()) === 1);
  check('the active manager stays in the top row', (await page.locator('[data-testid="manager-row"]').count()) === 1);

  // 2. Opening the older manager chat from the group shows it.
  await group('general-manager').locator(`[data-chat-key="general/${olderGm}"]`).click();
  const opened = await page.getByText('About Manager last week').first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  await shot('02-opened-older-gm');
  check('clicking the older manager chat opens it', opened);

  // 3. The group's + asks nothing (the role decides the harness) and starts a NEW manager chat.
  const before = (await generalChats()).filter((c) => c.agent === 'general-manager').map((c) => c.id);
  await group('general-manager').getByRole('button', { name: 'New chat in Chief' }).click();
  await sleep(800);
  check('the + opens no harness menu', (await page.getByRole('menu').count()) === 0);
  let made = [];
  const madeOne = await until(async () => {
    made = (await generalChats()).filter((c) => c.agent === 'general-manager' && !before.includes(c.id));
    return made.length === 1;
  });
  check('the + made exactly one new manager chat on the server', madeOne, made.map((c) => c.id).join(','));
  await sleep(2000);
  await shot('04-new-gm');
  const newInTop = madeOne && (await page.locator('[data-testid="manager-row"]').getAttribute('data-chat-key')) === `general/${made[0].id}`;
  check('the new manager chat is the active one (top row)', newInTop);
  check('the previous active manager moved into the group', (await group('general-manager').locator(`[data-chat-key="general/${activeGm}"]`).count()) === 1);

  // 4. Phone width: the group is there too.
  const phone = await browser.newContext({ viewport: { width: 430, height: 900 }, hasTouch: true });
  await page.close();
  page = await phone.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.addInitScript(([chatId]) => {
    localStorage.setItem('theme', 'midnight');
    sessionStorage.setItem('secretary-main-chat-id', chatId);
  }, [plainA]);
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel', { detail: { intent: 'history' } })));
  const phoneGroup = await page.locator('[data-project-id=":manager"]').first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
  await page.screenshot({ path: path.join(shots, '05-phone.png') });
  check('phone: the Chief group is listed', phoneGroup);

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
