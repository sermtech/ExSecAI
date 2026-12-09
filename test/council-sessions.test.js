import { test } from 'node:test';
import assert from 'node:assert';
import { toolsFor, resolveModel, resolveBackend, createSeatBackend, buildSeatExtras, wrapPiSession } from '../scripts/dashboard/server/lib/council/council-sessions.js';

// Stub context/skill builders that return markers so we can assert composition per level.
const extrasDeps = {
  readAppendSystem: () => 'APPEND_MD',
  buildChatContext: () => ['CHAT_BOOTSTRAP', 'CHAT_CATALOG'],
  buildMemory: () => 'MEMORY_CTX',
  loadSkills: (names) => (names.length ? `SKILLS(${names.join(',')})` : ''),
};

test('buildSeatExtras: none context injects nothing (persona only)', async () => {
  assert.deepEqual(await buildSeatExtras({ context: 'none', skills: [] }, '/p', extrasDeps), []);
});

test('buildSeatExtras: standard adds the project APPEND_SYSTEM.md', async () => {
  assert.deepEqual(await buildSeatExtras({ context: 'standard', skills: [] }, '/p', extrasDeps), ['APPEND_MD']);
});

test('buildSeatExtras: full adds chat context + live memory', async () => {
  assert.deepEqual(
    await buildSeatExtras({ context: 'full', skills: [] }, '/p', extrasDeps),
    ['CHAT_BOOTSTRAP', 'CHAT_CATALOG', 'MEMORY_CTX'],
  );
});

test('buildSeatExtras: skills inject at EVERY context level, orthogonally', async () => {
  assert.deepEqual(await buildSeatExtras({ context: 'none', skills: ['x'] }, '/p', extrasDeps), ['SKILLS(x)']);
  assert.ok((await buildSeatExtras({ context: 'standard', skills: ['x'] }, '/p', extrasDeps)).includes('SKILLS(x)'));
  assert.ok((await buildSeatExtras({ context: 'full', skills: ['x'] }, '/p', extrasDeps)).includes('SKILLS(x)'));
});

const fakeBuilders = {
  coding: () => [{ t: 'read' }, { t: 'write' }, { t: 'edit' }, { t: 'bash' }],
  readOnly: () => [{ t: 'read' }, { t: 'grep' }, { t: 'find' }, { t: 'ls' }],
  grep: () => ({ t: 'grep' }),
  find: () => ({ t: 'find' }),
  ls: () => ({ t: 'ls' }),
};

// NOTE: read-only was 3 (grep/find/ls) before the light tier gained a file-read
// tool; the approved change makes it 4, matching the Ask lane's allowlist.
test('toolsFor: none -> [], read-only -> read + 3 search tools, full -> coding + search', () => {
  assert.equal(toolsFor('none', '/p', fakeBuilders).length, 0);
  assert.equal(toolsFor('read-only', '/p', fakeBuilders).length, 4);
  assert.equal(toolsFor('full', '/p', fakeBuilders).length, 7, '4 coding + 3 search');
  assert.equal(toolsFor('garbage', '/p', fakeBuilders).length, 0, 'unknown -> none');
});

