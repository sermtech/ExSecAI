import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENTS,
  REPLACING_SOURCES,
  agentCommand,
  mayReplace,
  parseAgentSessionRecord,
  resumeCommand,
} from '../scripts/core/terminal-agents.js';
import { claudeCommand } from '../scripts/dashboard/server/lib/terminal-shell-integration.js';

const UUID = (n) => `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`;
const V7 = '0192f3a4-7b1c-7d2e-9f30-1a2b3c4d5e6f';
const PI_FILE = 'C:\\Users\\Some One\\.pi\\sessions\\2026-11-13T10-00-00_abc.jsonl';

const found = (line) => {
  const c = agentCommand(line);
  return c ? [c.agent, c.invocation] : null;
};

test('agentCommand spots each agent: plain, .exe, full path, npx, PowerShell &, inside a ; b', () => {
  assert.deepStrictEqual(found('claude'), ['claude', 'claude']);
  assert.deepStrictEqual(found('claude.exe -p "hi"'), ['claude', 'claude.exe']);
  assert.deepStrictEqual(found('npx @anthropic-ai/claude-code@latest --verbose'), ['claude', 'npx @anthropic-ai/claude-code@latest']);

  assert.deepStrictEqual(found('codex'), ['codex', 'codex']);
  assert.deepStrictEqual(found('C:\\tools\\bin\\codex.cmd exec "fix it"'), ['codex', 'C:\\tools\\bin\\codex.cmd']);
  assert.deepStrictEqual(found('npx -y @openai/codex'), ['codex', 'npx -y @openai/codex']);

  assert.deepStrictEqual(found('opencode run x'), ['opencode', 'opencode']);
  assert.deepStrictEqual(found('/usr/local/bin/opencode'), ['opencode', '/usr/local/bin/opencode']);
  assert.deepStrictEqual(found('& opencode.ps1'), ['opencode', '& opencode.ps1']);
  assert.deepStrictEqual(found('npx opencode-ai'), ['opencode', 'npx opencode-ai']);

  assert.deepStrictEqual(found('pi'), ['pi', 'pi']);
  assert.deepStrictEqual(found('& "C:\\Program Files\\pi\\pi.exe" -p x'), ['pi', '& "C:\\Program Files\\pi\\pi.exe"']);
  assert.deepStrictEqual(found('npx @mariozechner/pi-coding-agent@1.2.3'), ['pi', 'npx @mariozechner/pi-coding-agent@1.2.3']);

  assert.deepStrictEqual(found('git status ; codex --model x'), ['codex', 'codex']);
  assert.deepStrictEqual(found('npx prettier --write . && pi -c'), ['pi', 'pi']);
  assert.deepStrictEqual(found('echo a | opencode'), ['opencode', 'opencode']);
});

test('agentCommand: nothing else, and the first agent segment wins', () => {
  for (const line of ['', null, 'git status', 'npx prettier .', 'echo "claude"', 'pie', 'codexx', 'ls ; cd pi_dir', 'npx some-other-pkg']) {
    assert.equal(agentCommand(line), null, String(line));
  }
  assert.deepStrictEqual(found('codex ; claude'), ['codex', 'codex']);
});

test('agentCommand reads the resume id already on the line, per agent syntax', () => {
  const id = (line) => agentCommand(line).sessionId;
  assert.equal(id(`claude --resume ${UUID(1)}`), UUID(1));
  assert.equal(id(`claude -r ${UUID(2)} --verbose`), UUID(2));
  assert.equal(id(`claude --resume=${UUID(3)}`), UUID(3));
  assert.equal(id(`codex resume ${V7}`), V7);
  assert.equal(id(`codex -m gpt resume "${UUID(4)}"`), UUID(4));
  assert.equal(id('opencode --session ses_2abcDEF123'), 'ses_2abcDEF123');
  assert.equal(id('opencode -s ses_9z'), 'ses_9z');
  assert.equal(id('opencode --session=ses_77'), 'ses_77');
  assert.equal(id(`pi --session ${V7}`), V7);
  assert.equal(id(`pi --session "${PI_FILE}"`), PI_FILE);
  assert.equal(id('pi --session=/home/u/.pi/s/a b.jsonl'), null, 'unquoted space splits the token: not a valid file');
  assert.equal(id('pi --session="/home/u/.pi/s/ab.jsonl"'), '/home/u/.pi/s/ab.jsonl');
  assert.equal(id(`npx @openai/codex resume ${UUID(5)}`), UUID(5));
});

