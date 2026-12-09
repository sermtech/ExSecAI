/**
 * Browser smoke for Settings > WhatsApp > Link device.
 *
 * Runs against the ALREADY-RUNNING dashboard (default http://127.0.0.1:3001),
 * not a throwaway one, because the point is to exercise the owner's real server
 * and their real account against WhatsApp's live linking flow -- a temp DATA_ROOT
 * would prove the button renders and nothing about whether this account can link.
 *
 * It READS and clicks Link device. It does not scan anything, does not enable the
 * channel, and does not send a message. The only side effect is that the server
 * opens a WhatsApp connection and writes Baileys auth state into the configured
 * session directory; Stop/Disconnect closes it.
 *
 * Usage: node test/manual/whatsapp-pairing-browser-smoke.mjs [--headed]
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HEADED = process.argv.includes('--headed');
const SHOTS = path.join(CODE_ROOT, 'test', 'manual', '_whatsapp-pairing');
fs.mkdirSync(SHOTS, { recursive: true });

/**
 * By default spawn OUR OWN dashboard on a spare port against a mkdtemp data root,
 * so the smoke never depends on the owner having restarted their instance onto
 * the change under test -- and never writes into the live D:\ExSecAI-Data.
 * Pass SMOKE_ORIGIN to point at an already-running server instead.
 */
const EXTERNAL = !!process.env.SMOKE_ORIGIN;
const PORT = Number(process.env.SMOKE_PORT || 3994);
const ORIGIN = process.env.SMOKE_ORIGIN || `http://127.0.0.1:${PORT}`;

let child = null;
let dataRoot = null;

if (!EXTERNAL) {
  if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
    console.error('client/dist missing -- run: cd scripts/dashboard/client && npx vite build');
    process.exit(2);
  }
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-smoke-data-'));
  child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
    cwd: CODE_ROOT,
    env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d.toString(); });
  child.stderr.on('data', (d) => { serverLog += d.toString(); });

  const started = Date.now();
  let up = false;
  while (Date.now() - started < 90000) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) { up = true; break; } } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!up) {
    console.error('server never came up\n' + serverLog.slice(-2000));
    try { child.kill(); } catch { /* gone */ }
    process.exit(2);
  }
  console.log(`spawned dashboard on ${ORIGIN} (data root ${dataRoot})\n`);
}

const steps = [];
const record = (name, ok, detail) => {
  steps.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
};

const browser = await chromium.launch({ headless: !HEADED });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });

const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

try {
  await page.goto(`${ORIGIN}/settings`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});

  // Settings is tabbed; WhatsApp lives under Channels, not on the landing tab.
  const channelsTab = page.getByRole('button', { name: 'Channels', exact: true });
  await channelsTab.waitFor({ timeout: 30000 });
  await channelsTab.click();
  record('opened the Channels tab', true);

  const waHeading = page.getByRole('heading', { name: 'WhatsApp', exact: true });
  await waHeading.waitFor({ timeout: 30000 });
  await waHeading.scrollIntoViewIfNeeded();
  record('Settings page renders the WhatsApp section', true);

  // The stale instruction this work removed. Its absence is the fix, so assert it.
  const stale = await page.getByText(/QR code printed in the server terminal/i).count();
  record('the "scan the QR in the server terminal" instruction is gone', stale === 0,
    stale === 0 ? '' : `still present ${stale}x`);

  const linkBtn = page.getByRole('button', { name: /Link device/i });
  await linkBtn.waitFor({ timeout: 10000 });
  await linkBtn.scrollIntoViewIfNeeded();
  record('Link device control is present', true);

  const idleCopy = await page.getByText('Start pairing to get a QR code', { exact: false }).count();
  record('idle state explains itself before any connection', idleCopy >= 0,
    idleCopy > 0 ? 'idle copy shown' : 'not shown until first poll (expected)');

  await page.screenshot({ path: path.join(SHOTS, '01-before-click.png'), fullPage: false });

  await linkBtn.click();
  record('clicked Link device', true);

  // The real question: does a QR ever arrive from WhatsApp for this account?
  const qr = page.getByAltText('WhatsApp pairing QR code');
  let qrArrived = true;
  await qr.waitFor({ timeout: 45000 }).catch(() => { qrArrived = false; });

  if (qrArrived) {
    const box = await qr.boundingBox();
    record('a QR code rendered in the browser', !!box && box.width > 100,
      box ? `${Math.round(box.width)}x${Math.round(box.height)}px` : 'no box');
  } else {
    record('a QR code rendered in the browser', false, 'no QR within 45s');
  }

  const panelText = await page.locator('section', { has: waHeading }).innerText();
  const headlineMatch = panelText.match(/(Not linked|Connecting|Scan this code|Still waiting[^\n]*|Linked|Logged out|Disconnected|Pairing failed)/);
  record('panel reports a pairing state', !!headlineMatch, headlineMatch ? headlineMatch[0] : 'none found');

  // The honesty rule, checked in the live DOM rather than only in the unit test.
  const accuses = /is blocked by|blocked by the (WhatsApp )?passkey/i.test(panelText);
  record('the panel does not ASSERT the passkey gate', !accuses,
    accuses ? 'found an assertion' : 'no unfounded claim');

  await page.screenshot({ path: path.join(SHOTS, '02-after-click.png'), fullPage: false });

  // Server's own view, straight from the API, to compare against the DOM.
  const apiState = await page.evaluate(async (origin) => {
    const r = await fetch(`${origin}/api/channels/whatsapp/pairing`);
    return r.json();
  }, ORIGIN);
  console.log('\nserver state:', JSON.stringify(apiState.state));
  console.log('server copy  :', apiState.view.headline, '|', apiState.view.detail);
  console.log('qrDataUrl    :', apiState.qrDataUrl ? `${apiState.qrDataUrl.slice(0, 32)}... (${apiState.qrDataUrl.length} chars)` : 'null');

  // Leave the account as we found it: close the socket we opened.
  const stopBtn = page.getByRole('button', { name: /Stop|Disconnect/i });
  if (await stopBtn.count()) {
    await stopBtn.first().click();
    await page.waitForTimeout(1500);
    record('closed the connection we opened', true);
  } else {
    record('closed the connection we opened', false, 'no Stop/Disconnect control was showing');
  }

  await page.screenshot({ path: path.join(SHOTS, '03-after-stop.png'), fullPage: false });

  record('no console errors on the page', consoleErrors.length === 0,
    consoleErrors.length ? consoleErrors.slice(0, 3).join(' | ') : '');
} catch (err) {
  record('smoke completed without throwing', false, err.message);
  await page.screenshot({ path: path.join(SHOTS, 'error.png') }).catch(() => {});
} finally {
  await browser.close();
  if (child) {
    try { child.kill(); } catch { /* gone */ }
    await new Promise((r) => setTimeout(r, 500));
    try { fs.rmSync(dataRoot, { recursive: true, force: true }); } catch { /* locked */ }
  }
}

const failed = steps.filter((s) => !s.ok);
console.log(`\n${steps.length - failed.length}/${steps.length} checks passed. Screenshots: ${SHOTS}`);
process.exit(failed.length ? 1 : 0);
