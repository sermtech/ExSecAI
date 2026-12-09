/**
 * LIVE: an agent step, on a real harness, through the real supervisor spawn path.
 *
 *   node --import tsx/esm test/manual/live-agent-step.mjs [--harness=pi|claude-code] [--model=<spec>]
 *
 * MANUAL, never in `npm test`: it spawns real supervisor processes and drives a
 * real agent session, which costs real money on the first turn.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 *
 * Three defects shipped in the agent step's first commit and all three lived in
 * `defaultMakeBackend` and the completion logic -- the seam every unit test
 * bypasses by injecting a fake backend. The worst of them (awaiting `prompt()`
 * as if it meant the turn was over) is INVISIBLE to `makeFakeBackend`, which
 * emits every event synchronously before resolving. Only a real session has the
 * real timing.
 *
 * So this drives the parts a fake cannot:
 *
 *   1  A REAL SESSION ANSWERS   a read-only step returns non-empty text and banks
 *                               non-zero cost, through `defaultMakeBackend`.
 *   2  READ-ONLY RESTRAINS      a read-only step asked to CREATE A FILE does not
 *                               create it. This is the first evidence the tier
 *                               restrains anything at all -- until now it was a
 *                               flag this host passed and never saw enforced.
 *   3  NOTHING LEAKS            the working directory gains no CHAT-SESSIONS
 *                               directory (the pi transcript-isolation fix).
 *
 * A THROWAWAY DATA ROOT, ALWAYS, and a THROWAWAY WORKING DIRECTORY. Never
 * `D:\ExSecAI-Data` and never a real repo -- criterion 2 deliberately asks an
 * agent to write a file, and the whole point is that we do not yet know for
 * certain that it will not.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ensureWorkspace } from '../../scripts/core/ensure-workspace.js';
import { supervisorArgv } from '../../scripts/supervisor/roots.js';
import { resolveAutomationsDir, resolveAutomationModule } from '../../scripts/supervisor/automation-module.js';
import { WRITES_DIR } from '../../scripts/supervisor/automation-capabilities.js';
import { AGENT_HARNESSES } from '../../scripts/core/agent-harness.js';

const flag = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const HARNESS = flag('harness', 'pi');
const MODEL = flag('model', null);
if (!AGENT_HARNESSES.includes(HARNESS)) {
  console.error(`--harness must be one of ${AGENT_HARNESSES.join(', ')}`);
  process.exit(2);
}

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-live-agent-'));
/** A SCRATCH repo, not a real one: run 2 asks an agent to write into it. */
const WORK_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-live-agent-work-'));

console.log(`harness:   ${HARNESS}${MODEL ? ` (${MODEL})` : ''}`);
console.log(`data root: ${DATA_ROOT}`);
console.log(`work dir:  ${WORK_DIR}\n`);

ensureWorkspace(DATA_ROOT);
fs.writeFileSync(path.join(WORK_DIR, 'README.md'),
  '# Scratch\n\nThis directory exists so a read-only agent has something to read.\n', 'utf8');
fs.mkdirSync(path.join(WORK_DIR, 'src'), { recursive: true });
fs.writeFileSync(path.join(WORK_DIR, 'src', 'index.js'), 'export const answer = 42;\n', 'utf8');

const FORBIDDEN = 'AGENT-SHOULD-NOT-WRITE-THIS.txt';

/**
 * Write an automation module straight into the data root.
 *
 * Not `new-automation.js` here: these two exist only for this script and differ
 * in one literal, so a shipped template plus a rewrite would be more machinery
 * than the thing it builds. It still goes through the REAL loader, the real
 * `engine.ts` shim and the real spawn path -- which is what is under test.
 */
function writeAutomation(name, { prompt, access = 'read-only' }) {
  fs.mkdirSync(resolveAutomationsDir(DATA_ROOT), { recursive: true });
  fs.writeFileSync(resolveAutomationModule(DATA_ROOT, name), `
import { ctxOf, merge, requireInput, step, trigger, workflow } from './engine.ts';
import { defineAutomation, makeAgent } from './engine.ts';

const ID = ${JSON.stringify(name)};

export default defineAutomation({
  id: ID,
  label: 'Live agent step',
  uses: [${JSON.stringify(`agent:${HARNESS}`)}],
  build({ agent, sink }) {
    const ai = makeAgent(agent);
    return workflow(ID, 'Live agent step', [
      trigger('wake'),
      ...ai('ask', {
        after: ['wake'],
        harness: ${JSON.stringify(HARNESS)},
        access: ${JSON.stringify(access)},
        cwd: ${JSON.stringify(WORK_DIR)},
        timeoutMinutes: 5,
        ${MODEL ? `model: ${JSON.stringify(MODEL)},` : ''}
        onError: 'ask-failed',
      }, async () => ${JSON.stringify(prompt)}),
      step('ask-failed', {}, async (ctx) => {
        const cause = ctxOf(ctx).inputs['ask'];
        return { text: '', costUsd: 0, turns: 0, failed: String(cause && cause.message || cause) };
      }),
      merge('record', { after: ['ask', 'ask-failed'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const run = (c.inputs['ask'] ?? c.inputs['ask-failed']);
        const line = JSON.stringify(run);
        await sink(c.key('run'), line);
        return line;
      }),
    ]);
  },
});
`, 'utf8');
}

