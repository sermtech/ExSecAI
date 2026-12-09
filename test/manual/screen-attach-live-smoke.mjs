/**
 * LIVE end-to-end smoke for the screenshot-attach path.
 *
 * This is the thing no unit test can claim: a REAL screenshot of this desktop,
 * encoded through the SAME canvas pipeline `captureOneFrame` uses, sent over
 * the REAL /ws/chat socket of a REAL dashboard, to the REAL model this machine
 * is configured with -- and an answer a human can check against the picture.
 *
 * It writes NOTHING into the live data root. `D:\ExSecAI-Data` has a retention
 * sweep running at all times, and this repo has already destroyed ~662 MB of
 * user downloads by writing into it while that sweep was live (2026-07-27).
 * Everything here happens in a throwaway root under TMP/.
 *
 *   node test/manual/screen-attach-live-smoke.mjs [path-to.png]
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { chromium } from 'playwright';
import { WebSocket } from 'ws';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..', '..');
const PNG = process.argv[2] || path.join(REPO, 'TMP', 'screenshare-live', 'desktop.png');
const PORT = 3997;
const MODEL = 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L-vision';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

/**
 * Encode exactly as the client does: fit to a 1280 long edge, JPEG q0.7,
 * strip the data: prefix. Done in a real Chromium canvas rather than an image
 * library, so the bytes are the ones the browser would actually produce.
 */
async function encodeLikeCaptureOneFrame(pngPath) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const b64 = fs.readFileSync(pngPath).toString('base64');
    return await page.evaluate(async (srcB64) => {
      const img = new Image();
      await new Promise((res, rej) => {
        img.onload = res; img.onerror = rej;
        img.src = 'data:image/png;base64,' + srcB64;
      });
      const longEdge = 1280;
      const longest = Math.max(img.width, img.height);
      const scale = longest <= longEdge ? 1 : longEdge / longest;
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      const url = canvas.toDataURL('image/jpeg', 0.7);
      return { data: url.slice(url.indexOf(',') + 1), width: w, height: h };
    }, b64);
  } finally {
    await browser.close();
  }
}

function seedRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenshare-live-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    default_model: MODEL,
    chat_backend: 'pi',
    chat_model_override: null,
    // Every stage that would spend a second model call is off: this smoke is
    // about ONE turn reaching ONE model with a picture attached.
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
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function main() {
  if (!fs.existsSync(PNG)) throw new Error(`No screenshot at ${PNG}`);

  console.log('--- encoding the real screenshot the way the client would ---');
  const frame = await encodeLikeCaptureOneFrame(PNG);
  const kb = Math.round((frame.data.length * 3) / 4 / 1024);
  console.log(`encoded ${frame.width}x${frame.height}, ~${kb} KB of JPEG (${frame.data.length} base64 chars)`);
  check('the frame encodes to a plausible screenshot size', kb > 20 && kb < 400, `${kb} KB`);

  const root = seedRoot();
  console.log('--- booting a throwaway dashboard at', root, '---');
  const server = spawn(process.execPath, [path.join(REPO, 'scripts', 'dashboard', 'server', 'index.js')], {
    env: { ...process.env, EXSECAI_DATA_DIR: root, PORT: String(PORT), DISABLE_BOTS: '1' },
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });

  try {
    const up = await waitForServer(`http://127.0.0.1:${PORT}/api/status`);
    check('the throwaway dashboard boots', up, up ? `port ${PORT}` : serverLog.slice(-800));
    if (!up) return;

    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
    // Every prompt names the chat on screen (2026-10-15); the server announces
    // it in chat_history on connect, so listen before anything can arrive.
    let shownChat = null;
    ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.type === 'chat_history') shownChat = m.chatId; });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    for (let i = 0; i < 50 && !shownChat; i++) await new Promise((r) => setTimeout(r, 100));

    let answer = '';
    let errored = null;
    let done = false;
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'text_delta') answer += m.delta || '';
      else if (m.type === 'error') errored = m.error;
      else if (m.type === 'agent_end' || m.type === 'turn_end') done = true;
    });

    // Deliberately GENERIC. The previous version asked about "the post in the
    // middle column", which only made sense for one screenshot; everything
    // screen-specific belongs in the sidecar, not here.
    const question =
      'Look at the attached screenshot of my screen and describe precisely what is on it: '
      + 'which application, the exact page/folder/window name, and any item or file names you can read. '
      + 'Quote text verbatim. If something is not visible, say so rather than guessing.';

    console.log('--- sending the turn (a local 9B on a busy GPU takes minutes) ---');
    const t0 = Date.now();
    ws.send(JSON.stringify({
      type: 'prompt',
      chatId: shownChat,
      text: question,
      images: [{ type: 'image', data: frame.data, mimeType: 'image/jpeg' }],
    }));

    const deadline = Date.now() + 15 * 60 * 1000;
    while (!done && !errored && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      if (answer.length > 0 && done) break;
    }
    const secs = ((Date.now() - t0) / 1000).toFixed(1);

    check('the guard did NOT refuse a vision-capable model', errored === null, errored || 'no error frame');
    check('the model produced an answer', answer.trim().length > 0, `${secs}s, ${answer.length} chars`);

    console.log('\n================ MODEL ANSWER (' + secs + 's) ================');
    console.log(answer.trim() || '(empty)');
    console.log('==============================================================\n');

    // GROUND TRUTH must travel WITH the image, never be baked in here.
    //
    // The first version of this harness hardcoded the contents of ONE
    // screenshot. Run again after the desktop had changed, it reported three
    // FAILs against an answer that was in fact perfect -- the instrument
    // accusing the app, a failure mode this repo has hit repeatedly. Content
    // checks now run ONLY when a sidecar supplies the answers, and say so
    // loudly when it does not.
    const expectPath = PNG.replace(/\.png$/i, '.expect.json');
    if (fs.existsSync(expectPath)) {
      for (const { name, pattern } of JSON.parse(fs.readFileSync(expectPath, 'utf-8'))) {
        check(name, new RegExp(pattern, 'i').test(answer));
      }
    } else {
      console.log('   NOTE: no ground truth beside the image (' + path.basename(expectPath) + '), so the '
        + 'answer above was NOT checked for accuracy -- only that one was produced. Write that file '
        + 'as [{"name":"names the folder","pattern":"outreach"}] to assert content.');
    }

    ws.close();
  } finally {
    server.kill();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('SMOKE FAILED:', e); process.exit(1); });
