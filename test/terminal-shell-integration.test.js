import { test } from 'node:test';
import assert from 'node:assert';
import {
  POWERSHELL_BOOTSTRAP,
  shellLaunch,
  createOsc133Parser,
  initialActivity,
  reduceTerminalActivity,
  computeTerminalActivity,
  claudeProjectSlug,
  claudeSessionCandidates,
  pickClaudeResume,
} from '../scripts/dashboard/server/lib/terminal-shell-integration.js';
import * as integration from '../scripts/dashboard/server/lib/terminal-shell-integration.js';

const { decodeOsc633Value, claudeCommand } = integration;
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Shell integration (spec docs/plans/2026-10-14-project-terminals-spec.md,
 * phase 2): OSC 133 prompt markers from a wrapped PowerShell prompt, parsed
 * from a STREAM (a marker can split across PTY chunks) and reduced to a
 * TerminalActivity. Pure; the real-PTY proof is
 * test/manual/terminal-shell-integration-smoke.mjs.
 */

const E = '\x1b';
const BEL = '\x07';
const osc = (body) => `${E}]133;${body}${BEL}`;

test('win32 launches powershell with the bootstrap as an -EncodedCommand (UTF-16LE base64)', () => {
  const l = shellLaunch('win32');
  assert.strictEqual(l.shell, 'powershell.exe');
  assert.deepStrictEqual(l.args.slice(0, 3), ['-NoLogo', '-NoExit', '-EncodedCommand']);
  assert.strictEqual(Buffer.from(l.args[3], 'base64').toString('utf16le'), POWERSHELL_BOOTSTRAP);
  assert.strictEqual(l.integrated, true);
  assert.match(POWERSHELL_BOOTSTRAP, /Import-Module PSReadLine/, 'without the explicit import C never arrives (measured)');
});

test('linux launches interactive bash with the integration script as --init-file', () => {
  const l = shellLaunch('linux');
  assert.strictEqual(l.shell, 'bash');
  assert.deepStrictEqual([l.args[0], l.args[2], l.args.length], ['--init-file', '-i', 3]);
  assert.match(l.args[1], /bash-integration\.sh$/);
  assert.strictEqual(l.integrated, true);
});

test('macOS (bash 3.2) launches bash with no integration', () => {
  assert.deepStrictEqual(shellLaunch('darwin'), { shell: 'bash', args: [], integrated: false });
});

test('parser finds markers in one chunk, in order, with the D exit code', () => {
  const p = createOsc133Parser();
  const got = p.feed(`${osc('A')}PS C:\\> ${osc('B')}x${osc('C')}out\r\n${osc('D;7')}`);
  assert.deepStrictEqual(got, [
    { kind: 'A', exitCode: null },
    { kind: 'B', exitCode: null },
    { kind: 'C', exitCode: null },
    { kind: 'D', exitCode: 7 },
  ]);
});

test('parser handles a marker split at EVERY byte boundary', () => {
  const stream = `noise${osc('C')}more${osc('D;0')}tail${osc('A')}`;
  for (let cut = 1; cut < stream.length; cut++) {
    const p = createOsc133Parser();
    const got = [...p.feed(stream.slice(0, cut)), ...p.feed(stream.slice(cut))];
    assert.deepStrictEqual(got.map((m) => m.kind + (m.exitCode ?? '')), ['C', 'D0', 'A'], `cut at ${cut}`);
  }
});

test('parser accepts the ST (ESC \\) terminator and ignores other OSC sequences', () => {
  const p = createOsc133Parser();
  const got = p.feed(`${E}]0;title${BEL}${E}]133;D;3${E}\\${E}]633;X${BEL}`);
  assert.deepStrictEqual(got, [{ kind: 'D', exitCode: 3 }]);
});

test('parser does not grow without bound on an unterminated marker', () => {
  const p = createOsc133Parser();
  p.feed(`${E}]133;A` + 'x'.repeat(10000));
  assert.deepStrictEqual(p.feed(osc('B')), [{ kind: 'B', exitCode: null }]);
});

// --- reducer ---

const mk = (kind, exitCode = null) => ({ type: 'marker', marker: { kind, exitCode } });

test('initial activity is unknown with nothing set', () => {
  assert.deepStrictEqual(initialActivity(), { status: 'unknown', exitCode: null, commandStartedAt: null, lastFinish: null });
});

