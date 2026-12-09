import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { PtySessionTable } from '../scripts/dashboard/terminal-host/pty-sessions.js';
import { writeAgentSession } from '../scripts/dashboard/terminal-host/agent-session.js';
import { readCheckpoint } from '../scripts/dashboard/server/lib/terminal-checkpoint.js';
import { envRef, prependPath, writeFakeAgent } from './fixtures/shell-commands.js';

/**
 * Agent resume from the agents' own hooks (docs/plans/2026-11-13-terminal-auto-resume-plan.md,
 * Part C). REAL PTYs: each fake agent (`<name>.cmd`, or a `<name>` sh script off win32, on the PATH) runs the REAL
 * hook CLI with a payload, inside the shell, so the env the host injects is
 * what the hook sees. Run with --test-concurrency=1.
 */

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'dashboard', 'terminal-host', 'agent-session-hook.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RM = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 };
const temps = [];
function tmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `terminal-agent-resume-${prefix}-`));
  temps.push(d);
  return d;
}
after(async () => {
  for (const d of temps) await fs.promises.rm(d, RM);
});

async function waitFor(pred, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await pred();
    if (v) return v;
    await sleep(150);
  }
  return pred();
}

const UUID = (n) => `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444`;

/**
 * A bin dir with fake agents. Each named agent, when run, feeds its payload to
 * the real hook (claude/codex) or writes a record like its plugin would
 * (opencode/pi, through writeAgentSession in a node one-liner), then idles.
 * @param {Record<string, object>} payloads - agent -> payload/record
 */
function fakeAgents(payloads) {
  const bin = tmp('bin');
  const writer = path.join(bin, 'emit.mjs');
  const agentSessionUrl = new URL('../scripts/dashboard/terminal-host/agent-session.js', import.meta.url).href;
  fs.writeFileSync(writer, [
    "import { spawnSync } from 'node:child_process';",
    `import { writeAgentSession } from ${JSON.stringify(agentSessionUrl)};`,
    'const [agent, json] = [process.argv[2], Buffer.from(process.argv[3], "base64").toString()];',
    "if (agent === 'claude' || agent === 'codex') {",
    `  const r = spawnSync(process.execPath, [${JSON.stringify(HOOK)}, agent], { input: json, encoding: 'utf8' });`,
    "  if (r.stdout) console.log('HOOK-STDOUT:' + r.stdout);",
    "  if (r.status !== 0) console.log('HOOK-FAILED ' + r.status + ' ' + r.stderr);",
    '} else {',
    '  await writeAgentSession(process.env.EXSECAI_TERMINAL_DIR, { agent, ...JSON.parse(json) });',
    '}',
  ].join('\n'));
  for (const [agent, payload] of Object.entries(payloads)) {
    const b64 = Buffer.from(JSON.stringify(payload)).toString('base64');
    writeFakeAgent(bin, agent, { run: `node "${writer}" ${agent} ${b64}`, seconds: 30 });
  }
  return bin;
}

function tableWith(root, bin) {
  const oldPath = process.env.PATH;
  process.env.PATH = prependPath(bin, oldPath);
  const table = new PtySessionTable({ terminalsDir: root, claudeProjectsDir: tmp('claude'), onEvent: () => {} });
  return { table, restorePath: () => { process.env.PATH = oldPath; } };
}

const tStatus = (table, id) => table.sessions.get(id)?.activity.status;
const tLines = async (table, id) => (await table.lines({ id })).lines.join('\n');

/** Start `line` in terminal `id` and wait until the fake agent ran its hook. */
async function runAgent(table, id, line, agent) {
  assert.ok(await waitFor(() => tStatus(table, id) === 'idle'), 'prompt');
  table.write({ id, data: `${line}\r` });
  assert.ok(await waitFor(async () => (await tLines(table, id)).includes(`fake-${agent}-running`)), `fake ${agent} runs`);
  const screen = await tLines(table, id);
  assert.ok(!screen.includes('HOOK-FAILED'), screen);
  assert.ok(!screen.includes('HOOK-STDOUT'), 'the hook printed nothing');
}

