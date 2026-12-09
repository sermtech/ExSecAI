// UI walk of the speech-engine settings (P6 of
// docs/plans/2026-10-29-pocket-tts-rust-engine.md) in a real browser, on the
// owner's live voice.json COPIED (read-only) into a THROWAWAY data root, against
// a throwaway dashboard and a Vite dev server proxied to it. Never :3001: the
// panel's clicks write voice.json.
//
//   node test/manual/pocket-tts-ui-walk.mjs [--live-voice=E:/ExSecAI-Data/CONFIG/voice.json]
//
// Writes screenshots to $TEMP/pocket-ui-walk/.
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
const liveVoice = (process.argv.find((a) => a.startsWith('--live-voice=')) || '--live-voice=E:/ExSecAI-Data/CONFIG/voice.json').split('=')[1];
const shots = path.join(os.tmpdir(), 'pocket-ui-walk');
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

const port = await freePort();
const vitePort = await freePort();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-pocket-ui-'));
const CONFIG = path.join(dataRoot, 'CONFIG');
fs.mkdirSync(CONFIG, { recursive: true });
fs.copyFileSync(liveVoice, path.join(CONFIG, 'voice.json'));
const voiceJson = () => JSON.parse(fs.readFileSync(path.join(CONFIG, 'voice.json'), 'utf8'));
const start = voiceJson();
console.log(`live-shaped start: backend=${start.output?.backend} voice=${start.output?.voice} speed=${start.output?.speed}`);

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
try {
  run('server', process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
    cwd: CODE_ROOT, env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(port), HTTPS_PORT: String(port + 1), NODE_ENV: 'test' },
  });
  await waitHttp(`http://127.0.0.1:${port}/api/tts/engines`);
  run('vite', process.execPath, [path.join(CLIENT, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(vitePort), '--strictPort'], {
    cwd: CLIENT, env: { ...process.env, PORT: String(port), HTTPS_PORT: String(port + 1) },
  });
  const origin = `http://127.0.0.1:${vitePort}`;
  await waitHttp(`${origin}/`);
  console.log(`dashboard :${port}, vite :${vitePort}, data root ${dataRoot}\n`);

  browser = await chromium.launch();
  for (const [label, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 430, height: 900 }]]) {
    // Each pass starts from the live-shaped file.
    fs.copyFileSync(liveVoice, path.join(CONFIG, 'voice.json'));
    const page = await browser.newPage({ viewport });
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    await page.goto(`${origin}/settings?section=voice`, { waitUntil: 'domcontentloaded' });
    await sleep(3000);
    await page.screenshot({ path: path.join(shots, `${label}-0-loaded.png`), fullPage: true });
    // The group ROW (its accessible name starts with the group title).
    await page.getByRole('button', { name: /^Spoken replies/ }).or(page.getByRole('link', { name: /^Spoken replies/ })).first().click();
    await sleep(1500);
    await page.screenshot({ path: path.join(shots, `${label}-0b-group.png`), fullPage: true });
    const engine = (name) => page.getByRole('button', { name, exact: true });
    await engine('Pocket TTS').waitFor({ timeout: 30_000 });
    check(`[${label}] the engine choice lists This device, Kokoro and Pocket TTS`,
      await engine('This device').isVisible() && await engine('Kokoro').isVisible() && await engine('Pocket TTS').isVisible());
    const voice = page.getByLabel('Voice', { exact: true });
    if (start.output?.backend === 'kokoro') {
      check(`[${label}] starts on the owner's kokoro voice`, (await voice.inputValue()) === start.output.voice, await voice.inputValue());
      check(`[${label}] kokoro shows a speed slider`, await page.getByRole('slider', { name: 'Speed' }).isVisible());
    }
    await page.screenshot({ path: path.join(shots, `${label}-1-start.png`), fullPage: true });

    await engine('Pocket TTS').click();
    await page.waitForFunction(() => document.body.innerText.includes('Natural pace'), null, { timeout: 15_000 });
    await sleep(800);
    check(`[${label}] choosing Pocket TTS saves backend=pocket`, voiceJson().output.backend === 'pocket', voiceJson().output.backend);
    const options = await voice.locator('option').allInnerTexts();
    check(`[${label}] the voice list is pocket's 27 voices`, options.length === 27 && options.includes('george'), `${options.length} options`);
    check(`[${label}] no speed slider on pocket; the reason is shown`, (await page.getByRole('slider', { name: 'Speed' }).count()) === 0
      && (await page.getByText(/has no speed control/).count()) > 0);
    await voice.selectOption('george');
    await sleep(800);
    check(`[${label}] picking george saves pocketVoice, and leaves the kokoro voice alone`,
      voiceJson().output.pocketVoice === 'george' && voiceJson().output.voice === start.output?.voice,
      `pocketVoice=${voiceJson().output.pocketVoice} voice=${voiceJson().output.voice}`);
    // The summaries live on the group list, one step back (the panel's own Back).
    await page.goBack();
    await page.getByRole('button', { name: /^Spoken replies/ }).or(page.getByRole('link', { name: /^Spoken replies/ })).first().waitFor({ timeout: 10_000 });
    const summary = await page.getByText(/Pocket TTS george/).count();
    check(`[${label}] the group summary reads "Pocket TTS george"`, summary > 0);
    await page.screenshot({ path: path.join(shots, `${label}-2-pocket.png`), fullPage: true });
    check(`[${label}] no page or console errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.close();
  }
} catch (err) {
  check('walk ran to the end', false, err.message);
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
