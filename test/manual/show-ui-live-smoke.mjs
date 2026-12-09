/**
 * LIVE check of show_ui (docs/plans/2026-10-08-generative-ui.md): a REAL model in the
 * MAIN chat, on a real server, is asked for data-shaped output. Checks that it calls
 * show_ui, that the saved assistant message carries the block on `activity.ui`, and that
 * every saved block passes the same validation the tool applies. Unit tests use fixtures;
 * only this run says whether a real model writes OpenUI Lang the validator accepts.
 *
 * Runs against a THROWAWAY data root; never D:\ExSecAI-Data. Spends one chat turn.
 *
 *   node test/manual/show-ui-live-smoke.mjs
 *   SMOKE_MODEL=<provider/model> SMOKE_PORT=3987 SMOKE_KEEP=1 node test/manual/show-ui-live-smoke.mjs
 *
 * SMOKE_KEEP=1 keeps the data root (the server still stops), so the chat can be viewed by
 * booting a server on it: EXSECAI_DATA_DIR=<root> PORT=<port> node --import tsx/esm
 * scripts/dashboard/server/index.js. Delete the root when done.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import WebSocket from 'ws';
import { uiSourceProblems } from '../../scripts/dashboard/server/lib/show-ui-tool.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3987);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MODEL = process.env.SMOKE_MODEL || 'hub/acct/opencode-go/deepseek-flash';
const KEEP = process.env.SMOKE_KEEP === '1';
const PROMPT = 'Using the show_ui tool, show me the four largest planets of the solar system: '
  + 'a table of name, diameter in km and number of known moons, and a bar chart of their '
  + 'diameters. Then answer in one sentence.';
const LA_TEXT = 'Can you put our quarterly revenue up as a chart? Q1 was 1.2 million, Q2 1.5 million, '
  + 'Q3 1.1 million and Q4 1.9 million.';

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-show-ui-'));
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

/** Connect; when history arrives send `send` (if any); resolve at `until(msg)` or timeout. */
function chatSession({ send = null, until = null, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
    const seen = [];
    const done = () => { clearTimeout(timer); try { ws.close(); } catch { /* closing */ } };
    const timer = setTimeout(done, timeoutMs);
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
      seen.push(msg);
      // A prompt names the chat on screen (2026-10-15): the one chat_history announced.
      if (msg.type === 'chat_history' && send) { ws.send(JSON.stringify(send.type === 'prompt' ? { chatId: msg.chatId, ...send } : send)); send = null; }
      if (until && until(msg)) done();
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    ws.on('close', () => resolve(seen));
  });
}

try {
  await waitForServer();
  console.log(`server up on ${ORIGIN} (pid ${child.pid})\ndata root ${dataRoot}\nmodel ${MODEL}\n`);

  const started = Date.now();
  const turn = await chatSession({
    send: { type: 'prompt', text: PROMPT },
    until: (m) => m.type === 'agent_end',
    timeoutMs: 240000,
  });
  console.log(`turn took ${((Date.now() - started) / 1000).toFixed(1)}s`);
  const errors = turn.filter((m) => m.type === 'error');
  check('the turn raised no error', errors.length === 0, errors.map((e) => e.error).join(' | '));
  check('the turn ended', turn.some((m) => m.type === 'agent_end'));

  const ends = turn.filter((m) => m.type === 'activity' && m.event?.type === 'tool_end');
  const starts = turn.filter((m) => m.type === 'activity' && m.event?.type === 'tool_start');
  const uiCalls = starts.filter((m) => /show_ui$/.test(m.event.tool)).map((m) => m.event.stepId);
  const refused = ends.filter((m) => uiCalls.includes(m.event.stepId) && m.event.outcome === 'error');
  check('the model called show_ui', uiCalls.length > 0, `${uiCalls.length} call(s)`);
  console.log(`      ${refused.length} of them refused by validation (the model may retry)`);
  for (const r of refused) console.log(`      refusal: ${String(r.event.output).slice(0, 400)}`);

  await new Promise((r) => setTimeout(r, 1500));
  const after = await chatSession({ until: (m) => m.type === 'chat_history', timeoutMs: 8000 });
  const history = after.find((m) => m.type === 'chat_history');
  const reply = [...(history?.messages || [])].reverse().find((m) => m.role === 'assistant');
  const blocks = reply?.activity?.ui || [];
  check('the saved reply carries the block(s) on activity.ui', blocks.length > 0, `${blocks.length} block(s)`);
  for (const b of blocks) {
    const problems = uiSourceProblems(b.source);
    check(`saved block "${b.title}" validates`, problems.length === 0, problems.join('; '));
    console.log(`\n--- ${b.title} ---\n${b.source}\n`);
  }
  check('the text reply stands on its own (non-empty)', !!reply?.content?.trim(), JSON.stringify(reply?.content?.slice(0, 200)));
  console.log(`reply: ${reply?.content}`);

  // --- Live Assist: a typed transcript chunk, the card it makes, and its block ----------
  const la = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/live-assist`);
    const seen = [];
    const timer = setTimeout(() => ws.close(), 240000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'start_session', config: { sessionMode: 'full', agentDescription: 'You assist in live business meetings: answer questions and show figures when asked.' } })));
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
      seen.push(msg);
      if (msg.type === 'session_started') {
        ws.send(JSON.stringify({ type: 'transcript_chunk', chunkId: 'c1', text: LA_TEXT }));
      }
      if (msg.type === 'card_end' || msg.type === 'chunk_noop' || msg.type === 'error') {
        ws.send(JSON.stringify({ type: 'stop_session' }));
        setTimeout(() => ws.close(), 1500);
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    ws.on('close', () => { clearTimeout(timer); resolve(seen); });
  });
  const laErrors = la.filter((m) => m.type === 'error');
  check('live assist raised no error', laErrors.length === 0, laErrors.map((e) => e.message).join(' | '));
  const cardEnd = la.find((m) => m.type === 'card_end');
  check('live assist made a card', !!cardEnd, cardEnd ? cardEnd.title : 'no card (NOOP?)');
  const laBlocks = cardEnd?.ui || [];
  check('the card carries a block', laBlocks.length > 0, `${laBlocks.length} block(s)`);
  for (const b of laBlocks) {
    const problems = uiSourceProblems(b.source);
    check(`live assist block "${b.title}" validates`, problems.length === 0, problems.join('; '));
    console.log(`\n--- ${b.title} ---\n${b.source}\n`);
  }
  if (!cardEnd) {
    console.log('      live assist messages:', la.filter((m) => m.type !== 'card_delta').map((m) => JSON.stringify(m).slice(0, 300)).join('\n        '));
    console.log('      server:', serverLog.split('\n').filter((l) => /LiveAssist/i.test(l)).slice(-15).join('\n        '));
  }
  const sessionsDir = path.join(dataRoot, 'LIVE-ASSIST-SESSIONS');
  const files = fs.existsSync(sessionsDir) ? fs.readdirSync(sessionsDir) : [];
  const savedCards = files.flatMap((f) => JSON.parse(fs.readFileSync(path.join(sessionsDir, f), 'utf8')).runs.flatMap((r) => r.cards));
  check('the saved session file carries the block', savedCards.some((c) => c.ui?.length), `${savedCards.length} saved card(s)`);

  console.log(`\n${failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`}`);
} catch (err) {
  console.error('\nsmoke aborted:', err.message);
  console.error(serverLog.slice(-2000));
  failed++;
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 500));
  if (KEEP) console.log(`\nKEPT data root: ${dataRoot}`);
  else fs.rmSync(dataRoot, { recursive: true, force: true });
}

process.exit(failed === 0 ? 0 : 1);
