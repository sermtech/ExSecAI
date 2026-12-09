/** Minimal: boot a throwaway dashboard, send one chat prompt over /ws/chat, print every
 *  event and the server log. Exists to find out WHY the voice harness got no reply. */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket } from 'ws';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REAL_ENV = 'D:\\ExSecAI-Data\\.env';
const PORT = Number(process.env.SMOKE_PORT || 3984);
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-turn-probe-'));
if (fs.existsSync(REAL_ENV)) fs.copyFileSync(REAL_ENV, path.join(dataRoot, '.env'));
console.log('data root', dataRoot);
console.log('.env keys:', fs.readFileSync(path.join(dataRoot, '.env'), 'utf8')
  .split('\n').map((l) => l.split('=')[0].trim()).filter(Boolean).join(', '));

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += d.toString(); });
child.stderr.on('data', (d) => { log += d.toString(); });

async function main() {
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/status`)).ok) break; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/chat`);
  const seen = [];
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    seen.push(m.type);
    if (['error', 'agent_error', 'agent_end', 'chat_error'].includes(m.type)) {
      console.log(`EVENT ${m.type}:`, JSON.stringify(m).slice(0, 500));
    }
  });
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'prompt', text: 'Reply with exactly the word PONG.' }));
  await new Promise((r) => setTimeout(r, 60000));
  console.log('\nevent types seen:', [...new Set(seen)].join(', ') || '(none)');
  console.log('\n--- server log tail ---\n' + log.slice(-3000));
  ws.close();
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => child.kill());
