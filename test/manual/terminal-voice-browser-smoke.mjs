/**
 * REAL-BROWSER check for terminal dictation.
 *
 * The wiring is unit-tested and it typechecks; neither proves that a real
 * browser, pointed at a real server, actually RENDERS a microphone in the two
 * places the terminal is mounted -- and there is no page-level render test for
 * either of them. It also settles the one property no unit test can reach: the
 * chat composer's microphone and the terminal's microphone arbitrate the SAME
 * capture stream, because they are handed the same socket object.
 *
 * What it deliberately does NOT prove: anything acoustic. There is no microphone
 * on this box. Chrome is given a fake capture device, so a mic press opens a
 * real MediaStream and takes a real capture claim, but nothing is ever spoken
 * and no transcript is ever produced. Whether "git status" transcribes as
 * `git status` is the owner's to confirm.
 *
 * Chrome is driven with channel 'chrome': the bundled chromium is firewall
 * blocked on this machine (documented in CLAUDE.md).
 *
 * Spawns the dashboard against a THROWAWAY data root -- never D:\ExSecAI-Data,
 * whose sweeps are live (see the 2026-07-27 data-loss record).
 *
 * Terminals are the project-terminals UI (components/terminals/ProjectTerminals,
 * created over REST); the chat panel shows the General project's, the workspace
 * page the workspace's.
 *
 * Prereq: the client must be built (npx tsc -b && npx vite build).
 *
 *   node test/manual/terminal-voice-browser-smoke.mjs [--headed]
 */
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3987);
if ([3001, 3002, 8765].includes(PORT)) throw new Error(`refusing port ${PORT}: it belongs to a live service`);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');

/** The idle mic tooltip on a surface that never sends. This string IS an
 *  assertion: on every other surface it reads "release to send". */
const TERMINAL_MIC = 'button[title="Hold to record, release to insert"]';
/**
 * The chat composer's microphone. Discriminated by the very label this work
 * added: a composer mic offers to SEND, a terminal mic to INSERT. Scoping by
 * something visual would not do -- the terminal stays MOUNTED behind the chat
 * tab (display:none), so both microphones are in the DOM at once.
 */
const COMPOSER_MIC = 'button[title="Hold to record, release to send"]';

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-tvoice-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-tvoice-ws-'));
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# terminal voice smoke\n');

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

const child = spawn(process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d.toString(); });
child.stderr.on('data', (d) => { serverLog += d.toString(); });

async function waitForServer(timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* not up yet */ }
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('server did not start in time');
}

/** Every process below `pid` (the shells node-pty spawned). */
function descendants(pid) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'], { encoding: 'utf8' });
  const kids = new Map();
  for (const line of out.split(/\r?\n/)) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (!p) continue;
    if (!kids.has(pp)) kids.set(pp, []);
    kids.get(pp).push(p);
  }
  const all = [];
  const walk = (p) => { for (const k of kids.get(p) ?? []) { walk(k); all.push(k); } };
  walk(pid);
  return all;
}

