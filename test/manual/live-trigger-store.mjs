/**
 * LIVE check: an email trigger gated by the google-all local store fires once
 * for one new matching message (docs/plans/2026-10-26-email-trigger-local-store.md).
 *
 *   node test/manual/live-trigger-store.mjs <account>
 *
 * Runs the REAL trigger daemon against the REAL store and Gmail, in a throwaway
 * data root (never the live one). The only seam replaced is the supervisor spawn,
 * so a fire is counted instead of starting an agent. The test message is INSERTED
 * (users.messages.insert, never sent) and trashed at the end.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createTriggerDaemon } from '../../scripts/dashboard/server/lib/trigger-daemon.js';

const account = process.argv[2];
if (!account) { console.error('usage: node test/manual/live-trigger-store.mjs <account>'); process.exit(2); }
const SKILL = 'C:/Users/user/.pi/agent/skills/google-all';
const TASK = 'live-store.md';
const stamp = `exsecai-store-${Date.now()}`;
const STORE_MAX_AGE_S = 60; // google-all default: a younger copy is served without a sync

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-trig-store-'));
const tasksDir = path.join(root, 'TASKS');
fs.mkdirSync(tasksDir, { recursive: true });
fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
fs.mkdirSync(path.join(root, '.pi', 'skills'), { recursive: true });
const junction = path.join(root, '.pi', 'skills', 'google-all');
const mk = spawnSync('cmd', ['/c', 'mklink', '/J', junction, path.resolve(SKILL)], { encoding: 'utf8' });
if (mk.status !== 0) throw new Error(`mklink failed: ${mk.stderr || mk.stdout}`);
fs.writeFileSync(path.join(tasksDir, TASK),
  `Status: Pending\nAgent: x\nTrigger: email\nTrigger Account: ${account}\n`
  + `Trigger Match: subject:(${stamp}) newer_than:1d\nTrigger Poll: 5m\n\n# Live store check\n`);

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${detail}`); };
const readState = () => JSON.parse(fs.readFileSync(path.join(root, 'MEMORY', 'triggers', `${TASK}.state.json`), 'utf8'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const timed = async (fn) => { const t = Date.now(); await fn(); return (Date.now() - t) / 1000; };
const gcli = (...args) => {
  const r = spawnSync('uv', ['--directory', SKILL, 'run', 'python', '-X', 'utf8', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${args.join(' ')} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
};

const fires = [];
const daemon = createTriggerDaemon(root, tasksDir, path.join(root, 'CONFIG'), {
  spawnSupervisor: (name) => { fires.push(name); return null; },
});
let messageId = null;
try {
  daemon.start();
  for (let i = 0; i < 600 && !fs.existsSync(path.join(root, 'MEMORY', 'triggers', `${TASK}.state.json`)); i++) await sleep(100);
  for (let i = 0; i < 600 && !readState().lastPoll; i++) await sleep(100);
  const armed = readState();
  check('armed: lastSeq primed from the store', Number.isInteger(armed.lastSeq) && armed.lastSeq > 0, `lastSeq=${armed.lastSeq}`);
  check('armed: nothing fired', fires.length === 0);

  const quiet = await timed(() => daemon.pollNow(TASK));
  check('quiet poll: no fire, no error', fires.length === 0 && !daemon.getStatus().triggers[0].error, `${quiet.toFixed(2)}s`);

  messageId = gcli('-c', [
    'import sys, base64; sys.path.insert(0, ".")',
    'from email.message import EmailMessage',
    'from lib.services import get_service',
    'm = EmailMessage(); m["To"] = m["From"] = sys.argv[1]; m["Subject"] = sys.argv[2]; m.set_content("ExSecAI trigger store live check")',
    'gm = get_service("gmail", "v1", sys.argv[1])',
    'r = gm.users().messages().insert(userId="me", body={"raw": base64.urlsafe_b64encode(m.as_bytes()).decode(), "labelIds": ["INBOX", "UNREAD"]}).execute()',
    'print(r["id"])',
  ].join('\n'), account, stamp).trim().split('\n').pop();
  console.log(`inserted ${messageId} subject=${stamp}; waiting ${STORE_MAX_AGE_S + 5}s for the store copy to age`);
  await sleep((STORE_MAX_AGE_S + 5) * 1000);

  const live = await timed(() => daemon.pollNow(TASK));
  const s1 = readState();
  check('one poll after arrival fires once', fires.length === 1, `${live.toFixed(2)}s, error=${daemon.getStatus().triggers[0].error || 'none'}`);
  check('the fired message is the inserted one', s1.seenIds.includes(messageId));
  check('lastSeq advanced, recheck owed', s1.lastSeq > armed.lastSeq && s1.recheck === true, `lastSeq=${s1.lastSeq}`);

  fs.writeFileSync(path.join(tasksDir, TASK), fs.readFileSync(path.join(tasksDir, TASK), 'utf8').replace(/^Status: .*$/m, 'Status: Pending'));
  await daemon.pollNow(TASK); // the recheck poll
  check('recheck poll does not fire again', fires.length === 1 && readState().recheck === false);
} finally {
  daemon.stop();
  if (messageId) {
    const t = JSON.parse(gcli('google_cli.py', 'gmail-trash', '--account', account, '--message-id', messageId).trim().split('\n').pop());
    console.log(`trashed ${messageId}: ${t.status}`);
  }
  spawnSync('cmd', ['/c', 'rmdir', junction]); // the junction only, never its target
  if (!fs.existsSync(path.join(SKILL, 'google_cli.py'))) throw new Error('junction target damaged');
  if (fs.existsSync(junction)) console.error(`junction still present, leaving ${root} in place`);
  else fs.rmSync(root, { recursive: true, force: true });
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
