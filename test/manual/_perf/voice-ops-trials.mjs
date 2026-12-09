/**
 * Does the agent actually operate the app, and how long does a turn take?
 *
 * Measures real chat turns over the real /ws/chat against a THROWAWAY data root seeded
 * with the owner's own advanced-settings and .env, so the numbers describe their setup
 * rather than a fresh install.
 *
 * TWO GUARDS, both learned the hard way on 2026-08-02:
 *  - The `exsecai-operate` skill hardcodes `http://localhost:3001`, which is the OWNER'S
 *    LIVE dashboard. A previous trial followed that skill and mutated their real config.
 *    Every prompt here therefore states this session's port explicitly, and that is
 *    itself part of what is measured: can it use the port it is told?
 *  - The owner's real advanced-settings.json is hashed before and after. If it changed,
 *    the run FAILS LOUDLY rather than reporting numbers.
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket } from 'ws';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REAL_ENV = String.raw`D:\ExSecAI-Data\.env`;
const REAL_SETTINGS = String.raw`D:\ExSecAI-Data\CONFIG\advanced-settings.json`;
const PORT = Number(process.env.SMOKE_PORT || 3979);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TURN_TIMEOUT_MS = 150000;

const realHashBefore = crypto.createHash('sha256').update(fs.readFileSync(REAL_SETTINGS)).digest('hex');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ops-'));
fs.copyFileSync(REAL_ENV, path.join(dataRoot, '.env'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });
fs.copyFileSync(REAL_SETTINGS, path.join(dataRoot, 'CONFIG', 'advanced-settings.json'));

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += d.toString(); });
child.stderr.on('data', (d) => { log += d.toString(); });

const settings = () => JSON.parse(fs.readFileSync(path.join(dataRoot, 'CONFIG', 'advanced-settings.json'), 'utf8'));

async function waitForServer() {
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* wait */ }
    if (child.exitCode !== null) throw new Error(`server exited\n${log.slice(-1200)}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server did not start\n${log.slice(-1200)}`);
}

const PREFIX = `This app's dashboard for THIS session is at ${ORIGIN} -- use that base URL, `
  + 'NOT port 3001. Answer briefly, in one or two sentences.\n\n';

/** Each trial: what to say, and how to tell from the outside whether it worked. */
const TRIALS = [
  { name: 'read the chat backend', prompt: 'Which backend is the chat using right now, and which model?',
    check: (text) => /\bpi\b|claude/i.test(text) },
  { name: 'read a budget setting', prompt: 'What is the daily cost budget set to in this app?',
    check: (text) => /\d/.test(text) },
  { name: 'list councils', prompt: 'How many councils exist in this app right now?',
    check: (text) => /\d|none|no councils/i.test(text) },
  { name: 'list ralph loops', prompt: 'How many ralph loops exist right now?',
    check: (text) => /\d|none|no /i.test(text) },
  { name: 'CHANGE the claude model', prompt: 'Set this app\'s chat claude model to sonnet.',
    check: () => settings().chat_claude_model === 'sonnet' },
  { name: 'CHANGE the backend', prompt: 'Now switch the chat backend to claude-code.',
    check: () => settings().chat_backend === 'claude-code' },
];

function runTurn(prompt) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
    let text = '';
    const tools = [];
    const t0 = Date.now();
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* already closing */ }
      resolve({ outcome, ms: Date.now() - t0, text: text.trim(), tools });
    };
    const timer = setTimeout(() => finish('timeout'), TURN_TIMEOUT_MS);
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'text_delta') text += m.delta || '';
      if (m.type === 'tool_start' && m.toolName) tools.push(m.toolName);
      if (m.type === 'error') { text += ` [error: ${m.error}]`; }
      // ONLY agent_end. `turn_end` fires per assistant turn and CLEARS the stream text
      // (channel-router.js:224), so a tool-calling turn emits it long before the agent
      // has said anything -- resolving on it scored six empty answers as six failures.
      if (m.type === 'agent_end') { clearTimeout(timer); finish('ok'); }
    });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'prompt', text: PREFIX + prompt })));
    ws.on('error', (e) => { clearTimeout(timer); text += ` [ws error: ${e.message}]`; finish('ws-error'); });
  });
}

async function main() {
  await waitForServer();
  console.log(`server ${ORIGIN}\nthrowaway root ${dataRoot}\n`);
  // Start from a known state so the two CHANGE trials are real transitions.
  const s = settings();
  s.chat_backend = 'pi'; s.chat_claude_model = null;
  fs.writeFileSync(path.join(dataRoot, 'CONFIG', 'advanced-settings.json'), JSON.stringify(s, null, 2) + '\n');

  const rows = [];
  for (const t of TRIALS) {
    const r = await runTurn(t.prompt);
    let ok = false;
    try { ok = !!t.check(r.text); } catch { ok = false; }
    rows.push({ ...t, ...r, ok });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${String(Math.round(r.ms / 1000)).padStart(3)}s  ${t.name}  [${r.outcome}]`
      + `  tools=${r.tools.join(',') || 'none'}`);
    console.log(`        said: ${JSON.stringify(r.text.replace(/\s+/g, ' ').slice(0, 220))}`);
  }

  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  console.log(`\n${rows.filter((r) => r.ok).length}/${rows.length} trials passed`);
  console.log(`turn seconds: min ${Math.round(times[0] / 1000)}  median ${Math.round(median / 1000)}  max ${Math.round(times[times.length - 1] / 1000)}`);
  const used = rows.filter((r) => r.tools.includes('settings_set')).length;
  console.log(`settings_set used in ${used} of the 2 change trials`);

  const realHashAfter = crypto.createHash('sha256').update(fs.readFileSync(REAL_SETTINGS)).digest('hex');
  if (realHashAfter !== realHashBefore) {
    console.log('\n*** THE OWNER\'S REAL advanced-settings.json CHANGED DURING THIS RUN ***');
    process.exitCode = 1;
  } else {
    console.log("owner's real config: unchanged (sha256 verified)");
  }
}

main().catch((e) => { console.error('trials failed:', e); process.exitCode = 1; })
  .finally(() => child.kill());