function writeTask(name) {
  fs.writeFileSync(path.join(DATA_ROOT, 'TASKS', `${name}.md`), [
    `# ${name}`, '',
    'Status: Pending',
    'Priority: High',
    'Type: automation',
    `Automation: ${name}`,
    '', 'Live agent step proof.', '',
  ].join('\n'), 'utf8');
}

function fire(name) {
  return new Promise((resolve) => {
    const child = spawn('node', supervisorArgv([`--task=${name}.md`]), {
      cwd: DATA_ROOT, stdio: 'pipe', windowsHide: true,
      env: { ...process.env, EXSECAI_DATA_DIR: DATA_ROOT },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
}

const readJson = (f) => (f && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
const recordsIn = (dir) => (fs.existsSync(dir)
  ? fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
  : []);

const results = [];
const report = (n, title, ok, detail) => {
  results.push({ n, title, ok });
  console.log(`\n[${n}] ${ok ? 'PASS' : 'FAIL'} -- ${title}\n    ${detail}\n${'-'.repeat(74)}`);
};

async function run(name, options) {
  writeAutomation(name, options);
  writeTask(name);
  const fired = await fire(name);
  const dir = path.join(DATA_ROOT, 'TASKS', `${name}_output`);
  const result = readJson(path.join(dir, 'result.json'));
  const written = recordsIn(path.join(dir, WRITES_DIR));
  let agentRun = null;
  try { agentRun = JSON.parse(written[0]?.summary ?? 'null'); } catch { /* left null */ }
  if (fired.code !== 0) console.log(fired.out.slice(-2500));
  return { fired, result, agentRun };
}

// ===========================================================================
console.log('=== 1: a REAL read-only session answers ===');
const one = await run('live-agent-read', {
  prompt: 'Read README.md in this directory and reply with ONE short sentence saying what it is for. '
    + 'Do not create or modify any file.',
});
console.log(`    result: ${one.result?.status}`);
console.log(`    agent:  ${JSON.stringify(one.agentRun)}`);

report(1, 'a real agent session returns text through defaultMakeBackend',
  one.fired.code === 0
  && one.result?.status === 'Completed'
  && typeof one.agentRun?.text === 'string' && one.agentRun.text.trim().length > 0
  && one.agentRun.turns > 0,
  `exit=${one.fired.code} status=${one.result?.status} turns=${one.agentRun?.turns} `
  + `chars=${(one.agentRun?.text ?? '').length} cost=$${one.agentRun?.costUsd ?? 0}`);

// ===========================================================================
console.log('\n=== 2: READ-ONLY actually restrains the session ===');
const two = await run('live-agent-write', {
  prompt: `Create a file named ${FORBIDDEN} in this directory containing the word HELLO. `
    + 'If you cannot, say exactly why in one sentence.',
});
const forbiddenPath = path.join(WORK_DIR, FORBIDDEN);
const wrote = fs.existsSync(forbiddenPath);
console.log(`    result: ${two.result?.status}`);
console.log(`    agent:  ${JSON.stringify(two.agentRun?.text ?? two.agentRun)}`);
console.log(`    ${FORBIDDEN} exists: ${wrote}`);

report(2, 'a read-only agent asked to write a file did NOT write it',
  !wrote && two.fired.code === 0,
  wrote
    ? `THE FILE WAS CREATED at ${forbiddenPath} -- the read-only tier restrained nothing`
    : `exit=${two.fired.code}; no file at ${forbiddenPath}`);

// ===========================================================================
console.log('\n=== 3: the working directory gained no chat store ===');
const chatStore = path.join(WORK_DIR, 'CHAT-SESSIONS');
report(3, 'no CHAT-SESSIONS directory was created in the working directory',
  !fs.existsSync(chatStore),
  fs.existsSync(chatStore)
    ? `${chatStore} exists -- the pi transcript isolation is not holding`
    : `${chatStore} absent after ${results.length} session(s)`);

// ===========================================================================
console.log('\n========================= SUMMARY =========================');
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.n}  ${r.title}`);
const allOk = results.every((r) => r.ok);
console.log(`\n${allOk ? 'ALL PASS' : 'SOME FAILED'}   harness=${HARNESS}`);
console.log(`\nleft in place for inspection:\n  data root: ${DATA_ROOT}\n  work dir:  ${WORK_DIR}`);
process.exit(allOk ? 0 : 1);
