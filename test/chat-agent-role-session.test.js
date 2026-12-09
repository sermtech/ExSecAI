/**
 * A chat's agent role (`agent` on its chat-store record, e.g. the General Manager)
 * is read FRESH from `AGENTS/<name>/agent.md` every time the chat's session starts, and
 * sent as its own system-prompt block -- never through the "prior conversation"
 * seed. The seed is capped at ~12k chars and keeps the NEWEST messages, so the
 * role message (always the oldest) fell out of it once a chat grew past ~4k chars
 * of conversation, and a restart left the manager without its role. Reading the
 * file at each start is also what makes an edit to the role reach existing chats.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import { composeSessionContext } from '../scripts/dashboard/server/lib/agent-bootstrap.js';
import { renderTranscriptForSeed } from '../scripts/dashboard/server/lib/backends/claude-seed.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { fakeSession, fakeClaude, until } from './fixtures/chat-kinds-env.js';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import { writePack } from './helpers/agent-pack-fixture.js';

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-role-session-'));
  fs.mkdirSync(path.join(tmp, 'CONFIG'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'AGENTS'), { recursive: true });
  writePack(path.join(tmp, 'AGENTS'), 'boss', { persona: 'You are the boss. ROLE-V1' });
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const roleMessage = (body) => ({
  id: 'r', role: 'system', kind: 'agent_role', agent: 'boss', content: `[Agent switched to boss]\n\n${body}`,
});

/** A role message followed by ~20k chars of conversation: past the 12k seed cap. */
function longChat(backend) {
  const messages = [roleMessage('You are the boss. ROLE-V1')];
  for (let i = 0; i < 40; i++) messages.push({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: `turn ${i} ` + 'x'.repeat(500) });
  const chat = chatStore.createChat(tmp, { backend, messages });
  chatStore.setAgent(tmp, chat.id, 'boss');
  return chat.id;
}

test('pi: the session start reads the role file fresh, so an edit reaches an existing chat', async () => {
  const id = longChat('pi');
  writePack(path.join(tmp, 'AGENTS'), 'boss', { persona: 'You are the boss. ROLE-V2' });
  let opts = null;
  const mgr = new ChatSessionManager(tmp, {
    bootstrap: async (_root, o) => { opts = o; return { session: fakeSession() }; },
    disposeSession: async () => {},
  });
  await mgr.openChat(id);
  await mgr.getOrCreateSession();
  assert.match(opts.agentRole, /ROLE-V2/);
  assert.doesNotMatch(opts.agentRole, /description:/, 'frontmatter is stripped');
});

test('pi: the session hands its tools the chat agent (read per call) for memory_write scope self', async () => {
  const id = longChat('pi');
  let opts = null;
  const mgr = new ChatSessionManager(tmp, {
    bootstrap: async (_root, o) => { opts = o; return { session: fakeSession() }; },
    disposeSession: async () => {},
  });
  await mgr.openChat(id);
  await mgr.getOrCreateSession();
  assert.equal(opts.toolAgentName(), 'boss');
  assert.equal(opts.toolProjectDir, null, 'a main chat has no project folder');
  chatStore.setAgent(tmp, id, 'other');
  assert.equal(opts.toolAgentName(), 'other', 'a switched agent is followed');
});

test('pi: a chat with no role passes none', async () => {
  const id = chatStore.createChat(tmp, { backend: 'pi', messages: [{ id: 'u', role: 'user', content: 'hi' }] }).id;
  let opts = null;
  const mgr = new ChatSessionManager(tmp, {
    bootstrap: async (_root, o) => { opts = o; return { session: fakeSession() }; },
    disposeSession: async () => {},
  });
  await mgr.openChat(id);
  await mgr.getOrCreateSession();
  assert.equal(opts.agentRole, null);
});

