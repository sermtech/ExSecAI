/**
 * LIVE check that "reset to default" actually un-pins the chat model.
 *
 * The reported symptom was that picking the default did nothing, "not even when
 * I refresh". Both halves are checked here against a REAL server, because the
 * unit tests exercise the control flow and cannot see the round trip that made
 * the pin come back: the override lives in advanced-settings.json, and every
 * connect sends it to the client in `chat_history`, which writes it straight
 * back into the picker.
 *
 * The reset is sent WITHOUT ever prompting, which is the whole point -- that is
 * the state (no live agent session) where it used to be refused, and it is the
 * state the picker is used in most.
 *
 * Runs against a THROWAWAY data root; never D:\ExSecAI-Data.
 *
 *   node test/manual/chat-model-reset-live-smoke.mjs
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import WebSocket from 'ws';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3986);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const DEFAULT_MODEL = 'zen_bridge/big-pickle';
const PINNED_MODEL = 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L';

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-model-reset-'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });
const cfgPath = path.join(dataRoot, 'CONFIG', 'advanced-settings.json');
fs.writeFileSync(cfgPath, JSON.stringify({
  default_model: DEFAULT_MODEL,
  chat_model_override: PINNED_MODEL,
}, null, 2));

const readOverride = () => JSON.parse(fs.readFileSync(cfgPath, 'utf8')).chat_model_override;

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

/** Connect, collect messages for a while, optionally send one, then close. */
function chatSession({ send = null, holdMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
    const seen = [];
    const timer = setTimeout(() => { try { ws.close(); } catch { /* closing */ } }, holdMs);
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
      seen.push(msg);
      // Send the reset only once the server has told us where it stands.
      if (msg.type === 'chat_history' && send) { ws.send(JSON.stringify(send)); send = null; }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    ws.on('close', () => { clearTimeout(timer); resolve(seen); });
  });
}

try {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\n`);

  // --- 1. the pin is live and is what the client would be told ---------------
  const before = await chatSession({ holdMs: 3000 });
  const historyBefore = before.find((m) => m.type === 'chat_history');
  check('the server reports the pinned model on connect',
    historyBefore?.chatModel === PINNED_MODEL, `got ${historyBefore?.chatModel}`);
  check('the pin is on disk', readOverride() === PINNED_MODEL);

  // --- 2. reset, with NO prompt ever sent (so no agent session exists) -------
  // This is exactly the client's reset: reload_model with no modelSpec, which is
  // what `modelSpec ?? undefined` puts on the wire.
  const during = await chatSession({ send: { type: 'reload_model' }, holdMs: 8000 });
  const errors = during.filter((m) => m.type === 'error');
  check('the reset is not refused', errors.length === 0,
    errors.map((e) => e.error).join(' | '));
  const changed = during.find((m) => m.type === 'model_changed');
  check('the server reports switching to the settings default',
    changed?.provider === 'zen_bridge' && changed?.modelId === 'big-pickle',
    JSON.stringify(changed || null));

  // --- 3. it actually cleared, and survives a fresh connection --------------
  check('the pin is cleared on disk', readOverride() === null, String(readOverride()));

  const after = await chatSession({ holdMs: 3000 });
  const historyAfter = after.find((m) => m.type === 'chat_history');
  check('a fresh connect no longer hands the pin back',
    historyAfter?.chatModel === null || historyAfter?.chatModel === undefined,
    `got ${historyAfter?.chatModel}`);

  console.log(`\n${failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`}`);
} catch (err) {
  console.error('\nsmoke aborted:', err.message);
  console.error(serverLog.slice(-1500));
  failed++;
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(dataRoot, { recursive: true, force: true });
}

process.exit(failed === 0 ? 0 : 1);