test('toolsFor real tiers: a light seat can OPEN a file, none/full unchanged', () => {
  const names = (tier) => toolsFor(tier, process.cwd()).map((t) => t.name);
  assert.deepEqual(names('none'), [], 'none tier unchanged');
  assert.deepEqual(names('read-only'), ['read', 'grep', 'find', 'ls'], 'light tier gains read');
  assert.deepEqual(names('full'), ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'], 'full tier unchanged');
});

test('resolveModel: tier 1 per-seat model wins', () => {
  const parse = (spec) => ({ id: spec });
  const sdk = { defaultModel: 'def', modelRegistry: {}, settingsManager: {} };
  assert.equal(resolveModel({ model: 'seat-model' }, sdk, parse).model.id, 'seat-model');
});

test('resolveModel: tier 2 falls back to dashboard default', () => {
  const parse = (spec) => ({ id: spec });
  const sdk = { defaultModel: 'def', modelRegistry: {}, settingsManager: {} };
  assert.equal(resolveModel({ model: null }, sdk, parse).model.id, 'def');
});

test('resolveModel: tier 3 falls back to SDK default provider/model', () => {
  const sdk = {
    defaultModel: null,
    modelRegistry: { find: (p, m) => ({ id: `${p}/${m}` }) },
    settingsManager: { getDefaultProvider: () => 'anthropic', getDefaultModel: () => 'opus' },
  };
  assert.equal(resolveModel({ model: null }, sdk).model.id, 'anthropic/opus');
});

// 2026-10-17: a seat model the registry lacks used to fall through to the
// dashboard default, so the seat argued on a model nobody chose. It fails now.
test('resolveModel: a seat model missing from the registry throws, naming it', () => {
  const sdk = {
    defaultModel: 'hub/present',
    // The dashboard default DOES resolve, so a fall-through would succeed quietly.
    modelRegistry: { find: (p, id) => (p === 'hub' && id === 'present' ? { provider: p, id } : null), getAll: () => [{ provider: 'hub', id: 'present' }] },
    settingsManager: {},
  };
  assert.throws(() => resolveModel({ model: 'hub/gone' }, sdk), (err) => err.name === 'ModelNotFoundError' && /hub\/gone/.test(err.message));
});

test('resolveModel: a seat with no model inherits the council model (tier 2)', () => {
  const parse = (spec) => ({ id: spec });
  const sdk = { defaultModel: 'sdk-def', modelRegistry: {}, settingsManager: {} };
  const council = { model: 'council-model' };
  assert.equal(resolveModel({ model: null }, sdk, parse, council).model.id, 'council-model');
});

test('resolveModel: a pinned seat model still beats the council model', () => {
  const parse = (spec) => ({ id: spec });
  const sdk = { defaultModel: 'sdk-def', modelRegistry: {}, settingsManager: {} };
  const council = { model: 'council-model' };
  assert.equal(resolveModel({ model: 'seat-model' }, sdk, parse, council).model.id, 'seat-model');
});

test('resolveModel: council model null falls through to the dashboard default', () => {
  const parse = (spec) => ({ id: spec });
  const sdk = { defaultModel: 'sdk-def', modelRegistry: {}, settingsManager: {} };
  assert.equal(resolveModel({ model: null }, sdk, parse, { model: null }).model.id, 'sdk-def');
});

test('resolveBackend: seat ?? council ?? pi', () => {
  assert.equal(resolveBackend({ backend: 'claude' }, { backend: 'pi' }), 'claude', 'seat wins');
  assert.equal(resolveBackend({ backend: null }, { backend: 'claude-code' }), 'claude-code', 'council fills a null seat');
  assert.equal(resolveBackend({ backend: null }, { backend: null }), 'pi', 'both null -> pi');
  assert.equal(resolveBackend({ backend: null }, null), 'pi', 'no council -> pi');
  assert.equal(resolveBackend({}, {}), 'pi', 'absent everywhere -> pi');
});

test('createSeatBackend: both claude spellings reach the claude branch', async () => {
  const mk = (seat, council) => createSeatBackend(seat, {
    projectRoot: '/p', sdk: {}, council,
    _makeClaude: () => ({ name: 'claude-code' }),
    _makePiSeat: () => ({ name: 'pi' }),
    _writeMcpConfig: () => '/cfg', _buildExtras: () => [], _neutralCwd: () => '/n',
  });
  assert.equal((await mk({ id: 'a', backend: 'claude', tools: 'none' }, null)).name, 'claude-code', 'seat "claude"');
  assert.equal((await mk({ id: 'b', backend: 'claude-code', tools: 'none' }, null)).name, 'claude-code', 'seat "claude-code"');
  assert.equal((await mk({ id: 'c', backend: null, tools: 'none' }, { backend: 'claude-code' })).name, 'claude-code', 'inherited "claude-code"');
  assert.equal((await mk({ id: 'd', backend: null, tools: 'none' }, { backend: 'claude' })).name, 'claude-code', 'inherited "claude"');
  assert.equal((await mk({ id: 'e', backend: null, tools: 'none' }, { backend: null })).name, 'pi', 'inherit nothing -> pi');
});

test('createSeatBackend: a claude seat with no model inherits the council model', async () => {
  let claudeArgs = null;
  await createSeatBackend(
    { id: 'm1', backend: 'claude', tools: 'none', context: 'none', skills: [], model: null },
    {
      projectRoot: '/p', sdk: {}, council: { model: 'opus' },
      _makeClaude: (x) => { claudeArgs = x; return {}; },
      _buildExtras: () => [], _neutralCwd: () => '/n',
    },
  );
  assert.equal(claudeArgs.model, 'opus', 'council model reaches the claude seat');
});

test('createSeatBackend: a pinned claude seat model beats the council model', async () => {
  let claudeArgs = null;
  await createSeatBackend(
    { id: 'm2', backend: 'claude', tools: 'none', context: 'none', skills: [], model: 'sonnet' },
    {
      projectRoot: '/p', sdk: {}, council: { model: 'opus' },
      _makeClaude: (x) => { claudeArgs = x; return {}; },
      _buildExtras: () => [], _neutralCwd: () => '/n',
    },
  );
  assert.equal(claudeArgs.model, 'sonnet');
});

test('createSeatBackend: the council is handed to the pi maker so the seat can inherit its model', async () => {
  let madePi = null;
  await createSeatBackend(
    { id: 'p1', backend: null, tools: 'none', model: null },
    { projectRoot: '/p', sdk: {}, council: { model: 'opus', backend: null }, _makePiSeat: (args) => { madePi = args; return { name: 'pi' }; } },
  );
  assert.equal(madePi.council.model, 'opus');
});

test('createSeatBackend: pi seat goes through the pi maker', async () => {
  let madePi = null;
  const b = await createSeatBackend(
    { id: 's1', backend: 'pi', tools: 'read-only', model: null },
    { projectRoot: '/p', sdk: {}, _makePiSeat: (args) => { madePi = args; return { name: 'pi' }; } },
  );
  assert.equal(b.name, 'pi');
  assert.equal(madePi.seat.id, 's1');
});

test('createSeatBackend: claude seat with no tools writes no mcp config', async () => {
  let wroteConfig = false;
  let claudeArgs = null;
  const b = await createSeatBackend(
    { id: 's2', backend: 'claude', tools: 'none', model: 'sonnet' },
    {
      projectRoot: '/p', sdk: {},
      _writeMcpConfig: () => { wroteConfig = true; return '/cfg'; },
      _makeClaude: (args) => { claudeArgs = args; return { name: 'claude-code' }; },
    },
  );
  assert.equal(b.name, 'claude-code');
  assert.equal(wroteConfig, false, 'no MCP bridge when tools=none');
  assert.equal(claudeArgs.mcpConfigPath, null);
  assert.equal(claudeArgs.model, 'sonnet');
});

test('createSeatBackend: claude seat with tools writes the pi-mcp bridge config', async () => {
  let claudeArgs = null;
  await createSeatBackend(
    { id: 's3', backend: 'claude', tools: 'full', model: null },
    {
      projectRoot: '/p', sdk: {},
      _writeMcpConfig: () => '/cfg/pi-mcp.json',
      _makeClaude: (args) => { claudeArgs = args; return { name: 'claude-code' }; },
    },
  );
  assert.equal(claudeArgs.mcpConfigPath, '/cfg/pi-mcp.json', 'tools != none -> pi tools bridged to claude');
});

test('createSeatBackend: claude none-context runs in a neutral cwd (drops project CLAUDE.md)', async () => {
  let a = null;
  await createSeatBackend(
    { id: 'c1', backend: 'claude', tools: 'none', context: 'none', skills: [], model: null },
    {
      projectRoot: '/p', sdk: {},
      _makeClaude: (x) => { a = x; return {}; },
      _buildExtras: () => [], _writeAppendFile: () => '/tmp/a.md', _neutralCwd: () => '/neutral',
    },
  );
  assert.equal(a.cwd, '/neutral', 'none context -> neutral cwd (no project CLAUDE.md)');
  assert.equal(a.projectRoot, '/p', 'projectRoot still passed for binary/mcp resolution');
  assert.equal(a.appendSystemPromptFile, null, 'no extras -> no append file');
});

test('createSeatBackend: claude standard/full run in the project cwd + write an append-system-prompt file', async () => {
  let a = null;
  await createSeatBackend(
    { id: 'c2', backend: 'claude', tools: 'none', context: 'standard', skills: [], model: null },
    {
      projectRoot: '/p', sdk: {},
      _makeClaude: (x) => { a = x; return {}; },
      _buildExtras: () => ['PROJECT_RULES'], _writeAppendFile: () => '/tmp/extras.md', _neutralCwd: () => '/neutral',
    },
  );
  assert.equal(a.cwd, '/p', 'standard keeps the project cwd (CLAUDE.md loads)');
  assert.equal(a.appendSystemPromptFile, '/tmp/extras.md', 'extras -> append file');
});

test('wrapPiSession rides Pi per-turn usage along on the normalized turn_end', async () => {
  // Fake Pi session: subscribe records the handler; we drive events manually.
  let handler = null;
  const fakeSession = {
    subscribe: (h) => { handler = h; return () => { handler = null; }; },
    prompt: async () => {},
    abort: () => {},
    dispose: () => {},
  };
  const backend = wrapPiSession(fakeSession);
  const events = [];
  backend.subscribe((e) => events.push(e));
  const usage = { input: 20, output: 8, cacheRead: 0, cacheWrite: 0, totalTokens: 28,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.003 } };
  handler({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'hi' } });
  handler({ type: 'message_update', assistantMessageEvent: { type: 'done', message: { role: 'assistant', usage } } });
  handler({ type: 'turn_end' });
  const end = events.find(e => e.type === 'turn_end');
  assert.ok(end, 'turn_end emitted');
  assert.equal(end.text, 'hi');
  assert.equal(end.usage.totalTokens, 28);
  assert.ok(Math.abs(end.usage.cost.total - 0.003) < 1e-9);
});

