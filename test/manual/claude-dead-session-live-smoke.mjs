/**
 * LIVE proof that a chat holding a dead `claudeSessionId` recovers.
 *
 * Everything else about this fix is unit-tested against a fake child process,
 * which can only ever confirm that the code does what I think the CLI does.
 * This drives the REAL `claude` binary with a session id that genuinely does
 * not exist, and asserts the turn still gets answered.
 *
 * Runs in a throwaway temp dir, never a real workspace or DATA_ROOT.
 *   node test/manual/claude-dead-session-live-smoke.mjs
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createClaudeBackend } from '../../scripts/dashboard/server/lib/backends/claude-backend.js';
import { writeAppendPromptFile, renderTranscriptForSeed } from '../../scripts/dashboard/server/lib/backends/claude-seed.js';

const DEAD_SID = '00000000-dead-4000-8000-000000000001'; // valid shape, no transcript anywhere
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`);
};

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-dead-session-'));
fs.writeFileSync(path.join(cwd, 'README.md'), 'throwaway smoke dir\n');

// The transcript the app would have on disk for this chat. The recovery is only
// worth anything if THIS survives into the fresh session, so the probe asks for
// a fact that exists nowhere else.
const seedFile = writeAppendPromptFile(renderTranscriptForSeed([
  { role: 'user', content: 'Remember this: the anniversary venue codeword is PELICAN-7731.' },
  { role: 'assistant', content: 'Noted -- the venue codeword is PELICAN-7731.' },
]));

const lost = [];
const events = [];
let text = '';
const backend = createClaudeBackend({
  cwd,
  projectRoot: process.cwd(),
  sessionId: DEAD_SID,
  appendSystemPromptFile: seedFile,
  onSessionLost: (sid) => lost.push(sid),
});
backend.subscribe((e) => {
  events.push(e);
  if (e.type === 'text_delta') text += e.delta;
});

const done = new Promise((resolve) => {
  backend.subscribe((e) => { if (e.type === 'turn_end' || e.type === 'error') resolve(e); });
});
const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('no turn_end within 180s')), 180_000));

try {
  console.log(`cwd: ${cwd}\nresuming dead session: ${DEAD_SID}\n`);
  await backend.prompt({ text: 'What is the venue codeword? Reply with just the codeword, nothing else.' });
  const final = await Promise.race([done, timeout]);

  check('the CLI refused the dead session and the backend noticed', lost.length === 1 && lost[0] === DEAD_SID,
    `onSessionLost fired ${lost.length}x`);
  check('the turn was answered rather than failing', final.type === 'turn_end',
    final.type === 'error' ? `error: ${final.error}` : 'turn_end');
  const answer = (final.text || text || '').trim();
  check('the fresh session carried the prior conversation', /PELICAN-7731/.test(answer),
    JSON.stringify(answer.slice(0, 120)));
  check('the user was shown no error', events.filter((e) => e.type === 'error').length === 0);
} catch (err) {
  check('smoke completed', false, err.message);
} finally {
  await backend.dispose();
  try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* best-effort */ }
  try { fs.rmSync(seedFile, { force: true }); } catch { /* best-effort */ }
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
