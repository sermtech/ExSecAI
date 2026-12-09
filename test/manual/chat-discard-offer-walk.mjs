// UI walk of the header New's "discard the previous chat" line (ChatPanel#offerDiscardOf,
// components/chat/PreviousChatOffer.tsx) in a real browser, against a THROWAWAY dashboard.
// Never :3001: the chat panel WRITES chat_nav / chat_tabs / chat_panes.
//
//   node test/manual/chat-discard-offer-walk.mjs [--keep]
//
//   --keep   leave the throwaway data root on disk (path printed)
//
// Sends nothing to a model: New and the project chat's reset only create empty chats, and
// every seeded chat is already titled, so the auto-titler has nothing to name.
// Screenshots go to $TEMP/chat-discard-walk/. Exit 1 when any check fails.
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
const shots = path.join(os.tmpdir(), 'chat-discard-walk');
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
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-discardwalk-'));
const cfg = path.join(dataRoot, 'CONFIG');
fs.mkdirSync(cfg, { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'CHAT-SESSIONS'), { recursive: true });
const iso = (ms) => new Date(ms).toISOString();

const general = [['Fix login bug', 20 * 60e3], ['Taxes 2026', 3 * 3600e3]].map(([title, age], i) => {
  const t = NOW - age;
  const id = `chat-${t}-walk0${i}`;
  fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', `${id}.json`), JSON.stringify({
    id, title, titleSource: 'user', createdAt: t - 120e3, updatedAt: t,
    messages: [
      { id: `msg-${t}-u`, role: 'user', content: `About ${title}`, timestamp: t - 60e3 },
      { id: `msg-${t}-a`, role: 'assistant', content: 'Here you go.', timestamp: t },
    ],
  }, null, 2));
  return { id, title };
});
// A General Manager chat: its New keeps the GM role, so the NEW chat starts with a stored
// system role message -- a non-zero messageCount before anything is sent (2026-11-08 report).
const gmChatId = `chat-${NOW - 600e3}-walkgm`;
{
  const t = NOW - 600e3;
  fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', `${gmChatId}.json`), JSON.stringify({
    id: gmChatId, title: 'Manager inbox', titleSource: 'user', agent: 'general-manager', createdAt: t - 120e3, updatedAt: t,
    messages: [
      { id: `msg-${t}-r`, role: 'system', kind: 'agent_role', agent: 'general-manager', content: '[Agent switched to general-manager]', timestamp: t - 90e3 },
      { id: `msg-${t}-u`, role: 'user', content: 'What needs me today?', timestamp: t - 60e3 },
      { id: `msg-${t}-a`, role: 'assistant', content: 'Two things.', timestamp: t },
    ],
  }, null, 2));
  fs.mkdirSync(path.join(dataRoot, 'AGENTS'), { recursive: true });
  fs.copyFileSync(path.join(CODE_ROOT, 'AGENTS', 'general-manager.md'), path.join(dataRoot, 'AGENTS', 'general-manager.md'));
}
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
  chat_panes: { fullscreen: { leftOpen: true, rightOpen: false, leftWidth: 240 } },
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
const chatIdsOf = async (projectId) => {
  const listed = await (await fetch(`http://127.0.0.1:${port}/api/chat-projects`)).json();
  return (listed.projects.find((p) => p.id === projectId)?.chats ?? []).map((c) => c.id);
};
/** Poll until `pred` holds (a server write is asynchronous), up to `ms`. */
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
  const generalId = (await (await fetch(`http://127.0.0.1:${port}/api/chat-projects`)).json()).projects.find((p) => p.kind === 'general').id;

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
  }, [general[0].id]);
  const shot = async (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });
  let line = page.getByRole('status', { name: 'Previous chat' });
  // The chat header's pen (ChatSurfaceHeader), not the sidebar's New chat nor the navigator's +.