async function resumeOf(table, root, id) {
  await table.checkpoint(true);
  return readCheckpoint(root, id).resume;
}

test('every shell gets EXSECAI_TERMINAL_ID and EXSECAI_TERMINAL_DIR, and the folder exists', async () => {
  const root = tmp('env');
  const { table, restorePath } = tableWith(root, tmp('nobin'));
  try {
    table.spawn({ id: 'e1', cwd: root, cols: 120, rows: 30 });
    assert.ok(await waitFor(() => tStatus(table, 'e1') === 'idle'));
    table.write({ id: 'e1', data: `echo "ID=${envRef('EXSECAI_TERMINAL_ID')} DIR=${envRef('EXSECAI_TERMINAL_DIR')}"\r` });
    const want = `ID=e1 DIR=${path.join(root, 'e1')}`;
    assert.ok(await waitFor(async () => (await tLines(table, 'e1')).includes(want)), await tLines(table, 'e1'));
    assert.ok(fs.statSync(path.join(root, 'e1')).isDirectory());
  } finally {
    restorePath();
    await table.shutdown();
  }
});

test('Claude: the hook record names the session exactly, with the folder Claude reported', async () => {
  const root = tmp('claude');
  const ran = path.join(root, 'where claude ran');
  fs.mkdirSync(ran);
  const bin = fakeAgents({ claude: { session_id: UUID(1), transcript_path: 'x', cwd: ran, hook_event_name: 'SessionStart', source: 'startup' } });
  const { table, restorePath } = tableWith(root, bin);
  try {
    table.spawn({ id: 'c1', cwd: root, cols: 120, rows: 30 });
    await runAgent(table, 'c1', 'claude', 'claude');
    assert.deepStrictEqual(await resumeOf(table, root, 'c1'), { kind: 'claude', command: `claude --resume ${UUID(1)}`, cwd: ran });
  } finally {
    restorePath();
    await table.shutdown();
  }
});

test('two Claude terminals in ONE folder each resume their own session', async () => {
  const root = tmp('two');
  const binA = fakeAgents({ claude: { session_id: UUID(2), cwd: root, source: 'startup' } });
  const binB = fakeAgents({ claude: { session_id: UUID(3), cwd: root, source: 'startup' } });
  const a = tableWith(root, binA);
  // Both shells in one table; the second shell gets its own PATH at spawn.
  try {
    a.table.spawn({ id: 'ca', cwd: root, cols: 120, rows: 30 });
    a.restorePath();
    const oldPath = process.env.PATH;
    process.env.PATH = prependPath(binB, oldPath);
    a.table.spawn({ id: 'cb', cwd: root, cols: 120, rows: 30 });
    process.env.PATH = oldPath;
    await runAgent(a.table, 'ca', 'claude', 'claude');
    await runAgent(a.table, 'cb', 'claude', 'claude');
    assert.strictEqual((await resumeOf(a.table, root, 'ca')).command, `claude --resume ${UUID(2)}`);
    assert.strictEqual((await resumeOf(a.table, root, 'cb')).command, `claude --resume ${UUID(3)}`);
  } finally {
    await a.table.shutdown();
  }
});

test('inside one invocation the first record sticks; a nested startup cannot take it, a /clear can', async () => {
  const root = tmp('nested');
  const bin = fakeAgents({ claude: { session_id: UUID(4), cwd: root, source: 'startup' } });
  const { table, restorePath } = tableWith(root, bin);
  try {
    table.spawn({ id: 'n1', cwd: root, cols: 120, rows: 30 });
    await runAgent(table, 'n1', 'claude', 'claude');
    assert.strictEqual((await resumeOf(table, root, 'n1')).command, `claude --resume ${UUID(4)}`);
    const dir = path.join(root, 'n1');
    // `claude -p` run by Claude's own Bash tool: same env, a NEW startup record.
    await writeAgentSession(dir, { agent: 'claude', sessionId: UUID(5), cwd: root, source: 'startup' });
    assert.strictEqual((await resumeOf(table, root, 'n1')).command, `claude --resume ${UUID(4)}`, 'nested startup ignored');
    // A different agent's record (a `pi -p` started inside Claude) is ignored too.
    await writeAgentSession(dir, { agent: 'pi', sessionId: UUID(6), cwd: root, source: 'startup' });
    assert.strictEqual((await resumeOf(table, root, 'n1')).command, `claude --resume ${UUID(4)}`, 'other agent ignored');
    // /clear in the terminal's own Claude starts a new conversation: it wins.
    await writeAgentSession(dir, { agent: 'claude', sessionId: UUID(7), cwd: root, source: 'clear' });
    assert.strictEqual((await resumeOf(table, root, 'n1')).command, `claude --resume ${UUID(7)}`, 'clear replaces');
  } finally {
    restorePath();
    await table.shutdown();
  }
});