test('unknown stays unknown when no marker ever arrives (output alone means nothing)', () => {
  const a = initialActivity();
  assert.strictEqual(reduceTerminalActivity(a, { type: 'output' }, 5), a);
});

test('A makes it idle; C running; D;0 idle with a lastFinish; D;7 failed', () => {
  let a = reduceTerminalActivity(initialActivity(), mk('A'), 1000);
  assert.strictEqual(a.status, 'idle');
  a = reduceTerminalActivity(a, mk('B'), 1001);
  a = reduceTerminalActivity(a, mk('C'), 2000);
  assert.deepStrictEqual(a, { status: 'running', exitCode: null, commandStartedAt: 2000, lastFinish: null });
  a = reduceTerminalActivity(a, mk('D', 0), 47000);
  assert.deepStrictEqual(a, { status: 'idle', exitCode: 0, commandStartedAt: null, lastFinish: { at: 47000, durationMs: 45000, exitCode: 0 } });
  a = reduceTerminalActivity(a, mk('A'), 47001);
  a = reduceTerminalActivity(a, mk('C'), 50000);
  a = reduceTerminalActivity(a, mk('D', 7), 51000);
  assert.deepStrictEqual(a, { status: 'failed', exitCode: 7, commandStartedAt: null, lastFinish: { at: 51000, durationMs: 1000, exitCode: 7 } });
});

test('a D with no C before it (Enter on an empty line) changes nothing', () => {
  let a = reduceTerminalActivity(initialActivity(), mk('A'), 1);
  a = reduceTerminalActivity(a, mk('C'), 2);
  a = reduceTerminalActivity(a, mk('D', 7), 3);
  const before = a;
  a = reduceTerminalActivity(a, mk('D', 0), 4);
  assert.strictEqual(a, before, 'same object: no transition');
});

test('PTY exit makes it stopped and keeps the last finish; a fresh spawn is unknown again', () => {
  let a = reduceTerminalActivity(initialActivity(), mk('A'), 1);
  a = reduceTerminalActivity(a, mk('C'), 2);
  a = reduceTerminalActivity(a, { type: 'exit' }, 3);
  assert.strictEqual(a.status, 'stopped');
  assert.strictEqual(a.commandStartedAt, null);
  assert.deepStrictEqual(reduceTerminalActivity(a, { type: 'spawn' }, 4), initialActivity());
});

test('computeTerminalActivity keys every terminal by id', () => {
  const idle = reduceTerminalActivity(initialActivity(), mk('A'), 1);
  assert.deepStrictEqual(
    computeTerminalActivity([{ id: 'a', activity: idle }, { id: 'b', activity: initialActivity() }]),
    { terminals: { a: idle, b: initialActivity() } },
  );
});

// ---------------------------------------------------------------------------
// The accepted command line and the shell's cwd come FROM THE SHELL (OSC 633)
// ---------------------------------------------------------------------------

const osc633 = (body) => `${E}]633;${body}${BEL}`;

test('the bootstrap emits the accepted line (633;E) before C, and the cwd (633;P;Cwd=) with every prompt', () => {
  assert.match(POWERSHELL_BOOTSTRAP, /\]633;E;/);
  assert.match(POWERSHELL_BOOTSTRAP, /\]633;P;Cwd=/);
  assert.ok(POWERSHELL_BOOTSTRAP.indexOf(']633;E;') < POWERSHELL_BOOTSTRAP.indexOf(']133;C'), 'E is written before C');
});

test('decodeOsc633Value undoes the escaping: \\\\ is a backslash, \\xHH any byte; nothing else is special', () => {
  assert.strictEqual(decodeOsc633Value('echo a\\x3bb'), 'echo a;b');
  assert.strictEqual(decodeOsc633Value('C:\\\\work\\\\x'), 'C:\\work\\x');
  assert.strictEqual(decodeOsc633Value('line1\\x0aline2\\x0d\\x07\\x1b'), 'line1\nline2\r\x07\x1b');
  assert.strictEqual(decodeOsc633Value('\\\\x3b'), '\\x3b', 'an escaped backslash before x3b stays literal');
  assert.strictEqual(decodeOsc633Value('plain'), 'plain');
});