const newChat = () => page.locator('[data-chat-panel-open] button[aria-label="New chat"]:has(svg.lucide-square-pen)').locator('visible=true').first();
  /** The New button is on top at its own centre: nothing (a toast) covers the chat header. */
  const headerUncovered = () => newChat().evaluate((b) => {
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return !!hit && (hit === b || b.contains(hit));
  });
  const toastShown = () => page.locator('[role="region"][aria-label="Notifications"]').count().then((n) => n > 0);

  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
  await page.getByText('Fix login bug').first().waitFor({ timeout: 30_000 });
  await sleep(1500);

  // 1. General: New -> the line, no toast, header uncovered.
  await newChat().click();
  const lineUp = await line.waitFor({ timeout: 15_000 }).then(() => true, () => false);
  await shot('01-general-new');
  check('General New: the line names the previous chat', lineUp && /Fix login bug/.test(await line.textContent()), lineUp ? (await line.textContent()) : 'no line');
  check('General New: no toast is shown', !(await toastShown()));
  check('General New: the chat header is not covered', await headerUncovered());

  // 2. Discard -> Undo shown, row hidden, nothing deleted yet.
  await line.getByRole('button', { name: 'Discard it' }).click();
  await sleep(800);
  await shot('02-general-discarded');
  check('Discard: the line offers Undo', await line.getByRole('button', { name: 'Undo' }).isVisible());
  check('Discard: the navigator row is hidden', (await page.locator('aside').getByText('Fix login bug', { exact: true }).count()) === 0);
  await sleep(8000);
  check('Discard: still on the server 8s later (no timer)', (await chatIdsOf(generalId)).includes(general[0].id));

  // 3. Open another chat -> the delete runs.
  await page.locator('aside').getByText('Taxes 2026', { exact: true }).first().click();
  const gone = await until(async () => !(await chatIdsOf(generalId)).includes(general[0].id));
  await shot('03-general-left');
  check('Opening another chat deletes the discarded one', gone);
  check('...and the line is gone', (await line.count()) === 0);

  // 4. Project chat: New -> the line (the server's reset opens the new chat), Keep -> nothing deleted.
  await page.locator('aside').getByText('Redesign', { exact: true }).first().click();
  await sleep(2500);
  await newChat().click();
  const agentLine = await line.waitFor({ timeout: 15_000 }).then(() => true, () => false);
  await shot('04-project-new');
  check('Project New: the line appears and stays', agentLine && (await sleep(2000), await line.isVisible()));
  check('Project New: the chat header is not covered', await headerUncovered());
  await line.getByRole('button', { name: 'Keep previous chat' }).click();
  await sleep(1000);
  check('Keep: the line is gone and the chat is still there', (await line.count()) === 0 && (await chatIdsOf(wsId)).includes(agentChatId));

  // 4b. A General Manager chat: the new GM chat carries a role message, and the line must stay.
  // The active GM is pinned above the groups as 'General Manager', not listed by its title.
  await page.locator('aside').getByText(/^General Mana/).first().click();
  await sleep(2500);
  await newChat().click();
  const gmLine = await line.waitFor({ timeout: 15_000 }).then(() => true, () => false);
  await sleep(3000);
  await shot('04b-gm-new');
  check('GM New: the line appears and is still there 3s later', gmLine && (await line.isVisible()));
  if (gmLine && await line.isVisible()) await line.getByRole('button', { name: 'Keep previous chat' }).click();

  // 5. Phone width, from a chat WITH messages (the chat on screen now is the empty one New
  // just made, which is never offered): the line sits above the tab bar, the header stays clear.
  // Chat tabs are saved SERVER-side (this throwaway one): back to the General chat only.
  const put = await fetch(`http://127.0.0.1:${port}/api/settings`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_tabs: { tabs: [], activeKey: 'main' } }),
  });
  if (!put.ok) throw new Error(`PUT /api/settings ${put.status}: ${await put.text()}`);
  const phone = await browser.newContext({ viewport: { width: 430, height: 900 }, hasTouch: true });
  await page.close();
  page = await phone.newPage();
  line = page.getByRole('status', { name: 'Previous chat' });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.addInitScript(([chatId]) => {
    localStorage.setItem('theme', 'midnight');
    sessionStorage.setItem('secretary-main-chat-id', chatId);
  }, [general[1].id]);
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
  await page.getByText('About Taxes 2026').first().waitFor({ timeout: 30_000 });
  await sleep(1500);
  await newChat().click();
  const phoneLine = await line.waitFor({ timeout: 15_000 }).then(() => true, () => false);
  await shot('05-phone-new');
  const box = phoneLine ? await line.boundingBox() : null;
  check('Phone: the line is on screen', !!box && box.y + box.height <= 900, box ? `y=${Math.round(box.y)} h=${Math.round(box.height)}` : 'no line');
  check('Phone: the chat header is not covered', await headerUncovered());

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