test('a record written BEFORE this invocation started is not this session', async () => {
  const root = tmp('old');
  const bin = fakeAgents({ codex: { session_id: UUID(8), cwd: root, source: 'startup' } });
  const { table, restorePath } = tableWith(root, bin);
  try {
    table.spawn({ id: 'o1', cwd: root, cols: 120, rows: 30 });
    assert.ok(await waitFor(() => fs.existsSync(path.join(root, 'o1'))));
    await writeAgentSession(path.join(root, 'o1'), { agent: 'claude', sessionId: UUID(9), cwd: root, source: 'startup' });
    await sleep(1500); // past the start slack
    // A fake claude that writes NO record: only the stale one is on disk.
    writeFakeAgent(bin, 'claude', { seconds: 30 });
    await runAgent(table, 'o1', 'claude', 'claude');
    assert.strictEqual((await resumeOf(table, root, 'o1')).command, 'claude --resume', 'falls to the picker, not the stale id');
  } finally {
    restorePath();
    await table.shutdown();
  }
});

test('Codex, OpenCode and Pi resume with their own commands; no record means no resume', async () => {
  const root = tmp('others');
  const piFile = path.join(root, 'pi sessions', '2026_x.jsonl');
  const bin = fakeAgents({
    codex: { session_id: UUID(10), cwd: root, source: 'startup' },
    opencode: { sessionId: 'ses_abc123XYZ', cwd: root, source: 'created' },
    pi: { sessionId: UUID(11), sessionFile: piFile, cwd: root, source: 'startup' },
  });
  // OpenCode without a record: a plain start later, never a guess.
  writeFakeAgent(bin, 'opencodeplain', { seconds: 30 });
  const { table, restorePath } = tableWith(root, bin);
  try {
    table.spawn({ id: 'x1', cwd: root, cols: 160, rows: 30 });
    table.spawn({ id: 'x2', cwd: root, cols: 160, rows: 30 });
    table.spawn({ id: 'x3', cwd: root, cols: 160, rows: 30 });
    await runAgent(table, 'x1', 'codex', 'codex');
    await runAgent(table, 'x2', 'opencode', 'opencode');
    await runAgent(table, 'x3', 'pi', 'pi');
    assert.strictEqual((await resumeOf(table, root, 'x1')).command, `codex resume ${UUID(10)}`);
    assert.strictEqual((await resumeOf(table, root, 'x2')).command, 'opencode --session ses_abc123XYZ');
    const pi = await resumeOf(table, root, 'x3');
    assert.deepStrictEqual(pi, { kind: 'pi', command: `pi --session "${piFile}"`, cwd: root });
  } finally {
    restorePath();
    await table.shutdown();
  }
});

test('an OpenCode run with no hook record leaves no resume record', async () => {
  const root = tmp('norecord');
  const bin = tmp('bin2');
  writeFakeAgent(bin, 'opencode', { seconds: 30 });
  const { table, restorePath } = tableWith(root, bin);
  try {
    table.spawn({ id: 'r1', cwd: root, cols: 120, rows: 30 });
    await runAgent(table, 'r1', 'opencode', 'opencode');
    assert.strictEqual(await resumeOf(table, root, 'r1'), null);
  } finally {
    restorePath();
    await table.shutdown();
  }
});
