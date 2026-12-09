/**
 * agent-session-hook.js: the hook writer, install/uninstall, and the generated OpenCode
 * plugin and Pi extension. Everything runs against a temp home and a temp terminal dir.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeAgentSession, readAgentSession, AGENT_SESSION_FILE } from '../scripts/dashboard/terminal-host/agent-session.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(repoRoot, 'scripts/dashboard/terminal-host/agent-session-hook.js');
const PI_TEMPLATE = path.join(repoRoot, 'scripts/dashboard/terminal-host/agent-hooks/pi-extension.ts.tmpl');
const WRITER_URL = pathToFileURL(path.join(repoRoot, 'scripts/dashboard/terminal-host/agent-session.js')).href;

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'exsecai-agent-hook-'));
const exists = (p) => fs.access(p).then(() => true, () => false);

function run(args, { stdin = '', env = {} } = {}) {
  return new Promise((resolve) => {
    const base = { ...process.env };
    delete base.EXSECAI_TERMINAL_DIR;
    delete base.EXSECAI_TERMINAL_ID;
    const child = spawn(process.execPath, [HOOK, ...args], { env: { ...base, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

const payload = (extra = {}) => JSON.stringify({
  session_id: 'sess-1', transcript_path: '/t', cwd: '/work', hook_event_name: 'SessionStart', source: 'startup', ...extra,
});

test('writer: exact record shape, atomic, read back; absent file is null; bad input throws', async () => {
  const dir = await tmp();
  assert.equal(await readAgentSession(dir), null);
  const before = Date.now();
  await writeAgentSession(dir, { agent: 'pi', sessionId: 's', sessionFile: '/f', cwd: '/c', source: 'new' });
  const rec = await readAgentSession(dir);
  assert.deepEqual(Object.keys(rec), ['agent', 'sessionId', 'sessionFile', 'cwd', 'source', 'at']);
  assert.ok(rec.at >= before);
  assert.deepEqual((await fs.readdir(dir)), [AGENT_SESSION_FILE]);
  await writeAgentSession(dir, { agent: 'claude', sessionId: 's2', cwd: '/c', source: 'resume' });
  assert.ok(!('sessionFile' in await readAgentSession(dir)));
  await assert.rejects(writeAgentSession(dir, { agent: 'vim', sessionId: 's', cwd: '/c', source: 'x' }), /agent must be/);
  await assert.rejects(writeAgentSession(dir, { agent: 'pi', sessionId: '', cwd: '/c', source: 'x' }), /sessionId/);
  await assert.rejects(writeAgentSession(dir, { agent: 'pi', sessionId: 's', cwd: '/c', source: 'x', at: 1 }), /unknown field/);
  await assert.rejects(writeAgentSession(path.join(dir, 'missing'), { agent: 'pi', sessionId: 's', cwd: '/c', source: 'x' }), /ENOENT/);
});

test('hook: no EXSECAI_TERMINAL_DIR -> exit 0, nothing written, empty stdout and stderr', async () => {
  const dir = await tmp();
  const r = await run(['claude'], { stdin: payload() });
  assert.deepEqual(r, { code: 0, stdout: '', stderr: '' });
  assert.deepEqual(await fs.readdir(dir), []);
});

test('hook: env set -> record written, stdout empty (claude and codex)', async () => {
  for (const agent of ['claude', 'codex']) {
    const dir = await tmp();
    const r = await run([agent], { stdin: payload({ session_id: `id-${agent}`, source: 'resume' }), env: { EXSECAI_TERMINAL_DIR: dir } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '');
    const rec = await readAgentSession(dir);
    assert.equal(rec.agent, agent);
    assert.equal(rec.sessionId, `id-${agent}`);
    assert.equal(rec.cwd, '/work');
    assert.equal(rec.source, 'resume');
  }
});

test('hook: bad JSON, missing fields, missing dir -> exit 1 with stderr and empty stdout', async () => {
  const dir = await tmp();
  const env = { EXSECAI_TERMINAL_DIR: dir };
  for (const stdin of ['not json', '', JSON.stringify({ cwd: '/w', source: 'startup' }), 'null']) {
    const r = await run(['claude'], { stdin, env });
    assert.equal(r.code, 1, `stdin ${JSON.stringify(stdin)}`);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /agent-session-hook:/);
  }
  assert.deepEqual(await fs.readdir(dir), []);
  const gone = await run(['claude'], { stdin: payload(), env: { EXSECAI_TERMINAL_DIR: path.join(dir, 'nope') } });
  assert.equal(gone.code, 1);
  assert.match(gone.stderr, /does not exist/);
});

test('cli: --help on stdout exit 0 and touches nothing; usage errors exit 2 on stderr', async () => {
  const home = await tmp();
  const help = await run(['--help', '--install', '--home', home]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^usage:/i);
  assert.deepEqual(await fs.readdir(home), []);
  for (const args of [[], ['vim'], ['--bogus'], ['--install', '--uninstall'], ['claude', '--install'], ['--install', '--home'], ['--uninstall', '--dry-run']]) {
    const r = await run(args);
    assert.equal(r.code, 2, JSON.stringify(args));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /usage:/i);
  }
});

const ORCA_CLAUDE = {
  model: 'opus',
  hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: 'orca-hook claude', timeout: 5 }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'orca-stop' }] }],
  },
};
const ORCA_CODEX = { hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'orca-hook codex' }] }] } };

async function seedHome() {
  const home = await tmp();
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
  await fs.mkdir(path.join(home, '.codex'), { recursive: true });
  await fs.writeFile(path.join(home, '.claude', 'settings.json'), `${JSON.stringify(ORCA_CLAUDE, null, 2)}\n`);
  await fs.writeFile(path.join(home, '.codex', 'hooks.json'), `${JSON.stringify(ORCA_CODEX, null, 2)}\n`);
  return home;
}

const readJson = async (p) => JSON.parse(await fs.readFile(p, 'utf8'));
const claudeFile = (home) => path.join(home, '.claude', 'settings.json');
const codexFile = (home) => path.join(home, '.codex', 'hooks.json');
const pluginFile = (home) => path.join(home, '.config', 'opencode', 'plugins', 'exsecai-agent-session.js');
const piFile = (home) => path.join(home, '.pi', 'agent', 'extensions', 'exsecai-agent-session.ts');
const ours = (agent) => `node "${HOOK.replaceAll('\\', '/')}" ${agent}`;

test('install: ours added beside Orca, theirs intact; twice -> one entry; uninstall removes only ours', async () => {
  const home = await seedHome();
  const first = await run(['--install', '--home', home]);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /trust/i);

  const claude = await readJson(claudeFile(home));
  assert.equal(claude.model, 'opus');
  assert.deepEqual(claude.hooks.Stop, ORCA_CLAUDE.hooks.Stop);
  assert.deepEqual(claude.hooks.SessionStart[0], ORCA_CLAUDE.hooks.SessionStart[0]);
  assert.deepEqual(claude.hooks.SessionStart[1], { hooks: [{ type: 'command', command: ours('claude'), timeout: 10 }] });
  assert.equal(claude.hooks.SessionStart.length, 2);
  const codex = await readJson(codexFile(home));
  assert.deepEqual(codex.hooks.SessionStart[0], ORCA_CODEX.hooks.SessionStart[0]);
  assert.deepEqual(codex.hooks.SessionStart[1], { hooks: [{ type: 'command', command: ours('codex'), timeout: 10 }] });
  assert.match(await fs.readFile(claudeFile(home), 'utf8'), /^\{\n {2}"model"/);
  assert.ok(await exists(pluginFile(home)));
  assert.ok(await exists(piFile(home)));
  assert.ok((await fs.readFile(pluginFile(home), 'utf8')).includes(JSON.stringify(WRITER_URL)));

  const snapshot = await fs.readFile(claudeFile(home), 'utf8');
  const second = await run(['--install', '--home', home]);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(await fs.readFile(claudeFile(home), 'utf8'), snapshot);
  assert.equal((await readJson(codexFile(home))).hooks.SessionStart.length, 2);

  const un = await run(['--uninstall', '--home', home]);
  assert.equal(un.code, 0, un.stderr);
  assert.deepEqual(await readJson(claudeFile(home)), ORCA_CLAUDE);
  assert.deepEqual(await readJson(codexFile(home)), ORCA_CODEX);
  assert.ok(!await exists(pluginFile(home)));
  assert.ok(!await exists(piFile(home)));
});

test('install into an empty home creates the files; uninstall of nothing is a quiet no-op', async () => {
  const home = await tmp();
  const un = await run(['--uninstall', '--home', home]);
  assert.equal(un.code, 0, un.stderr);
  assert.deepEqual(await fs.readdir(home), []);
  assert.equal((await run(['--install', '--home', home])).code, 0);
  assert.equal((await readJson(claudeFile(home))).hooks.SessionStart.length, 1);
  assert.equal((await run(['--uninstall', '--home', home])).code, 0);
  assert.deepEqual(await readJson(claudeFile(home)), {});
});

test('install --dry-run touches nothing but prints the changes', async () => {
  const home = await seedHome();
  const before = await fs.readFile(claudeFile(home), 'utf8');
  const r = await run(['--install', '--dry-run', '--home', home]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /dry run/);
  assert.equal(await fs.readFile(claudeFile(home), 'utf8'), before);
  assert.ok(!await exists(path.join(home, '.config')));
  assert.ok(!await exists(path.join(home, '.pi')));
});

test('install refuses a malformed settings file instead of overwriting it', async () => {
  const home = await tmp();
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
  await fs.writeFile(claudeFile(home), '{ not json');
  const r = await run(['--install', '--home', home]);
  assert.equal(r.code, 1);
  assert.equal(await fs.readFile(claudeFile(home), 'utf8'), '{ not json');
});

async function installedPlugin() {
  const home = await tmp();
  assert.equal((await run(['--install', '--home', home])).code, 0);
  // OpenCode (Bun) loads the plugin as ESM. Under `node --import tsx/esm` (npm test) a .js file whose
  // package has no "type" loads as CommonJS without its named exports, so import the installed bytes as .mjs.
  const esm = path.join(home, 'exsecai-agent-session.mjs');
  await fs.copyFile(pluginFile(home), esm);
  const mod = await import(`${pathToFileURL(esm).href}?t=${Date.now()}${Math.random()}`);
  const { event } = await mod.ExsecaiAgentSession();
  return event;
}

const created = (id, extra = {}) => ({ event: { type: 'session.created', properties: { info: { id, directory: '/proj', ...extra } } } });

test('opencode plugin: root sessions recorded, subagents ignored, same id not rewritten, user message on a known root', async () => {
  const handler = await installedPlugin();
  const dir = await tmp();
  process.env.EXSECAI_TERMINAL_DIR = dir;
  try {
    await handler({ event: { type: 'server.connected', properties: {} } });
    assert.equal(await readAgentSession(dir), null);

    await handler(created('ses_root'));
    let rec = await readAgentSession(dir);
    assert.deepEqual([rec.agent, rec.sessionId, rec.cwd, rec.source], ['opencode', 'ses_root', '/proj', 'created']);

    await handler(created('ses_sub', { parentID: 'ses_root' }));
    assert.equal((await readAgentSession(dir)).sessionId, 'ses_root');

    // same id again: file is not rewritten
    const at = rec.at;
    await new Promise((r) => setTimeout(r, 15));
    await handler({ event: { type: 'session.updated', properties: { info: { id: 'ses_root', directory: '/proj' } } } });
    assert.equal((await readAgentSession(dir)).at, at);

    // a user message on an unknown session is ignored
    await handler({ event: { type: 'message.updated', properties: { info: { sessionID: 'ses_unknown', role: 'user' } } } });
    assert.equal((await readAgentSession(dir)).sessionId, 'ses_root');

    // a second root, then a user message back on the first root switches to it
    await handler({ event: { type: 'session.updated', properties: { info: { id: 'ses_two', directory: '/other' } } } });
    rec = await readAgentSession(dir);
    assert.deepEqual([rec.sessionId, rec.source, rec.cwd], ['ses_two', 'switch', '/other']);
    await handler({ event: { type: 'message.updated', properties: { info: { sessionID: 'ses_root', role: 'assistant' } } } });
    assert.equal((await readAgentSession(dir)).sessionId, 'ses_two');
    await handler({ event: { type: 'message.updated', properties: { info: { sessionID: 'ses_root', role: 'user' } } } });
    rec = await readAgentSession(dir);
    assert.deepEqual([rec.sessionId, rec.source, rec.cwd], ['ses_root', 'switch', '/proj']);
  } finally {
    delete process.env.EXSECAI_TERMINAL_DIR;
  }
});

test('opencode plugin: no env does nothing; a write error goes to stderr, never thrown', async () => {
  const handler = await installedPlugin();
  const dir = await tmp();
  await handler(created('ses_a'));
  assert.deepEqual(await fs.readdir(dir), []);

  process.env.EXSECAI_TERMINAL_DIR = path.join(dir, 'missing');
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a);
  try {
    await handler(created('ses_b'));
  } finally {
    console.error = orig;
    delete process.env.EXSECAI_TERMINAL_DIR;
  }
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][1]), /ENOENT/);
});

test('pi extension: session_start and session_switch write the record; no env does nothing; errors go to stderr', async () => {
  const home = await tmp();
  const tmpl = await fs.readFile(PI_TEMPLATE, 'utf8');
  const file = path.join(home, 'pi-ext.mjs');
  await fs.writeFile(file, tmpl.replace('__AGENT_SESSION_URL__', JSON.stringify(WRITER_URL)));
  const mod = await import(pathToFileURL(file).href);
  const handlers = {};
  mod.default({ on: (name, fn) => { handlers[name] = fn; } });
  assert.deepEqual(Object.keys(handlers).sort(), ['session_start', 'session_switch']);
  const ctx = (sessionFile) => ({ sessionManager: { getSessionId: () => 'pi-uuid', getSessionFile: () => sessionFile } });

  const dir = await tmp();
  await handlers.session_start({ reason: 'startup' }, ctx('/s/pi.jsonl'));
  assert.deepEqual(await fs.readdir(dir), []);

  process.env.EXSECAI_TERMINAL_DIR = dir;
  try {
    await handlers.session_start({ reason: 'fork' }, ctx('/s/pi.jsonl'));
    let rec = await readAgentSession(dir);
    assert.deepEqual(rec, { agent: 'pi', sessionId: 'pi-uuid', sessionFile: '/s/pi.jsonl', cwd: process.cwd(), source: 'fork', at: rec.at });
    await handlers.session_switch({}, ctx(undefined));
    rec = await readAgentSession(dir);
    assert.equal(rec.source, 'resume');
    assert.ok(!('sessionFile' in rec));

    process.env.EXSECAI_TERMINAL_DIR = path.join(dir, 'missing');
    const errors = [];
    const orig = console.error;
    console.error = (...a) => errors.push(a);
    try {
      await handlers.session_start({ reason: 'new' }, ctx('/f'));
    } finally {
      console.error = orig;
    }
    assert.equal(errors.length, 1);
  } finally {
    delete process.env.EXSECAI_TERMINAL_DIR;
  }
});
