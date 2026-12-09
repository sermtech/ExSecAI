/**
 * Live proof of the claude Stop path (claude-backend.js#interruptTurn): a real
 * `claude` child, stopped mid-tool by a stdin interrupt, must end the turn
 * quickly, emit NO error / turn_end for it, keep the SAME process, and answer
 * the next prompt with the stopped turn's context. Costs two small haiku turns
 * on the owner's subscription.
 *
 *   node --import tsx/esm test/manual/claude-interrupt-live.mjs
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createClaudeBackend } from '../../scripts/dashboard/server/lib/backends/claude-backend.js';

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-int-live-'));
const spawned = [];
const killed = [];
const backend = createClaudeBackend({
  cwd,
  projectRoot: path.resolve(import.meta.dirname, '../..'),
  model: 'claude-haiku-4-5',
  killImpl: (c) => { killed.push(c.pid); c.kill(); },
});
const events = [];
let toolStarted;
const toolSeen = new Promise((r) => { toolStarted = r; });
let ended;
const turnEnded = new Promise((r) => { ended = r; });
backend.subscribe((e) => {
  events.push(e.type);
  if (e.type === 'tool_start') toolStarted();
  if (e.type === 'agent_end' || e.type === 'error') ended(e);
});
const checks = [];
const check = (ok, what) => { checks.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); };

await backend.prompt({ text: 'Remember the word PELICAN. Then run this exact bash command and wait for it: sleep 30 && echo finished. Then tell me it finished.' });
await Promise.race([toolSeen, new Promise((_, rej) => setTimeout(() => rej(new Error('no tool_start in 60s')), 60000))]);
await new Promise((r) => setTimeout(r, 1500)); // the sleep is now running
const before = events.length;
const t0 = Date.now();
await backend.abort();
const stopMs = Date.now() - t0;
check(stopMs < 3000, `stop confirmed by the CLI in ${stopMs}ms (under the 3000ms kill fallback)`);
check(killed.length === 0, 'no kill was needed');
const leaked = events.slice(before).filter((t) => ['error', 'turn_end', 'agent_end', 'text_delta'].includes(t));
check(leaked.length === 0, `the stopped turn emitted nothing (${leaked.join(',') || 'none'})`);

events.length = 0;
let answer = '';
backend.subscribe((e) => { if (e.type === 'turn_end') answer = e.text; });
await backend.prompt({ text: 'What word did I ask you to remember? Reply with just the word.' });
const last = await Promise.race([turnEnded, new Promise((_, rej) => setTimeout(() => rej(new Error('no answer in 60s')), 60000))]);
check(last.type === 'agent_end', `next turn completed (${last.type}${last.error ? ': ' + last.error : ''})`);
check(/PELICAN/i.test(answer), `context survived the stop (answer: ${JSON.stringify(answer.slice(0, 40))})`);
check(killed.length === 0, 'still the same process');
await backend.dispose();
// The disposed child is tree-killed asynchronously and holds its cwd for a moment.
await new Promise((r) => setTimeout(r, 2000));
try { fs.rmSync(cwd, { recursive: true, force: true }); } catch (err) { console.log('left temp dir behind:', cwd, err.code); }
console.log(checks.every(Boolean) ? 'ALL PASS' : 'FAILED');
process.exit(checks.every(Boolean) ? 0 : 1);