test('pi: a role whose file is gone fails the session start, naming the file', async () => {
  const id = longChat('pi');
  fs.rmSync(path.join(tmp, 'AGENTS', 'boss', 'agent.md'));
  const mgr = new ChatSessionManager(tmp, {
    bootstrap: async () => ({ session: fakeSession() }),
    disposeSession: async () => {},
  });
  await mgr.openChat(id);
  await assert.rejects(mgr.getOrCreateSession(), /AGENTS\/boss\/agent\.md/);
});

test('pi: a role over the default cap starts when agent_role_max_chars allows it', async () => {
  const id = longChat('pi');
  writePack(path.join(tmp, 'AGENTS'), 'boss', { persona: 'BIG ' + 'y'.repeat(30000) });
  fs.writeFileSync(path.join(tmp, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ agent_role_max_chars: 40000 }));
  let opts = null;
  const mgr = new ChatSessionManager(tmp, {
    bootstrap: async (_root, o) => { opts = o; return { session: fakeSession() }; },
    disposeSession: async () => {},
  });
  await mgr.openChat(id);
  await mgr.getOrCreateSession();
  assert.match(opts.agentRole, /BIG y/);
});

test('set_agent honours agent_role_max_chars too', async () => {
  writePack(path.join(tmp, 'AGENTS'), 'boss', { persona: 'BIG ' + 'y'.repeat(30000) });
  fs.writeFileSync(path.join(tmp, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ chat_backend: 'pi', chat_inactivity_timeout_minutes: 0, agent_role_max_chars: 40000 }));
  const mainChats = new MainChatPool(tmp, {
    managerOptions: { bootstrap: async () => ({ session: fakeSession() }), disposeSession: async () => {} },
    reflect: null,
  });
  const { wss } = setupChatWebSocket(tmp, mainChats, {});
  const handlers = {};
  const ws = { readyState: 1, sent: [], on(ev, h) { handlers[ev] = h; }, send(d) { this.sent.push(JSON.parse(d)); } };
  wss.emit('connection', ws, { url: '/ws/chat' });
  const send = (m) => handlers.message(Buffer.from(JSON.stringify(m)), false);
  const id = chatStore.createChat(tmp, { messages: [{ id: 'u', role: 'user', content: 'hi' }] }).id;
  send({ type: 'open_chat', id });
  await until(() => [...ws.sent].reverse().find((m) => m.type === 'chat_history')?.chatId === id, 'the chat to open');
  send({ type: 'set_agent', agent: 'boss' });
  await until(() => chatStore.loadChat(tmp, id).agent === 'boss' || ws.sent.some((m) => m.type === 'error'), 'set_agent to finish');
  assert.deepEqual(ws.sent.filter((m) => m.type === 'error'), []);
  assert.equal(chatStore.loadChat(tmp, id).agent, 'boss');
});

test('the system-prompt context keeps the whole role however long the chat, and seeds no stale role copy', () => {
  const seed = chatStore.loadChat(tmp, longChat('pi')).messages;
  const text = composeSessionContext({ agentRole: 'ROLE BLOCK ROLE-V2', seedMessages: seed });
  assert.match(text, /ROLE BLOCK ROLE-V2/);
  assert.doesNotMatch(text, /Agent switched to/, 'the stored role message is not seeded');
  assert.match(text, /turn 39/, 'the newest conversation is still seeded');
  // A short chat, where the stored copy WOULD fit in the seed: still left out.
  const short = composeSessionContext({ agentRole: 'ROLE BLOCK', seedMessages: [roleMessage('OLD ROLE'), { role: 'user', content: 'hello' }] });
  assert.doesNotMatch(short, /OLD ROLE/);
  assert.match(short, /hello/);
});

test('claude seed leaves the stored role message out', () => {
  const out = renderTranscriptForSeed([roleMessage('OLD ROLE'), { role: 'user', content: 'hello' }]);
  assert.doesNotMatch(out, /OLD ROLE/);
  assert.match(out, /hello/);
});

