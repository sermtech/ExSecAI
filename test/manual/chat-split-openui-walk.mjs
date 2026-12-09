// UI walk of two General chats side by side (GeneralPinnedPane's real composer) and of
// show_ui links + FileCard, in a real browser. Two of the owner's live General chats are
// COPIED (read-only) into a THROWAWAY data root, served by a throwaway dashboard and a
// Vite dev server proxied to it. Never :3001: the chat panel writes chat_tabs.
//
//   node test/manual/chat-split-openui-walk.mjs [--a=<chat id>] [--b=<chat id>]
//
// Sends nothing to a model. Writes screenshots to $TEMP/chat-split-walk/.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { killDataRootProcesses } from './kill-data-root-processes.mjs';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLIENT = path.join(CODE_ROOT, 'scripts', 'dashboard', 'client');
const LIVE_CHATS = 'E:/ExSecAI-Data/CHAT-SESSIONS';
const arg = (name, dflt) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || `--${name}=${dflt}`).split('=')[1];
const A = arg('a', 'chat-1793537551137-s7w5vv');
const B = arg('b', 'chat-1793361822534-ymac4c');
const shots = path.join(os.tmpdir(), 'chat-split-walk');
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

/** A solid 96x64 PNG, so the FileCard thumbnail has real bytes to load. */
function png() {
  const w = 96, h = 64;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([40, 120 + y, 200], y * (w * 3 + 1) + 1 + x * 3);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A one-page PDF with a line of text, xref offsets computed. */
function pdf() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const text = 'BT /F1 18 Tf 30 100 Td (Walk PDF page one) Tj ET';
  objs[3] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const FILE_BLOCK = `root = Stack([t, x, f1, f2])
t = Table(["Source", "Link"], [["Docs", "[open the docs](https://example.com/docs)"], ["Bare", "https://example.com/bare"], ["Label", "1. First, not a list"]])
x = Text("More at [the site](https://example.com/site).")
f1 = FileCard("DOWNLOADS/walk-image.png", "Walk image")
f2 = FileCard("DOWNLOADS/walk-doc.pdf", "Walk PDF")`;

const port = await freePort();
const vitePort = await freePort();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-split-walk-'));
const chats = path.join(dataRoot, 'CHAT-SESSIONS');
fs.mkdirSync(chats, { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'DOWNLOADS'), { recursive: true });
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });
fs.copyFileSync(path.join(LIVE_CHATS, `${A}.json`), path.join(chats, `${A}.json`));
const b = JSON.parse(fs.readFileSync(path.join(LIVE_CHATS, `${B}.json`), 'utf8'));
const now = Date.now();
b.messages.push(
  { id: `msg-${now}-walkq`, role: 'user', content: 'Walk: show the files.', timestamp: now },
  { id: `msg-${now + 1}-walka`, role: 'assistant', content: 'Here they are.', timestamp: now + 1,
    activity: { v: 1, harness: 'pi', items: [], ui: [{ v: 1, id: 'ui-walk', title: 'Walk files', source: FILE_BLOCK }] } },
);
b.updatedAt = now + 1;
fs.writeFileSync(path.join(chats, `${B}.json`), JSON.stringify(b, null, 2));
fs.writeFileSync(path.join(dataRoot, 'DOWNLOADS', 'walk-image.png'), png());
fs.writeFileSync(path.join(dataRoot, 'DOWNLOADS', 'walk-doc.pdf'), pdf());
// Main on A (focused, left), B pinned on the right.
fs.writeFileSync(path.join(dataRoot, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
  chat_tabs: { tabs: [], activeKey: 'main', split: { open: true, otherKey: `general:${B}`, side: 'left' } },
}, null, 2));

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
try {
  run('server', process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
    cwd: CODE_ROOT, env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(port), HTTPS_PORT: String(port + 1), NODE_ENV: 'test' },
  });
  await waitHttp(`http://127.0.0.1:${port}/api/tasks`);
  run('vite', process.execPath, [path.join(CLIENT, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(vitePort), '--strictPort'], {
    cwd: CLIENT, env: { ...process.env, PORT: String(port), HTTPS_PORT: String(port + 1) },
  });
  const origin = `http://127.0.0.1:${vitePort}`;
  await waitHttp(`${origin}/`);
  console.log(`dashboard :${port}, vite :${vitePort}, data root ${dataRoot}\n`);

  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  const sent = [];
  page.on('websocket', (ws) => ws.on('framesent', (f) => { if (typeof f.payload === 'string') sent.push(f.payload); }));
  await page.addInitScript(([chatA]) => {
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    sessionStorage.setItem('secretary-main-chat-id', chatA);
  }, [A]);
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
  const pinned = page.getByTestId('general-pinned-pane');
  await pinned.waitFor({ timeout: 30_000 });
  await sleep(2500);
  await page.screenshot({ path: path.join(shots, '1-split.png') });

  // 1. Both panes keep a real input box.
  const boxes = page.locator('[data-split-pane] textarea');
  check('two General panes, each with a real textarea on screen', (await boxes.count()) === 2
    && await boxes.nth(0).isVisible() && await boxes.nth(1).isVisible(), `${await boxes.count()} textareas`);
  const pinnedBox = pinned.locator('textarea');
  const before = { pane: await pinned.boundingBox(), box: await pinnedBox.boundingBox() };
  const titles = async () => (await page.locator('[data-split-pane] [data-chat-title]').allInnerTexts()).join(' | ');
  const titlesBefore = await titles();

  // 2. Selecting text in the pinned transcript moves nothing.
  const openChatsBefore = sent.filter((s) => s.includes('"open_chat"')).length;
  const para = pinned.locator('.prose-markdown p').first();
  const pb = await para.boundingBox();
  await page.mouse.move(pb.x + 4, pb.y + pb.height / 2);
  await page.mouse.down();
  await page.mouse.move(pb.x + Math.min(pb.width - 4, 300), pb.y + pb.height / 2, { steps: 8 });
  await page.mouse.up();
  await sleep(1500);
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  check('a drag in the pinned transcript selects its text', selected.trim().length > 5, JSON.stringify(selected.slice(0, 50)));
  check('...and swaps no chat (no open_chat sent, titles unchanged)',
    sent.filter((s) => s.includes('"open_chat"')).length === openChatsBefore && (await titles()) === titlesBefore, await titles());
  const after = { pane: await pinned.boundingBox(), box: await pinnedBox.boundingBox() };
  check('...and nothing moved (pane and its input box keep their place)',
    JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before.box)} -> ${JSON.stringify(after.box)}`);
  await page.screenshot({ path: path.join(shots, '2-selected.png') });

  // 3. Typing in the pinned box stays there.
  await pinnedBox.click();
  await pinnedBox.fill('typed in the pinned pane');
  await sleep(500);
  check('the pinned box takes typing and keeps it, with no swap',
    (await pinnedBox.inputValue()) === 'typed in the pinned pane' && (await titles()) === titlesBefore);
  await pinnedBox.fill('');

  // 4. show_ui links and FileCards in the pinned chat (B carries the walk block).
  const block = pinned.locator('[data-testid="ui-block"]').last();
  await block.scrollIntoViewIfNeeded();
  await sleep(1500);
  const docs = block.getByRole('link', { name: 'open the docs' });
  check('a markdown link in a table cell is a link opening a new tab',
    (await docs.count()) === 1 && (await docs.getAttribute('target')) === '_blank' && (await docs.evaluate((a) => !!a.closest('td'))));
  check('a bare URL in a cell is a link', (await block.getByRole('link', { name: 'https://example.com/bare' }).count()) === 1);
  check('"1. First, not a list" stays literal text', (await block.getByText('1. First, not a list').count()) === 1
    && (await block.locator('td ol').count()) === 0);
  check('a link inside Text is a link', (await block.getByRole('link', { name: 'the site' }).count()) === 1);
  const img = block.getByRole('img', { name: 'Walk image' });
  await img.scrollIntoViewIfNeeded();
  await sleep(1000);
  check('the image FileCard shows its thumbnail (real bytes loaded)', await img.evaluate((i) => i.complete && i.naturalWidth === 96));
  await page.screenshot({ path: path.join(shots, '3-openui.png') });
  // The live chat A's own block (the owner's real data): its link cells, counted.
  const liveLinks = await page.locator('[data-split-pane]').first().locator('[data-testid="ui-block"] a[target="_blank"]').count();
  console.log(`      (live chat A: ${liveLinks} clickable links inside its show_ui blocks)`);

  await block.getByRole('button', { name: /walk-doc\.pdf/ }).click();
  const canvas = page.locator('.react-pdf__Page canvas').first();
  await canvas.waitFor({ timeout: 20_000 });
  await sleep(1000);
  check('the PDF FileCard opens the viewer and draws the page', await canvas.isVisible());
  { const dialog = page.getByRole('dialog'); check('...read-only: no Edit and no Delete in the viewer', (await dialog.getByRole('button', { name: 'Edit', exact: true }).count()) === 0 && (await dialog.getByRole('button', { name: 'Delete', exact: true }).count()) === 0); }
  await page.screenshot({ path: path.join(shots, '4-pdf.png') });
  await page.keyboard.press('Escape');
  await sleep(800);

  // 5. "Use mic here" is the one control that moves the main surface.
  const openBefore = sent.filter((s) => s.includes('"open_chat"')).length;
  await pinned.getByRole('button', { name: 'Use mic here' }).click();
  await sleep(2500);
  check('"Use mic here" moves the main surface onto the pinned chat (open_chat sent)',
    sent.filter((s) => s.includes('"open_chat"')).length > openBefore, await titles());
  check('...and both panes still have their input box', (await page.locator('[data-split-pane] textarea').count()) === 2);
  await page.screenshot({ path: path.join(shots, '5-mic-moved.png') });

  check('no page or console errors', errors.length === 0, errors.slice(0, 4).join(' | '));
} catch (err) {
  check('walk ran to the end', false, err.message);
  await page?.screenshot({ path: path.join(shots, '0-failed.png') }).catch(() => {});
  console.log(logs.server.slice(-1500), '\n---\n', logs.vite.slice(-1500));
} finally {
  await browser?.close();
  for (const p of procs) if (p.exitCode === null) p.kill();
  await sleep(1500);
  const leaked = await killDataRootProcesses(dataRoot);
  if (leaked.length) console.log(`cleanup: stopped ${leaked.length} process(es) left on the throwaway root (terminal host)`);
  await sleep(500);
  fs.rmSync(dataRoot, { recursive: true, force: true });
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed; screenshots in ${shots}`);
  process.exit(failed ? 1 : 0);
}