test('wrapPiSession emits usage:null when the turn carried no usage', async () => {
  let handler = null;
  const fakeSession = {
    subscribe: (h) => { handler = h; return () => {}; },
    prompt: async () => {}, abort: () => {}, dispose: () => {},
  };
  const backend = wrapPiSession(fakeSession);
  const events = [];
  backend.subscribe((e) => events.push(e));
  handler({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: 'yo' } });
  handler({ type: 'turn_end' });
  const end = events.find(e => e.type === 'turn_end');
  assert.equal(end.usage, null);
});

// ---------------------------------------------------------------------------
// Seat tool tiers on the CLAUDE harness.
//
// `toolsFor` enforces the tier for PI seats only. A claude seat previously got
// the tier applied to the MCP bridge and nothing else, so `tools: 'none'` still
// carried built-in Read/Write/Edit/Bash under bypassPermissions -- and
// 'read-only' was WORSE than 'none', because it kept every built-in AND gained
// the pi bridge, whose tools include memory_write and create_task. A tier named
// read-only could write. Same defect class as the 2026-07-30 verdict judge that
// ran with full coding tools, which was fixed on the pi side only.
//
// The claude built-in names below are not guessed: `--tools Read,Grep,Glob`
// was run against claude 2.1.219 on 2026-08-03 and the child reported exactly
// those three tools and nothing else.
// ---------------------------------------------------------------------------