test('claude: the role rides every launch, and the fresh-session seed starts with it', async () => {
  const id = longChat('claude-code');
  chatStore.saveChat(tmp, { ...chatStore.loadChat(tmp, id), claudeSessionId: 'sid-1' });
  writePack(path.join(tmp, 'AGENTS'), 'boss', { persona: 'You are the boss. ROLE-V2' });
  let deps = null;
  const mgr = new ChatSessionManager(tmp, {
    claudeFactory: (d) => { deps = d; return fakeClaude(d); },
    writeMcpConfig: () => path.join(tmp, 'mcp.json'),
  });
  await mgr.openChat(id);
  mgr.ensureClaude();
  assert.match(deps.rolePrompt, /ROLE-V2/);
  const seed = fs.readFileSync(deps.appendSystemPromptFile, 'utf8');
  assert.ok(seed.includes('ROLE-V2') && seed.indexOf('ROLE-V2') < seed.indexOf('turn 39'), 'role first, then the transcript');
  assert.doesNotMatch(seed, /ROLE-V1/, 'the stale stored copy is not seeded');
});

const memoryFile = () => path.join(tmp, 'AGENTS', 'boss', 'MEMORY.md');

test('pi: the role text carries the agent MEMORY.md block, and an edit shows at the next session start', async () => {
  const id = longChat('pi');
  fs.writeFileSync(memoryFile(), fs.readFileSync(memoryFile(), 'utf8').replace('- A test agent.', '- MEM-V1'));
  const starts = [];
  const mgr = new ChatSessionManager(tmp, {
    bootstrap: async (_root, o) => { starts.push(o.agentRole); return { session: fakeSession() }; },
    disposeSession: async () => {},
  });
  await mgr.openChat(id);
  await mgr.getOrCreateSession();
  assert.match(starts[0], /--- Your memory \(AGENTS\/boss\/MEMORY\.md\) ---[\s\S]*- MEM-V1[\s\S]*--- End memory ---/);
  assert.ok(starts[0].indexOf('ROLE-V1') < starts[0].indexOf('MEM-V1'), 'memory follows the role');

  fs.writeFileSync(memoryFile(), fs.readFileSync(memoryFile(), 'utf8').replace('- MEM-V1', '- MEM-V2'));
  const mgr2 = new ChatSessionManager(tmp, {
    bootstrap: async (_root, o) => { starts.push(o.agentRole); return { session: fakeSession() }; },
    disposeSession: async () => {},
  });
  await mgr2.openChat(id);
  await mgr2.getOrCreateSession();
  assert.match(starts[1], /MEM-V2/);
  assert.doesNotMatch(starts[1], /MEM-V1/);
});

test('pi: a role whose MEMORY.md is gone fails the session start, naming the file', async () => {
  const id = longChat('pi');
  fs.rmSync(memoryFile());
  const mgr = new ChatSessionManager(tmp, {
    bootstrap: async () => ({ session: fakeSession() }),
    disposeSession: async () => {},
  });
  await mgr.openChat(id);
  await assert.rejects(mgr.getOrCreateSession(), /AGENTS\/boss\/MEMORY\.md/);
});

test('claude: the role prompt carries the memory block too', async () => {
  const id = longChat('claude-code');
  chatStore.saveChat(tmp, { ...chatStore.loadChat(tmp, id), claudeSessionId: 'sid-1' });
  fs.writeFileSync(memoryFile(), fs.readFileSync(memoryFile(), 'utf8').replace('- A test agent.', '- MEM-CLAUDE'));
  let deps = null;
  const mgr = new ChatSessionManager(tmp, {
    claudeFactory: (d) => { deps = d; return fakeClaude(d); },
    writeMcpConfig: () => path.join(tmp, 'mcp.json'),
  });
  await mgr.openChat(id);
  mgr.ensureClaude();
  assert.match(deps.rolePrompt, /MEM-CLAUDE/);
});
