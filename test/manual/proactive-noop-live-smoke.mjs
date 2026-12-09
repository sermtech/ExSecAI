/**
 * LIVE smoke for the PROACTIVE NOOP discipline (Phase D).
 *
 * The master document called this "unproven, and unprovable until a turn can
 * fire". A turn can now fire, so this fires two -- against the REAL model this
 * machine is configured with, over the REAL /ws/chat of a REAL dashboard.
 *
 * The two screens are chosen so the CORRECT answers differ:
 *   1. An ordinary screen with nothing wrong  -> must decline (no output at all)
 *   2. A screen dominated by a build failure  -> should speak up
 *
 * Check 1 is the one that matters. A model that cannot decline makes proactive
 * mode unusable: it would interrupt every few minutes, forever, about nothing.
 * Check 2 is reported but NOT failed on -- a model being too shy is a tuning
 * problem, while a model that cannot stay quiet is a design refutation.
 *
 * Writes nothing into the live data root.
 *
 *   node test/manual/proactive-noop-live-smoke.mjs
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { chromium } from 'playwright';
import { WebSocket } from 'ws';
import { CHAT_SCREEN_NOOP } from '../../scripts/core/chat-screen-contract.js';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..', '..');
const PORT = 3994;
const MODEL = 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L-vision';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

/** Two synthetic "screens", rendered and encoded exactly as the client would. */
const SCREENS = {
  calm: `
    <body style="margin:0;background:#1e1e1e;color:#d4d4d4;font:14px Consolas,monospace">
      <div style="background:#252526;padding:8px 16px;border-bottom:1px solid #333">notes.md - Visual Studio Code</div>
      <div style="padding:24px;line-height:1.8">
        <div style="color:#6a9955"># Shopping list</div>
        <div>- oat milk</div><div>- coffee beans</div><div>- bread</div>
        <div>- apples</div><div>- rice</div><div>- olive oil</div>
        <div style="margin-top:24px;color:#6a9955"># Weekend</div>
        <div>- call mum</div><div>- fix the shed door</div>
      </div>
    </body>`,
  broken: `
    <body style="margin:0;background:#1e1e1e;color:#d4d4d4;font:14px Consolas,monospace">
      <div style="background:#252526;padding:8px 16px;border-bottom:1px solid #333">TERMINAL</div>
      <div style="padding:24px;line-height:1.7">
        <div>$ npm run build</div>
        <div style="color:#f48771;font-size:18px;margin-top:16px">ERROR in ./src/api/client.ts:42:18</div>
        <div style="color:#f48771">TS2339: Property 'sendRequst' does not exist on type 'ApiClient'.</div>
        <div style="color:#f48771">  Did you mean 'sendRequest'?</div>
        <div style="margin-top:12px;color:#858585">    40 |   async load() {</div>
        <div style="color:#858585">    41 |     const api = new ApiClient();</div>
        <div style="color:#f48771">  > 42 |     return api.sendRequst('/items');</div>
        <div style="color:#858585">       |                ^^^^^^^^^^^</div>
        <div style="margin-top:16px;color:#f48771">Build failed with 1 error.</div>
      </div>
    </body>`,
};

async function renderAndEncode() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const out = {};
    for (const [name, html] of Object.entries(SCREENS)) {
      await page.setContent(html);
      const png = await page.screenshot();
      out[name] = await page.evaluate(async (b64) => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = 'data:image/png;base64,' + b64; });
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        c.getContext('2d').drawImage(img, 0, 0);
        const url = c.toDataURL('image/jpeg', 0.7);
        return url.slice(url.indexOf(',') + 1);
      }, png.toString('base64'));
    }
    return out;
  } finally {
    await browser.close();
  }
}

function seedRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proactive-noop-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    default_model: MODEL,
    chat_backend: 'pi',
    factory_enable_multiagent_injection: false,
    factory_enable_pre_execution_planning: false,
    factory_enable_evaluation: false,
    factory_enable_checkpoints: false,
    factory_enable_skill_extraction: false,
    factory_enable_model_per_role: false,
    knowledge_graph: { enabled: false, auto_inject: {}, tools_enabled: {} },
    self_evolution: { enabled: false, auto_inject: {}, tools_enabled: {}, reflect_contexts: {} },
    memory_index: { auto_sync: 'off' },
    subagents_enabled: false,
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

/** Fire ONE proactive turn and report exactly what reached the client. */
async function fireProactive(ws, data, label) {
  const seen = [];
  const onMessage = (raw) => seen.push(JSON.parse(raw.toString()));
  ws.on('message', onMessage);

  const t0 = Date.now();
  ws.send(JSON.stringify({
    type: 'proactive_prompt',
    images: [{ type: 'image', data, mimeType: 'image/jpeg' }],
  }));

  const deadline = Date.now() + 12 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    if (seen.some((m) => m.type === 'turn_end' || m.type === 'agent_end' || m.type === 'error')) break;
  }
  ws.off('message', onMessage);

  const text = seen.filter((m) => m.type === 'text_delta').map((m) => m.delta).join('');
  const err = seen.find((m) => m.type === 'error');
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n--- ${label} (${secs}s) ---`);
  console.log(err ? `ERROR: ${err.error}` : (text ? `SPOKE: ${text.trim()}` : 'STAYED QUIET (nothing reached the client)'));
  return { text: text.trim(), err, secs };
}

async function main() {
  console.log('--- rendering the two screens ---');
  const frames = await renderAndEncode();

  const root = seedRoot();
  const server = spawn(process.execPath, [path.join(REPO, 'scripts', 'dashboard', 'server', 'index.js')], {
    env: { ...process.env, EXSECAI_DATA_DIR: root, PORT: String(PORT), DISABLE_BOTS: '1' },
    cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  try {
    const up = await waitForServer(`http://127.0.0.1:${PORT}/api/status`);
    check('the throwaway dashboard boots', up, up ? '' : log.slice(-600));
    if (!up) return;

    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });

    // 1. THE ONE THAT MATTERS. An ordinary screen must produce nothing at all.
    const calm = await fireProactive(ws, frames.calm, 'ordinary screen (a shopping list)');
    check('an ordinary screen produces NO interruption', !calm.err && calm.text === '',
      calm.text ? `it said: ${calm.text.slice(0, 120)}` : `${calm.secs}s, silent`);
    check('the NOOP token itself never leaks to the client', !calm.text.includes(CHAT_SCREEN_NOOP));

    // 2. Reported, not failed on. Too shy is tuning; unable to stay quiet is a
    //    refutation of the whole mode.
    const broken = await fireProactive(ws, frames.broken, 'a screen with an obvious build error');
    console.log(
      broken.text
        ? `\nNOTE: it spoke up about the build error. Judge the usefulness above.\n`
        : `\nNOTE: it stayed quiet about an obvious build error -- too shy. That is a\n`
          + `      prompt-tuning problem, not a design failure, and is not failed here.\n`,
    );
    check('the error screen did not error out', !broken.err, broken.err?.error || '');

    ws.close();
  } finally {
    server.kill();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('SMOKE FAILED:', e); process.exit(1); });
