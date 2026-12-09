/**
 * REPRO: "some of my screenshots are showing blank."
 *
 * One capture proves nothing about an intermittent fault, so this takes MANY --
 * through the real button, in the real built app, in real Chrome -- and judges
 * each one on its PIXELS rather than on whether it arrived.
 *
 * How a blank is detected: the frame is decoded and drawn small, and its
 * luminance spread is measured. A real screen has structure (spread well above
 * 10); a black or uniform frame has almost none. Byte size is reported beside it
 * as a second, independent signal -- a uniform 1280x800 JPEG compresses to a few
 * KB where a real screen is 70-200 KB -- so a verdict never rests on one
 * measure.
 *
 * The suspected cause: `getDisplayMedia` resolving and `video.play()` resolving
 * do NOT mean the compositor has delivered a frame yet. `readyState` can be 4
 * with the first painted frame still blank, and `captureOneFrame` draws
 * immediately. That race would be intermittent and load-dependent -- exactly
 * what was reported.
 *
 * Writes nothing into the live data root.
 *
 *   node test/manual/screen-blank-frame-repro.mjs [captures]
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..', '..');
const PORT = 3991;
const CAPTURES = Number(process.argv[2] || 8);
/**
 * WHICH SOURCE Chrome auto-picks. Default is the whole monitor, which is the
 * easy case; a WINDOW is the one prone to a black first frame, because the
 * capturer has to be attached to that window's compositor surface before it can
 * produce anything. Pass a window title fragment as argv[3].
 */
const SOURCE = process.argv[3] || 'Entire screen';

/** Luminance spread below this reads as "no picture". */
const BLANK_STDDEV = 6;

function seedRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blank-repro-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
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

/** Installed in the page: judge a base64 JPEG on its pixels. */
const MEASURE = `async (b64) => {
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = 'data:image/jpeg;base64,' + b64; });
  const w = 64, h = 40;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  let sum = 0, sum2 = 0, n = 0, min = 255, max = 0;
  for (let i = 0; i < px.length; i += 4) {
    const l = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    sum += l; sum2 += l * l; n++;
    if (l < min) min = l;
    if (l > max) max = l;
  }
  const mean = sum / n;
  return {
    stddev: Math.sqrt(Math.max(0, sum2 / n - mean * mean)),
    mean, min, max,
    width: img.naturalWidth, height: img.naturalHeight,
  };
}`;

async function main() {
  const dist = path.join(REPO, 'scripts', 'dashboard', 'client', 'dist', 'index.html');
  if (!fs.existsSync(dist)) throw new Error('client dist/ is missing -- run `npx vite build` first');

  const root = seedRoot();
  const server = spawn(process.execPath, [path.join(REPO, 'scripts', 'dashboard', 'server', 'index.js')], {
    env: { ...process.env, EXSECAI_DATA_DIR: root, PORT: String(PORT), DISABLE_BOTS: '1' },
    cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'],
  });

  let browser;
  const rows = [];
  try {
    if (!await waitForServer(`http://127.0.0.1:${PORT}/api/status`)) throw new Error('server did not boot');

    browser = await chromium.launch({
      channel: 'chrome',
      headless: false,
      args: [`--auto-select-desktop-capture-source=${SOURCE}`],
    });
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    await page.getByTitle('Open Panel').first().click();
    await page.waitForTimeout(1200);

    const btn = page.getByTitle(/Attach a screenshot/i).first();
    const chips = page.locator('span').filter({ hasText: /^Screen \d\d-\d\d-\d\d\.jpg$/ });

    console.log(`--- ${CAPTURES} captures through the real button ---\n`);
    for (let i = 1; i <= CAPTURES; i++) {
      const before = await chips.count();
      await btn.click();
      await chips.nth(before).waitFor({ state: 'visible', timeout: 60000 }).catch(() => {});

      // The newest chip's preview IS the captured bytes.
      const b64 = await page.evaluate(() => {
        const imgs = [...document.querySelectorAll('img')].filter((x) => x.src.startsWith('data:image/jpeg;base64,'));
        const last = imgs[imgs.length - 1];
        return last ? last.src.split(',')[1] : null;
      });
      if (!b64) { rows.push({ i, missing: true }); console.log(`  ${i}: NO FRAME`); continue; }

      const m = await page.evaluate(new Function('b64', `return (${MEASURE})(b64)`), b64);
      const kb = Math.round((b64.length * 3) / 4 / 1024);
      const blank = m.stddev < BLANK_STDDEV;
      rows.push({ i, kb, blank, ...m });
      console.log(
        `  ${String(i).padStart(2)}: ${blank ? 'BLANK' : 'ok   '} ` +
        `${String(kb).padStart(4)} KB  ${m.width}x${m.height}  ` +
        `stddev=${m.stddev.toFixed(1).padStart(6)}  mean=${m.mean.toFixed(1).padStart(5)}  ` +
        `min=${m.min.toFixed(0)} max=${m.max.toFixed(0)}`,
      );

      // Clear the chips so the next capture is unambiguous, and vary the wait so
      // the run is not accidentally in lockstep with one particular timing.
      for (const x of await page.locator('button[title="Remove"]').all()) await x.click().catch(() => {});
      await page.waitForTimeout(300 + (i % 3) * 400);
    }

    const measured = rows.filter((r) => !r.missing);
    const blanks = measured.filter((r) => r.blank);
    console.log(`\n${blanks.length}/${measured.length} captures were BLANK` +
      (rows.some((r) => r.missing) ? `, ${rows.filter((r) => r.missing).length} produced no frame at all` : ''));
    if (blanks.length) {
      console.log('REPRODUCED. Blank captures:', blanks.map((b) => `#${b.i} (${b.kb}KB, stddev ${b.stddev.toFixed(1)})`).join(', '));
    } else {
      console.log('NOT reproduced in this run -- which does not clear the code, only this sample.');
    }
    process.exitCode = blanks.length ? 1 : 0;
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((e) => { console.error('REPRO HARNESS FAILED:', e); process.exit(2); });