test('agentCommand rejects ids that fail the agent validator (they are typed into a shell)', () => {
  const id = (line) => agentCommand(line).sessionId;
  assert.equal(id('claude --resume'), null);
  assert.equal(id('claude --resume not-a-uuid'), null);
  assert.equal(id('codex resume'), null);
  assert.equal(id('codex resume last'), null);
  assert.equal(id(`codex --resume ${UUID(1)}`), null, 'codex resumes by subcommand');
  assert.equal(id(`opencode --session ${UUID(1)}`), null);
  assert.equal(id('opencode --session ses_a$(x)'), null);
  assert.equal(id('pi --session relative/file.jsonl'), null);
  assert.equal(id('pi --session "/tmp/x$(whoami).jsonl"'), null);
  assert.equal(id('pi --session /tmp/notes.txt'), null);
});

test('claudeCommand delegates: same shape for claude, null for other agents', () => {
  assert.deepStrictEqual(claudeCommand(`claude --resume ${UUID(6)}`), { invocation: 'claude', sessionId: UUID(6) });
  assert.deepStrictEqual(claudeCommand('ls ; & claude.cmd -p x'), { invocation: '& claude.cmd', sessionId: null });
  assert.equal(claudeCommand('codex'), null);
  assert.equal(claudeCommand('pi --session x'), null);
});

test('resumeCommand builds each agent\'s command', () => {
  assert.equal(resumeCommand('claude', 'claude', { sessionId: UUID(1) }), `claude --resume ${UUID(1)}`);
  assert.equal(resumeCommand('claude', 'npx @anthropic-ai/claude-code', { sessionId: UUID(2) }), `npx @anthropic-ai/claude-code --resume ${UUID(2)}`);
  assert.equal(resumeCommand('codex', 'codex.exe', { sessionId: V7 }), `codex.exe resume ${V7}`);
  assert.equal(resumeCommand('opencode', '& opencode', { sessionId: 'ses_abc123' }), '& opencode --session ses_abc123');
  assert.equal(resumeCommand('pi', 'pi', { sessionId: V7 }), `pi --session ${V7}`);
});

test('resumeCommand for pi quotes a file path with spaces and prefers the file over the id', () => {
  assert.equal(resumeCommand('pi', 'pi', { sessionId: V7, sessionFile: PI_FILE }), `pi --session "${PI_FILE}"`);
  assert.equal(resumeCommand('pi', 'pi', { sessionFile: '/home/me/my sessions/a.jsonl' }), 'pi --session "/home/me/my sessions/a.jsonl"');
  assert.equal(resumeCommand('pi', 'pi', { sessionId: V7, sessionFile: null }), `pi --session ${V7}`);
  assert.throws(() => resumeCommand('pi', 'pi', { sessionFile: '/tmp/a"; rm -rf x.jsonl' }), /invalid pi session id/);
});

test('resumeCommand fails fast on an unknown agent or an invalid id', () => {
  assert.throws(() => resumeCommand('gemini', 'gemini', { sessionId: UUID(1) }), /unknown agent/);
  assert.throws(() => resumeCommand('toString', 'x', { sessionId: UUID(1) }), /unknown agent/);
  assert.throws(() => resumeCommand('claude', 'claude', { sessionId: 'ses_abc' }), /invalid claude session id/);
  assert.throws(() => resumeCommand('claude', 'claude', {}), /invalid claude session id/);
  assert.throws(() => resumeCommand('codex', 'codex', { sessionId: `${UUID(1)}; calc` }), /invalid codex session id/);
  assert.throws(() => resumeCommand('opencode', 'opencode', { sessionId: UUID(1) }), /invalid opencode session id/);
  assert.throws(() => resumeCommand('opencode', 'opencode', { sessionId: 'ses_a b' }), /invalid opencode session id/);
});

