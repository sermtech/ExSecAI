/**
 * BROWSER smoke for the screenshot button, in real Chrome against the real
 * built app.
 *
 * No live share had ever been CLICKED in a browser before this feature's Phase
 * A; everything was unit-tested and smoke-proven at the seams. This drives the
 * production bundle: the real button, the real `captureOneFrame`, a REAL
 * `getDisplayMedia` grant, and the real outgoing WebSocket frame.
 *
 * `--auto-select-desktop-capture-source` makes Chrome answer getDisplayMedia
 * with a real desktop surface instead of showing the picker. Deliberately NOT
 * `--use-fake-device-for-media-stream`: that substitutes a fake track for
 * DISPLAY capture too, and this repo has already been burned by it (2026-07-31,
 * the share-audio matrix reported one audio track in all four cells including
 * the ones that must return none). A fake source here would prove nothing about
 * whether a real screen encodes.
 *
 * Writes nothing into the live data root -- throwaway root under the temp dir.
 *
 *   node test/manual/screen-attach-browser-smoke.mjs
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..', '..');
const PORT = 3996;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

function seedRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenshare-browser-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    // A model that CAN see, so nothing is refused before the frame is built.
    default_model: 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L-vision',
    chat_backend: 'pi',
    knowledge_graph: { enabled: false, auto_inject: {}, tools_enabled: {} },
    self_evolution: { enabled: false, auto_inject: {}, tools_enabled: {}, reflect_contexts: {} },
    memory_index: { auto_sync: 'off' },
  }, null, 2));
  return root;
}

async function waitForServer(url, ms = 120000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if ((await fetch(url)).ok) return true; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}


/**
 * Send a message and then ABORT the turn.
 *
 * The composer swaps Send for Stop while a turn streams, and the configured
 * model here is a local 9B that takes about a minute -- so without aborting,
 * the next send has no button to click. What is under test is what leaves the
 * BROWSER, not what the model answers, so cutting the turn short costs nothing.
 */
async function sendAndSettle(page, text) {
  await page.getByPlaceholder(/Message the agent/i).first().fill(text);
  await page.getByTitle(/^Send \(Enter\)/).first().click();
  await page.waitForTimeout(2500);
  const stop = page.getByTitle(/^Stop \(Ctrl\+C\)/);
  if (await stop.count() > 0) {
    await stop.first().click();
    await page.waitForTimeout(1500);
  }
}

