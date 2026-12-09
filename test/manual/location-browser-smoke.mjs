/**
 * REAL CHROME check that the header toggle actually puts a position on the wire.
 *
 * This is the seam nothing else can reach: the unit tests mock the browser, and
 * the live smoke exercises the server helpers directly. What matters to the user
 * is that tapping one icon makes the NEXT message carry their coordinates -- so
 * this drives the real page with a real (simulated) GPS fix and reads the actual
 * WebSocket frame the app sends.
 *
 * Playwright's setGeolocation is the honest stand-in for a phone: the browser's
 * own Geolocation API answers it, so every line of client code under test is the
 * production one. What it CANNOT stand in for is a real device's permission
 * flow, its accuracy, or iOS Safari -- those remain untested.
 *
 * Chrome is driven with channel 'chrome': the bundled chromium is firewall
 * blocked on this machine (documented in CLAUDE.md).
 *
 * Prereq: the client must be built (npx vite build).
 *
 *   node test/manual/location-browser-smoke.mjs [--headed]
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3985);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');

// Boston City Hall, and a phone-grade accuracy.
const LAT = 42.3601;
const LON = -71.0589;

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-locb-'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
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
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* not up */ }
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('server did not start in time');
}

let browser;
try {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\n`);

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const context = await browser.newContext({
    permissions: ['geolocation'],
    geolocation: { latitude: LAT, longitude: LON, accuracy: 14 },
    // 127.0.0.1 is a secure context, so the Geolocation API is exposed exactly
    // as it would be over https on a phone.
    viewport: { width: 1280, height: 900 },
  });
  await context.addInitScript(() => {
    localStorage.setItem('secretary-chat-panel-open', 'true');
    localStorage.setItem('secretary-chat-panel-tab', 'chat');
  });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  // Record every frame the app sends on the chat socket.
  const sent = [];
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/ws/chat')) return;
    ws.on('framesent', (f) => {
      try { sent.push(JSON.parse(f.payload)); } catch { /* binary audio */ }
    });
  });

  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });

  // --- 1. the toggle is there and starts off ------------------------------
  const toggle = page.locator('button[aria-label^="Location"]');
  await toggle.first().waitFor({ timeout: 30000 });
  check('a location toggle is in the header', await toggle.count() === 1);
  check('it starts OFF', (await toggle.first().getAttribute('aria-pressed')) === 'false',
    String(await toggle.first().getAttribute('aria-label')));

  // --- 2. one tap turns it on, and it PERSISTS ----------------------------
  await toggle.first().click();
  await page.waitForFunction(
    () => document.querySelector('button[aria-label^="Location"]')?.getAttribute('aria-pressed') === 'true',
    null, { timeout: 15000 },
  ).catch(() => {});
  check('one tap turns it on', (await toggle.first().getAttribute('aria-pressed')) === 'true',
    String(await toggle.first().getAttribute('aria-label')));

  const persisted = await (await fetch(`${ORIGIN}/api/settings`)).json();
  check('it persisted to the server, not just this tab', persisted.location_enabled === true);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await toggle.first().waitFor({ timeout: 30000 });
  check('it survives a reload', (await toggle.first().getAttribute('aria-pressed')) === 'true');

  // --- 3. the next message carries the position ---------------------------
  sent.length = 0;
  const composer = page.locator('textarea').first();
  await composer.waitFor({ timeout: 20000 });
  await composer.fill('what is around me');
  await composer.press('Enter');

  await page.waitForTimeout(6000);
  const prompt = sent.find((m) => m.type === 'prompt');
  check('the turn was sent', !!prompt);
  check('it carries a position', !!prompt?.location, JSON.stringify(prompt?.location || null));
  if (prompt?.location) {
    check('the coordinates are the ones the device reported',
      Math.abs(prompt.location.latitude - LAT) < 0.001
      && Math.abs(prompt.location.longitude - LON) < 0.001,
      JSON.stringify(prompt.location));
    check('the ACCURACY travels with them', Number.isFinite(prompt.location.accuracy),
      String(prompt.location.accuracy));
  }

  // The message says so itself. On a phone there is no console and no network
  // tab, so this chip is the only way a person can tell a turn that carried a
  // position from one that did not -- the confusion that hid the Phoenix gap
  // for months behind a green header pill.
  const sentChip = page.locator('[role=img][aria-label^="location sent, within"]');
  check('the sent message says it carried a position',
    await sentChip.count() > 0,
    (await sentChip.first().getAttribute('aria-label').catch(() => '')) || 'no chip rendered');

  // --- 4. off means off ---------------------------------------------------
  await toggle.first().click();
  await page.waitForTimeout(1500);
  sent.length = 0;
  await composer.fill('and now');
  await composer.press('Enter');
  await page.waitForTimeout(4000);
  const second = sent.find((m) => m.type === 'prompt');
  check('after switching off, the next turn carries nothing', !!second && !second.location,
    JSON.stringify(second?.location ?? null));

  // --- 5. A DEVICE THAT CANNOT DELIVER SAYS SO ----------------------------
  // The desktop case, which is not hypothetical: with Windows location consent
  // set to Deny, Chrome refuses every site regardless of the site permission,
  // so the app must not report success. A fresh context with NO geolocation
  // permission reproduces the refusal (Playwright denies an ungranted prompt).
  const denied = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await denied.addInitScript(() => {
    localStorage.setItem('secretary-chat-panel-open', 'true');
    localStorage.setItem('secretary-chat-panel-tab', 'chat');
  });
  const deniedPage = await denied.newPage();
  const deniedSent = [];
  deniedPage.on('websocket', (ws) => {
    if (!ws.url().includes('/ws/chat')) return;
    ws.on('framesent', (f) => {
      try { deniedSent.push(JSON.parse(f.payload)); } catch { /* binary audio */ }
    });
  });
  await deniedPage.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });

  const deniedToggle = deniedPage.locator('button[aria-label^="Location"]').first();
  await deniedToggle.waitFor({ timeout: 30000 });
  await deniedToggle.click();            // sharing back ON, on a device that cannot deliver
  await deniedPage.waitForTimeout(2000);

  const deniedComposer = deniedPage.locator('textarea').first();
  await deniedComposer.waitFor({ timeout: 20000 });
  deniedSent.length = 0;
  await deniedComposer.fill('where am I');
  await deniedComposer.press('Enter');
  await deniedPage.waitForTimeout(6000);

  const deniedPrompt = deniedSent.find((m) => m.type === 'prompt');
  check('the turn still goes when the device refuses', !!deniedPrompt);
  check('and it carries no position', !!deniedPrompt && !deniedPrompt.location,
    JSON.stringify(deniedPrompt?.location ?? null));
  const failChip = deniedPage.locator('[role=img][aria-label^="location NOT sent"]');
  check('the message SAYS it carried none', await failChip.count() > 0,
    (await failChip.first().getAttribute('aria-label').catch(() => '')) || 'no chip rendered');
  // The pill must stop claiming it works. Before the shared provider it kept
  // its own copy of the failure state and stayed green through exactly this.
  const deniedLabel = String(await deniedToggle.getAttribute('aria-label'));
  check('the header pill stops saying it is working', /not working|unavailable/i.test(deniedLabel),
    deniedLabel);
  await denied.close();

  const realErrors = consoleErrors.filter((e) => !/favicon|manifest|WebSocket|Failed to load/i.test(e));
  check('no console errors', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

  // A real "Hey Phoenix" turn needs a microphone and the wake detector, which
  // this machine does not have -- so the spoken path is pinned where it can
  // actually run: src/hooks/useChatSocket.test.ts ("rides a PHOENIX turn") and
  // src/contexts/ChatSocketContext.test.tsx, both mutation-verified. What THIS
  // file proves is the property that makes those enough: the position is
  // attached by the socket every path shares, not by the composer.

  console.log(`\n${failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`}`);
} catch (err) {
  console.error('\nsmoke aborted:', err.message);
  console.error(serverLog.slice(-1200));
  failed++;
} finally {
  await browser?.close().catch(() => {});
  child.kill();
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(dataRoot, { recursive: true, force: true });
}

process.exit(failed === 0 ? 0 : 1);