const post = (p, body) => fetch(`${ORIGIN}${p}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
});

let browser;
try {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}\n`);

  const created = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'terminal-voice-smoke', directory: wsRoot }),
  })).json();
  const workspaceId = created.id || created.workspace?.id;
  if (!workspaceId) throw new Error(`no workspace id in ${JSON.stringify(created)}`);

  browser = await chromium.launch({
    channel: 'chrome',
    headless: !HEADED,
    // A fake capture device, so pressing a mic opens a real MediaStream and
    // takes a real capture claim without a permission prompt and without sound.
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
    ],
  });
  const context = await browser.newContext({ permissions: ['microphone'] });
  // Open the chat panel straight onto its Terminal tab (the General project's). Both keys are the
  // panel's own (ChatPanel.tsx STORAGE_KEY / TAB_STORAGE_KEY).
  await context.addInitScript(() => {
    localStorage.setItem('secretary-chat-panel-open', 'true');
    localStorage.setItem('secretary-chat-panel-tab', 'terminal');
  });
  const page = await context.newPage();

  // One terminal for the chat panel's project (General) and one for the workspace.
  const gen = await post('/api/terminal/projects/general/terminals');
  check('a General-project terminal was created over REST', gen.status < 300, String(gen.status));
  const wsTerm = await post(`/api/terminal/projects/${workspaceId}/terminals`);
  check('a workspace terminal was created over REST', wsTerm.status < 300, String(wsTerm.status));

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  // --- 1. the chat panel's Terminal tab ------------------------------------
  console.log('chat panel terminal:');
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.xterm', { timeout: 40000 });

  const chatMic = page.locator(TERMINAL_MIC);
  await chatMic.first().waitFor({ timeout: 20000 });
  check('a microphone is rendered in the chat terminal', await chatMic.count() === 1);
  check('its label promises to INSERT, never to send',
    !(await chatMic.first().getAttribute('title')).includes('send'));
  // It is deliberately disabled until the PTY reports `connected`, so this waits
  // rather than sampling: a mic that types into a socket nobody is reading is
  // worse than one that is briefly greyed out.
  const enabled = await page.waitForFunction(
    (sel) => document.querySelector(sel)?.disabled === false,
    TERMINAL_MIC, { timeout: 25000 },
  ).then(() => true).catch(() => false);
  check('it becomes enabled once the shell is connected', enabled);

  // No gear beside it: the terminal owns no Voice settings panel.
  const terminalGear = page.locator(`${TERMINAL_MIC} ~ button[title="Voice settings"]`);
  check('no settings gear beside the terminal mic', await terminalGear.count() === 0);

  // --- 2. one microphone per terminal, not one per pane --------------------
  // A split layout renders several terminal views; only the active one gets
  // the socket, so only it may show a mic.
  const splitBtn = page.getByRole('button', { name: 'Split terminal right' });
  if (await splitBtn.count() > 0) {
    await splitBtn.first().click();
    await page.waitForFunction(() => document.querySelectorAll('.xterm').length >= 2, null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1200);
    check('a split layout still shows exactly one terminal mic',
      await page.locator(TERMINAL_MIC).count() === 1,
      `saw ${await page.locator(TERMINAL_MIC).count()}`);
  } else {
    check('split terminal control found', false);
  }

  // --- 3. the two microphones share one capture stream ---------------------
  // The claim is taken in start() BEFORE the microphone opens, so this asserts
  // the arbitration itself, not the audio.
  console.log('one capture stream, arbitrated:');
  await page.getByRole('button', { name: 'Chat', exact: true }).first().click({ timeout: 10000 });
  await page.waitForTimeout(800);

  const composerMic = page.locator(COMPOSER_MIC);
  check('the chat composer still has its own microphone', await composerMic.count() === 1);

  if (await composerMic.count() === 1) {
    await composerMic.first().click();
    await page.waitForTimeout(3000);       // let start() take the claim

    // Back to the terminal, whose mic must now be refused. Its own label is
    // unchanged (it is idle), which is itself the check that it did not quietly
    // join the composer's session.
    await page.getByRole('button', { name: 'Terminal', exact: true }).first().click({ timeout: 10000 });
    await page.waitForTimeout(800);

    const mic = page.locator(TERMINAL_MIC);
    check('the terminal mic stayed idle rather than joining the composer session',
      await mic.count() === 1);

    if (await mic.count() === 1) {
      await mic.first().click();
      await page.waitForTimeout(1500);
      const busy = await page.locator('text=/microphone is busy/i').count();
      check('the terminal mic is refused while the composer holds the stream', busy > 0);
    }
  }

  // --- 4. the workspace Terminal surface -----------------------------------
  console.log('workspace terminal:');
  await page.goto(`${ORIGIN}/workspaces/${workspaceId}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click({ timeout: 30000 });
  await page.waitForSelector('.xterm', { timeout: 40000 });

  const wsMic = page.locator(TERMINAL_MIC);
  await wsMic.first().waitFor({ timeout: 20000 });
  check('a microphone is rendered in the workspace terminal', await wsMic.count() >= 1);
  check('its label promises to INSERT there too',
    !(await wsMic.first().getAttribute('title')).includes('send'));

  // --- 5. nothing broke --------------------------------------------------
  const realErrors = consoleErrors.filter((e) => !/favicon|manifest/i.test(e));
  check('no console errors', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

  console.log(`\n${failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`}`);
} catch (err) {
  console.error('\nsmoke aborted:', err.message);
  console.error(serverLog.slice(-2000));
  failed++;
} finally {
  await browser?.close().catch(() => {});
  let orphans = [];
  try { orphans = descendants(child.pid); } catch { /* best effort */ }
  const exited = new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
  child.kill();
  await exited;
  for (const pid of orphans) { try { process.kill(pid); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(dataRoot, { recursive: true, force: true });
  fs.rmSync(wsRoot, { recursive: true, force: true });
}

process.exit(failed === 0 ? 0 : 1);
