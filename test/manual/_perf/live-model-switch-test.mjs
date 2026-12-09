/**
 * ONE-OFF, against the OWNER'S LIVE dashboard on :3001, at their explicit request:
 * ask the chat agent to switch the Pi chat model to Big Pickle, then back to Ornith 9B.
 *
 * This deliberately does NOT exercise `settings_set` -- that tool only knows
 * `chat_backend` and `chat_claude_model`. The Pi chat model is `chat_model_override`,
 * so the agent has to find its own route (the exsecai-operate capability map). That is
 * the point: it tests the GENERAL capability rather than the one purpose-built tool.
 *
 * Prints the before/after of the setting after every turn, so a claimed change and an
 * actual change cannot be confused -- which is exactly how the 2026-08-02 incident
 * reported success while writing a value nothing accepts.
 */
import { WebSocket } from 'ws';

const ORIGIN = 'http://127.0.0.1:3001';
const TURN_TIMEOUT_MS = 240000;

const readSettings = async () => (await fetch(`${ORIGIN}/api/settings`)).json();

function runTurn(prompt) {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:3001/ws/chat');
    let text = '';
    const tools = [];
    const t0 = Date.now();
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* closing */ }
      resolve({ outcome, ms: Date.now() - t0, text: text.trim(), tools });
    };
    const timer = setTimeout(() => finish('timeout'), TURN_TIMEOUT_MS);
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'text_delta') text += m.delta || '';
      if (m.type === 'tool_start' && m.toolName) tools.push(m.toolName);
      if (m.type === 'error') text += ` [error: ${m.error}]`;
      // agent_end only: turn_end fires per assistant turn and clears the stream text.
      if (m.type === 'agent_end') { clearTimeout(timer); finish('ok'); }
    });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'prompt', text: prompt })));
    ws.on('error', (e) => { clearTimeout(timer); text += ` [ws error: ${e.message}]`; finish('ws-error'); });
  });
}

async function step(label, prompt) {
  const before = await readSettings();
  const r = await runTurn(prompt);
  const after = await readSettings();
  console.log(`\n=== ${label} ===`);
  console.log(`  ${Math.round(r.ms / 1000)}s  [${r.outcome}]  tools=${r.tools.join(',') || 'none'}`);
  console.log(`  said: ${JSON.stringify(r.text.replace(/\s+/g, ' ').slice(0, 400))}`);
  console.log(`  chat_model_override: ${JSON.stringify(before.chat_model_override)} -> ${JSON.stringify(after.chat_model_override)}`);
  console.log(`  default_model:       ${JSON.stringify(before.default_model)} -> ${JSON.stringify(after.default_model)}`);
  return after;
}

async function main() {
  const start = await readSettings();
  console.log(`START  chat_model_override=${JSON.stringify(start.chat_model_override)}  `
    + `default_model=${JSON.stringify(start.default_model)}  backend=${JSON.stringify(start.chat_backend)}`);

  await step('SWITCH TO BIG PICKLE',
    'Change the chat model to zen big pickle (the model id is zen_bridge/big-pickle). Keep the backend on pi. Tell me briefly what you changed.');

  console.log('\n(waiting 20s, as asked)');
  await new Promise((r) => setTimeout(r, 20000));

  await step('SWITCH BACK TO ORNITH 9B',
    'Now change the chat model back to Ornith 9B (llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L). Still on pi. Tell me briefly what you changed.');
}

main().catch((e) => { console.error('failed:', e); process.exitCode = 1; });