test('parser yields E with the decoded command line and P with the decoded cwd, in stream order with the 133 markers', () => {
  const p = createOsc133Parser();
  const got = p.feed(`${osc633('P;Cwd=E:\\\\work\\x3bx')}${osc('A')}PS> ${osc('B')}${osc633('E;git commit -m \\x22a\\x3bb\\x22')}${osc('C')}`);
  assert.deepStrictEqual(got, [
    { kind: 'P', exitCode: null, cwd: 'E:\\work;x' },
    { kind: 'A', exitCode: null },
    { kind: 'B', exitCode: null },
    { kind: 'E', exitCode: null, commandLine: 'git commit -m "a;b"' },
    { kind: 'C', exitCode: null },
  ]);
});

test('parser handles an E marker split at EVERY byte boundary', () => {
  const stream = `x${osc633('E;npm run build\\x3b echo done')}y${osc('C')}`;
  for (let cut = 1; cut < stream.length; cut++) {
    const p = createOsc133Parser();
    const got = [...p.feed(stream.slice(0, cut)), ...p.feed(stream.slice(cut))];
    assert.deepStrictEqual(got.map((m) => m.kind + (m.commandLine ?? '')), ['Enpm run build; echo done', 'C'], `cut at ${cut}`);
  }
});

test('a long command line is carried whole; an unterminated 633 body is bounded and dropped', () => {
  const p = createOsc133Parser();
  const long = 'echo ' + 'y'.repeat(20000);
  assert.deepStrictEqual(p.feed(osc633(`E;${long}`)), [{ kind: 'E', exitCode: null, commandLine: long }]);
  const q = createOsc133Parser();
  q.feed(`${E}]633;E;` + 'z'.repeat(200000));
  assert.deepStrictEqual(q.feed(osc('C')), [{ kind: 'C', exitCode: null }], 'the runaway body was dropped, the next marker still parses');
});

test('the keystroke reconstruction is gone', () => {
  assert.strictEqual(Object.hasOwn(integration, 'createCommandLineTracker'), false);
});

// ---------------------------------------------------------------------------
// Claude resume (Phase B item 5)
// ---------------------------------------------------------------------------

test('claudeCommand recognises claude, claude.exe, a path to it, and npx @anthropic-ai/claude-code; nothing else', () => {
  const inv = (line) => claudeCommand(line)?.invocation ?? null;
  assert.strictEqual(inv('claude'), 'claude');
  assert.strictEqual(inv('claude --model opus -c'), 'claude');
  assert.strictEqual(inv('claude.exe'), 'claude.exe');
  assert.strictEqual(inv('& "C:\\Program Files\\Claude\\claude.exe" --verbose'), '& "C:\\Program Files\\Claude\\claude.exe"');
  assert.strictEqual(inv('npx -y @anthropic-ai/claude-code@latest --help'), 'npx -y @anthropic-ai/claude-code@latest');
  assert.strictEqual(inv('npx prettier .'), null);
  assert.strictEqual(inv('echo claude'), null);
  assert.strictEqual(inv('claudette'), null);
  assert.strictEqual(inv(''), null);
});

test('claudeCommand takes ONLY the segment that runs claude (split on ; | && ||, quotes respected)', () => {
  const inv = (line) => claudeCommand(line)?.invocation ?? null;
  assert.strictEqual(inv('npx prettier --write . ; npx @anthropic-ai/claude-code'), 'npx @anthropic-ai/claude-code');
  assert.strictEqual(inv('cd sub && claude --verbose'), 'claude');
  assert.strictEqual(inv('git pull || claude'), 'claude');
  assert.strictEqual(inv('Get-Content x | claude -p "sum"'), 'claude');
  assert.strictEqual(inv('echo "a;claude" ; ls'), null, 'a ; inside quotes is not a separator');
});

test('claudeCommand reads a session id the line itself resumes (--resume <uuid>, -r <uuid>, --resume=<uuid>)', () => {
  const id = '1b2c3d4e-0000-4000-8000-00000000abcd';
  assert.deepStrictEqual(claudeCommand(`claude --resume ${id}`), { invocation: 'claude', sessionId: id });
  assert.deepStrictEqual(claudeCommand(`claude -r ${id} --verbose`), { invocation: 'claude', sessionId: id });
  assert.deepStrictEqual(claudeCommand(`claude --resume=${id}`), { invocation: 'claude', sessionId: id });
  assert.deepStrictEqual(claudeCommand('claude --resume'), { invocation: 'claude', sessionId: null });
  assert.deepStrictEqual(claudeCommand('claude --resume not-a-uuid'), { invocation: 'claude', sessionId: null }, 'only a uuid, because it is TYPED into a shell');
});