test('resume commands round-trip through agentCommand', () => {
  const cases = [
    ['claude', 'claude', { sessionId: UUID(7) }],
    ['codex', 'codex', { sessionId: V7 }],
    ['opencode', 'opencode', { sessionId: 'ses_Zz9' }],
    ['pi', 'pi', { sessionFile: PI_FILE }],
  ];
  for (const [agent, inv, target] of cases) {
    const parsed = agentCommand(resumeCommand(agent, inv, target));
    assert.equal(parsed.agent, agent);
    assert.equal(parsed.invocation, inv);
    assert.equal(parsed.sessionId, target.sessionId ?? target.sessionFile);
  }
});

test('parseAgentSessionRecord validates the hook record', () => {
  const good = { agent: 'codex', sessionId: V7, cwd: 'E:\\work', source: 'startup', at: 1760000000000 };
  assert.deepStrictEqual(parseAgentSessionRecord(good), { ...good, sessionFile: null });
  const pi = { agent: 'pi', sessionId: V7, sessionFile: PI_FILE, cwd: '/w', source: 'resume', at: 5 };
  assert.deepStrictEqual(parseAgentSessionRecord(pi), pi);
  assert.deepStrictEqual(parseAgentSessionRecord({ agent: 'opencode', sessionId: 'ses_1x', cwd: 'c', source: 'created', at: 0, sessionFile: null }).sessionFile, null);

  for (const key of ['agent', 'sessionId', 'cwd', 'source', 'at']) {
    const { [key]: _drop, ...rest } = good;
    assert.equal(parseAgentSessionRecord(rest), null, `missing ${key}`);
  }
  assert.equal(parseAgentSessionRecord({ ...good, agent: 'gemini' }), null);
  assert.equal(parseAgentSessionRecord({ ...good, agent: 'constructor' }), null);
  assert.equal(parseAgentSessionRecord({ ...good, sessionId: 7 }), null);
  assert.equal(parseAgentSessionRecord({ ...good, sessionId: 'ses_1x' }), null, 'codex id must be a uuid');
  assert.equal(parseAgentSessionRecord({ ...good, agent: 'opencode' }), null, 'opencode id must be ses_...');
  assert.equal(parseAgentSessionRecord({ ...good, sessionFile: 12 }), null);
  assert.equal(parseAgentSessionRecord({ ...good, cwd: 5 }), null);
  assert.equal(parseAgentSessionRecord({ ...good, source: null }), null);
  assert.equal(parseAgentSessionRecord({ ...good, at: '1760000000000' }), null);
  assert.equal(parseAgentSessionRecord({ ...good, at: NaN }), null);
  for (const bad of [null, undefined, 'x', 3, [], [good]]) assert.equal(parseAgentSessionRecord(bad), null);
});

test('mayReplace: only an agent\'s own clear/resume/compact-like sources replace a record', () => {
  for (const s of ['clear', 'resume', 'compact']) {
    assert.equal(mayReplace('claude', s), true, `claude ${s}`);
    assert.equal(mayReplace('codex', s), true, `codex ${s}`);
  }
  for (const s of ['new', 'resume', 'fork']) assert.equal(mayReplace('pi', s), true, `pi ${s}`);
  assert.equal(mayReplace('opencode', 'switch'), true);
  assert.equal(mayReplace('opencode', 'created'), false);
  assert.equal(mayReplace('claude', 'startup'), false);
  assert.equal(mayReplace('codex', 'startup'), false);
  assert.equal(mayReplace('pi', 'startup'), false);
  assert.equal(mayReplace('claude', 'fork'), false);
  assert.throws(() => mayReplace('gemini', 'clear'), /unknown agent/);
  assert.deepStrictEqual(Object.keys(REPLACING_SOURCES).sort(), Object.keys(AGENTS).sort(), 'one replacing list per agent');
});