test('createSeatBackend: claude seat tools=none disables the built-ins too, not just the bridge', async () => {
  let claudeArgs = null;
  await createSeatBackend(
    { id: 'r1', backend: 'claude', tools: 'none', model: null },
    {
      projectRoot: '/p', sdk: {},
      _writeMcpConfig: () => '/cfg',
      _makeClaude: (args) => { claudeArgs = args; return { name: 'claude-code' }; },
    },
  );
  assert.equal(claudeArgs.restrictTools, 'none', 'a seat with no tools must not keep Write and Bash');
  assert.equal(claudeArgs.mcpConfigPath, null);
});

test('createSeatBackend: claude seat tools=read-only gets a read-only allow-list and NO write bridge', async () => {
  let claudeArgs = null;
  let wroteConfig = false;
  await createSeatBackend(
    { id: 'r2', backend: 'claude', tools: 'read-only', model: null },
    {
      projectRoot: '/p', sdk: {},
      _writeMcpConfig: () => { wroteConfig = true; return '/cfg'; },
      _makeClaude: (args) => { claudeArgs = args; return { name: 'claude-code' }; },
    },
  );
  assert.deepEqual(claudeArgs.restrictTools, ['Read', 'Grep', 'Glob']);
  assert.equal(wroteConfig, false, 'the pi bridge has no read-only subset, so a read-only seat does not get it');
  assert.equal(claudeArgs.mcpConfigPath, null);
});

test('createSeatBackend: claude seat tools=full is unchanged -- full tools, full bridge', async () => {
  let claudeArgs = null;
  await createSeatBackend(
    { id: 'r3', backend: 'claude', tools: 'full', model: null },
    {
      projectRoot: '/p', sdk: {},
      _writeMcpConfig: () => '/cfg/pi-mcp.json',
      _makeClaude: (args) => { claudeArgs = args; return { name: 'claude-code' }; },
    },
  );
  assert.equal(claudeArgs.restrictTools, undefined, 'full means full; args stay as they were');
  assert.equal(claudeArgs.mcpConfigPath, '/cfg/pi-mcp.json');
});