test('claudeProjectSlug: every non-alphanumeric character becomes "-" (verified against ~/.claude/projects names)', () => {
  assert.strictEqual(claudeProjectSlug('E:\\PROJECTS\\exsecai'), 'E--PROJECTS-exsecai');
  assert.strictEqual(claudeProjectSlug('C:\\PROJECTS\\myproject_v6_rust'), 'C--PROJECTS-myproject-v6-rust');
  assert.strictEqual(claudeProjectSlug('C:\\PROJECTS\\AutoMaker\\v0.13.0'), 'C--PROJECTS-AutoMaker-v0-13-0');
});

const UUID = (n) => `0000000${n}-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`;

function projectsWith(cwd, files) {
  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-projects-'));
  const dir = path.join(projectsDir, claudeProjectSlug(cwd));
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, mtimeMs] of files) {
    const f = path.join(dir, name);
    fs.writeFileSync(f, '{}\n');
    fs.utimesSync(f, mtimeMs / 1000, mtimeMs / 1000);
  }
  return projectsDir;
}

test('claudeSessionCandidates: only <uuid>.jsonl CREATED since the start; a missing folder is no candidates', async () => {
  const cwd = 'E:\\work\\proj';
  const projectsDir = projectsWith(cwd, [
    [`${UUID(1)}.jsonl`, Date.now() - 120_000], // another process's session, created before this claude
  ]);
  try {
    await new Promise((r) => setTimeout(r, 50));
    const start = Date.now();
    await new Promise((r) => setTimeout(r, 50));
    const dir = path.join(projectsDir, claudeProjectSlug(cwd));
    fs.writeFileSync(path.join(dir, `${UUID(2)}.jsonl`), '{}\n');
    fs.writeFileSync(path.join(dir, 'not-a-uuid; rm -rf.jsonl'), '{}\n'); // would be TYPED into a shell: refused
    fs.writeFileSync(path.join(dir, `${UUID(3)}.txt`), '{}\n');
    // The other process keeps writing ITS transcript after our start.
    fs.utimesSync(path.join(dir, `${UUID(1)}.jsonl`), new Date(), new Date());
    const c = await claudeSessionCandidates({ projectsDir, cwd, since: start });
    assert.deepStrictEqual(c, [UUID(2)], 'a transcript merely TOUCHED after the start is not ours');
    assert.deepStrictEqual(await claudeSessionCandidates({ projectsDir, cwd: 'E:\\elsewhere', since: start }), []);
    const noBirth = async (p) => ({ ...(await fs.promises.stat(p)), birthtimeMs: 0 });
    assert.strictEqual(await claudeSessionCandidates({ projectsDir, cwd, since: start, stat: noBirth }), null, 'no creation time: unknown, so the picker');
  } finally {
    fs.rmSync(projectsDir, { recursive: true, force: true });
  }
});

test('pickClaudeResume with 0, 1 and 2 candidates, and a candidate another live terminal claims', () => {
  assert.deepStrictEqual(pickClaudeResume('claude', [], new Set()), { kind: 'claude', command: 'claude --resume', sessionId: null });
  assert.deepStrictEqual(pickClaudeResume('claude', [UUID(1)], new Set()), { kind: 'claude', command: `claude --resume ${UUID(1)}`, sessionId: UUID(1) });
  assert.deepStrictEqual(pickClaudeResume('claude', [UUID(1), UUID(2)], new Set()), { kind: 'claude', command: 'claude --resume', sessionId: null });
  assert.deepStrictEqual(
    pickClaudeResume('npx @anthropic-ai/claude-code', [UUID(1), UUID(2)], new Set([UUID(1)])),
    { kind: 'claude', command: `npx @anthropic-ai/claude-code --resume ${UUID(2)}`, sessionId: UUID(2) },
  );
  assert.deepStrictEqual(pickClaudeResume('claude', null, new Set()), { kind: 'claude', command: 'claude --resume', sessionId: null }, 'unknown candidates: the picker');
  assert.deepStrictEqual(pickClaudeResume('claude', [UUID(1), UUID(2)], new Set(), UUID(3)), { kind: 'claude', command: `claude --resume ${UUID(3)}`, sessionId: UUID(3) }, 'the id the line resumed wins');
  assert.ok(!JSON.stringify(pickClaudeResume('claude', [], new Set())).includes('--continue'), 'never --continue');
});