async function main() {
  const dist = path.join(REPO, 'scripts', 'dashboard', 'client', 'dist', 'index.html');
  if (!fs.existsSync(dist)) throw new Error('client dist/ is missing -- run `npx vite build` first (it is gitignored)');

  const root = seedRoot();
  const server = spawn(process.execPath, [path.join(REPO, 'scripts', 'dashboard', 'server', 'index.js')], {
    env: { ...process.env, EXSECAI_DATA_DIR: root, PORT: String(PORT), DISABLE_BOTS: '1' },
    cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  let browser;
  try {
    const up = await waitForServer(`http://127.0.0.1:${PORT}/api/status`);
    check('the throwaway dashboard boots and serves the built client', up, up ? '' : log.slice(-600));
    if (!up) return;

    browser = await chromium.launch({
      // The installed Google Chrome, not the bundled chromium: the bundle is
      // firewall-blocked on this machine (every goto returns
      // ERR_NETWORK_ACCESS_DENIED) and only its headless shell is downloaded.
      channel: 'chrome',
      headless: false,   // getDisplayMedia needs a real compositor
      args: [
        // Verified by probe: this exact string is what Chrome matches on this
        // machine, and it grants a real monitor (label screen:0:0, surface
        // "monitor"). "Screen 1", "Screen" and ".*" all fall through to the
        // picker and hang.
        '--auto-select-desktop-capture-source=Entire screen',
       ],
    });
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();

    // Record every outgoing prompt frame, so the assertion is about what
    // actually left the browser rather than about the DOM.
    const sentPrompts = [];
    page.on('websocket', (ws) => {
      if (!ws.url().includes('/ws/chat')) return;
      ws.on('framesent', (f) => {
        const p = f.payload;
        if (typeof p !== 'string' && !Buffer.isBuffer(p)) return;
        if (p.length > 4_000_000) return;
        const head = p.slice(0, 40).toString();
        if (!head.includes('\prompt')) return;
        try { sentPrompts.push(JSON.parse(p.toString())); } catch { /* not json */ }
      });
    });

    const consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);

    // Open the slide-out chat panel.
    await page.getByTitle('Open Panel').first().click();
    await page.waitForTimeout(1500);

    const screenBtn = page.getByTitle(/Attach a screenshot/i).first();
    check('the screenshot button renders in the composer', await screenBtn.count() > 0);
    if (await screenBtn.count() === 0) return;

    const chipsBefore = await page.locator('img[alt=""]').count();
    const chipLocator = page.locator('span').filter({ hasText: /^Screen \d\d-\d\d-\d\d\.jpg$/ });
    await screenBtn.click();
    // WAIT FOR THE CHIP, do not sleep a fixed amount. The FIRST getDisplayMedia
    // call in a fresh Chrome starts the desktop-capture service, which on a
    // loaded machine can take far longer than a picked number -- two runs of
    // this smoke failed on an 8s sleep while an in-page probe proved the very
    // same build captured correctly. A fixed sleep was the flake, not the app.
    await chipLocator.first().waitFor({ state: 'visible', timeout: 60000 }).catch(() => {});
    // Any refusal surfaces as a toast, never silently -- read it so a failure
    // here names its own cause instead of just saying "no chip". Matched
    // against the EXACT strings captureOneFrame can raise: a loose /failed/ also
    // matched the dashboard's own "failed tasks" counter and printed a scary
    // line on a completely healthy run.
    const toastText = await page.evaluate(() =>
      [...document.querySelectorAll('*')]
        .filter((e) => e.children.length === 0
          && /produced no video|would not give a 2d canvas|could not be encoded|came back blank/i.test(e.textContent || ''))
        .map((e) => e.textContent.trim()).slice(0, 3).join(' | '));
    if (toastText) console.log('   [capture refusal]', toastText);

    const chip = chipLocator;
    const chipCount = await chip.count();
    check('clicking it produces a screenshot attachment chip', chipCount > 0,
      chipCount ? await chip.first().innerText() : `chips before=${chipsBefore}`);

    // The preview thumbnail is a data URL built from the captured bytes, so a
    // non-trivial length here means real pixels were encoded, not a stub.
    const previewLen = await page.evaluate(() => {
      const img = [...document.querySelectorAll('img')].find((i) => i.src.startsWith('data:image/jpeg'));
      return img ? img.src.length : 0;
    });
    check('the chip preview carries real encoded JPEG bytes', previewLen > 20000, `${previewLen} chars`);

    // Send it, and read what actually went onto the wire.
    await sendAndSettle(page, 'what is on my screen?');

    check('a prompt frame left the browser', sentPrompts.length > 0, `${sentPrompts.length} frame(s)`);
    const p = sentPrompts[0];
    check('the outgoing frame carries the captured image',
      !!p && Array.isArray(p.images) && p.images.length === 1 && p.images[0].mimeType === 'image/jpeg'
      && typeof p.images[0].data === 'string' && p.images[0].data.length > 20000,
      p?.images ? `${p.images.length} image, ${p.images[0]?.data?.length} base64 chars` : 'no images field');
    check('the image is raw base64, with no data: prefix',
      !!p?.images?.[0]?.data && !p.images[0].data.startsWith('data:'));

    // ---- Phase C: the LIVE share -------------------------------------------
    // Nothing in this feature had ever run a share end to end in a browser.
    const shareBtn = page.getByTitle(/Watch my screen/i).first();
    check('the live-share toggle renders in the composer', await shareBtn.count() > 0);

    if (await shareBtn.count() > 0) {
      await shareBtn.click();
      const pill = page.getByText('Sharing screen', { exact: true });
      // Wait for the share to actually be live, then give it sampling ticks
      // (1 fps) so a frame exists to hold -- the hash only keeps a frame the
      // screen has CHANGED into.
      await pill.waitFor({ state: 'visible', timeout: 60000 }).catch(() => {});
      await page.waitForTimeout(4000);
      check('an active share is unmissable -- the REC pill is shown', await pill.count() > 0);

      const before = sentPrompts.length;
      await sendAndSettle(page, 'what am I looking at?');

      const sharePrompt = sentPrompts[before];
      check('a message sent DURING a share carries the held frames',
        !!sharePrompt && Array.isArray(sharePrompt.images) && sharePrompt.images.length > 0
        && sharePrompt.images[0].data.length > 20000,
        sharePrompt?.images ? `${sharePrompt.images.length} frame(s), ${sharePrompt.images[0].data.length} chars`
          : 'no images on the wire');

      // Stopping must actually stop: the next message carries nothing.
      await page.getByTitle(/Stop sharing your screen/i).first().click();
      await page.waitForTimeout(1500);
      check('the pill goes away when the share is stopped',
        await page.getByText('Sharing screen', { exact: true }).count() === 0);

      const before2 = sentPrompts.length;
      await sendAndSettle(page, 'and now?');
      const afterStop = sentPrompts[before2];
      check('a message sent AFTER stopping carries no frames -- byte-identical to before the feature',
        !!afterStop && afterStop.images === undefined,
        afterStop ? `images=${String(JSON.stringify(afterStop.images)).slice(0, 40)}` : 'no frame sent');
    }

    const realErrors = consoleErrors.filter((e) => !/favicon|WebSocket is closed|ResizeObserver/i.test(e));
    check('no console errors', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));
  } finally {
    if (browser) await browser.close();
    server.kill();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('SMOKE FAILED:', e); process.exit(1); });
