/**
 * LIVE A/B of the Rich UI block (core/rich-ui.js): the SAME data-shaped question, which
 * never mentions show_ui, asked in a fresh main chat with Fast OFF and Fast ON,
 * round-robin so provider drift hits both arms alike. Reports per turn whether the model
 * called show_ui and how long the turn took. Expected: OFF calls show_ui, ON never does,
 * and ON is not slower than it was before Rich UI existed (ON's turn text is unchanged).
 *
 * Runs against a THROWAWAY data root; never D:\ExSecAI-Data. Spends 2 x ROUNDS turns.
 *
 *   SMOKE_MODEL=<provider/model> SMOKE_PORT=3988 ROUNDS=3 node test/manual/rich-ui-live-ab.mjs
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import WebSocket from 'ws';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3988);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MODEL = process.env.SMOKE_MODEL || 'hub/acct/opencode-go/deepseek-v4.1-flash';
const ROUNDS = Number(process.env.ROUNDS || 3);
const PROMPT = 'Compare the four largest planets of the solar system by diameter in km '
  + 'and number of known moons. Answer from what you know; do not search or read files.';

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-rich-ui-ab-'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });
fs.writeFileSync(path.join(dataRoot, 'CONFIG', 'advanced-settings.json'),
  JSON.stringify({ default_model: MODEL, chat_activity_save: 'steps' }, null, 2));

const child = spawn(process.execPath, ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), OPENUI_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d.toString(); });
child.stderr.on('data', (d) => { serverLog += d.toString(); });

async function waitForServer(timeoutMs = 90000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* not up */ }
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('server did not start in time');
}

/** One turn in a NEW chat with the chat's Fast override set to `fast`. */
function turn(fast) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
    let stage = 'connect';
    let chatId = null;
    let started = 0;
    let uiCalls = 0;
    const errors = [];
    const timer = setTimeout(() => { errors.push('timeout'); ws.close(); }, 240000);
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === 'error') { errors.push(msg.error); if (stage === 'run') { stage = 'error'; clearTimeout(timer); ws.close(); } }
      if (stage === 'connect' && msg.type === 'chat_history') {
        stage = 'new'; ws.send(JSON.stringify({ type: 'new_session' }));
      } else if (stage === 'new' && msg.type === 'chat_history' && msg.chatId) {
        stage = 'fast'; chatId = msg.chatId;
        ws.send(JSON.stringify({ type: 'set_fast_override', value: fast }));
      } else if (stage === 'fast' && msg.type === 'fast_override_updated') {
        stage = 'run'; started = Date.now();
        ws.send(JSON.stringify({ type: 'prompt', chatId, text: PROMPT }));
      } else if (stage === 'run') {
        if (msg.type === 'activity' && msg.event?.type === 'tool_start' && /show_ui$/.test(msg.event.tool)) uiCalls++;
        if (msg.type === 'agent_end') { stage = 'done'; clearTimeout(timer); ws.close(); }
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    ws.on('close', () => resolve({ fast, seconds: started ? (Date.now() - started) / 1000 : NaN, uiCalls, errors, stage }));
  });
}

let failed = 0;
try {
  await waitForServer();
  console.log(`server up on ${ORIGIN}\ndata root ${dataRoot}\nmodel ${MODEL}\n`);
  const rows = [];
  for (let i = 0; i < ROUNDS; i++) {
    for (const fast of (i % 2 ? [true, false] : [false, true])) {
      const r = await turn(fast);
      rows.push(r);
      console.log(`fast=${String(fast).padEnd(5)} show_ui calls=${r.uiCalls} ${r.seconds.toFixed(1)}s ${r.stage}${r.errors.length ? ' errors=' + r.errors.join(' | ') : ''}`);
    }
  }
  const arm = (f) => rows.filter((r) => r.fast === f);
  for (const f of [false, true]) {
    const rs = arm(f);
    const secs = rs.map((r) => r.seconds).sort((a, b) => a - b);
    console.log(`\nfast=${f}: turns with show_ui ${rs.filter((r) => r.uiCalls > 0).length}/${rs.length}, `
      + `median ${secs[Math.floor(secs.length / 2)].toFixed(1)}s, min ${secs[0].toFixed(1)}s, max ${secs[secs.length - 1].toFixed(1)}s`);
  }
  if (arm(true).some((r) => r.uiCalls > 0)) { failed++; console.log('FAIL  a fast turn called show_ui'); }
  if (!arm(false).some((r) => r.uiCalls > 0)) { failed++; console.log('FAIL  no non-fast turn called show_ui'); }
  if (rows.some((r) => r.stage !== 'done')) { failed++; console.log('FAIL  a turn did not finish'); }
} catch (err) {
  console.error('\nA/B aborted:', err.message);
  console.error(serverLog.slice(-2000));
  failed++;
} finally {
  child.kill();
  // The terminal host is detached by design (it outlives a dashboard restart), so it
  // survives child.kill(); stop the one this run's root spawned, by PID.
  const ps = spawn('powershell', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(dataRoot)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`],
  { stdio: 'ignore' });
  await new Promise((r) => ps.on('exit', r));
  fs.rmSync(dataRoot, { recursive: true, force: true });
}
process.exit(failed === 0 ? 0 : 1);
