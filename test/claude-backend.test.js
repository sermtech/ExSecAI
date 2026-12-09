/**
 * Tests for ClaudeBackend -- the AgentBackend implementation that drives a
 * persistent `claude --print ... stream-json` child process (subscription auth).
 *
 * A fake spawn is injected so the real stream-json protocol (captured from a
 * live `claude` v2.1.170 turn) can be replayed without spawning claude:
 *   system:init (carries session_id) -> text_delta stream_events ->
 *   tool_use content_block_start -> user tool_result -> result (final text+cost).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createClaudeBackend } from '../scripts/dashboard/server/lib/backends/claude-backend.js';

/** A fake child process: records stdin writes, lets the test push stdout lines. */
function makeFakeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdinWrites = [];
  child.killed = false;
  child.stdin = { write: (s) => { child.stdinWrites.push(s); return true; }, end: () => {} };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.killed = true; child.emit('exit', null, 'SIGTERM'); return true; };
  // Helpers
  child.feedLine = (obj) => child.stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n'));
  child.feedRaw = (s) => child.stdout.emit('data', Buffer.from(s));
  return child;
}

const SID = '89304668-8333-4fbb-893e-50333a7303f6';
const initLine = (sid = SID) => ({ type: 'system', subtype: 'init', session_id: sid, cwd: 'C:/x', tools: [] });
const textDelta = (t) => ({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } });
const toolStart = (id, name) => ({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id, name, input: {} } } });
// tool_start (the normalized AgentBackendEvent) now fires at the tool_use
// block's content_block_stop, not its content_block_start -- see
// claude-translate.js -- so a fixture flow needs this too, to carry the
// complete (accumulated) input.
const toolStop = (index = 1) => ({ type: 'stream_event', event: { type: 'content_block_stop', index } });
const toolResult = (id, isError = false) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'ok' }] } });
const resultLine = (text, extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: SID, total_cost_usd: 0.28, usage: { output_tokens: 10 }, ...extra });

function makeBackend(opts = {}) {
  const spawns = [];
  const spawnImpl = (cmd, args, options) => {
    const child = makeFakeChild();
    spawns.push({ cmd, args, options, child });
    return child;
  };
  const onSessionId = [];
  const backend = createClaudeBackend({
    cwd: 'C:/ws',
    projectRoot: 'C:/proj',
    model: opts.model ?? null,
    sessionId: opts.sessionId ?? null,
    mcpConfigPath: opts.mcpConfigPath ?? null,
    restrictTools: opts.restrictTools,
    stateless: opts.stateless,
    interruptGraceMs: opts.interruptGraceMs,
    onSessionId: (sid) => onSessionId.push(sid),
    spawnImpl,
    // Tests use a simple kill; production tree-kills (taskkill /F /T) to avoid
    // zombie claude subprocesses on Windows.
    killImpl: (child) => child.kill(),
  });
  return { backend, spawns, onSessionId };
}

/** The single JSON line the backend wrote to stdin, parsed. */
function lastStdinMessage(child) {
  return JSON.parse(child.stdinWrites[child.stdinWrites.length - 1]);
}

/** The image blocks of that message, in the order the caller supplied them. */
function imageBlocks(child) {
  return lastStdinMessage(child).message.content.filter((b) => b.type === 'image');
}

test('spawn args: print + stream-json + bypassPermissions + add-dir cwd', async () => {
  const { backend, spawns } = makeBackend();
  await backend.getOrCreateSession();
  assert.equal(spawns.length, 1);
  const a = spawns[0].args;
  assert.ok(a.includes('--print'));
  assert.equal(a[a.indexOf('--input-format') + 1], 'stream-json');
  assert.equal(a[a.indexOf('--output-format') + 1], 'stream-json');
  assert.ok(a.includes('--verbose'));
  assert.equal(a[a.indexOf('--permission-mode') + 1], 'bypassPermissions');
  assert.equal(a[a.indexOf('--add-dir') + 1], 'C:/ws');
  assert.equal(spawns[0].options.cwd, 'C:/ws');
  assert.ok(!a.includes('--resume'), 'no --resume without a sessionId');
  assert.ok(!a.includes('--model'), 'no --model when null');
});

test('spawn args: --resume + --model + --mcp-config when provided', async () => {
  const { backend, spawns } = makeBackend({ sessionId: 'sid-9', model: 'opus', mcpConfigPath: 'C:/cfg.json' });
  await backend.getOrCreateSession();
  const a = spawns[0].args;
  assert.equal(a[a.indexOf('--resume') + 1], 'sid-9');
  assert.equal(a[a.indexOf('--model') + 1], 'opus');
  assert.equal(a[a.indexOf('--mcp-config') + 1], 'C:/cfg.json');
});

test('spawn args: --append-system-prompt-file when provided', async () => {
  const spawns = [];
  const backend = createClaudeBackend({
    cwd: 'C:/ws', appendSystemPromptFile: 'C:/tmp/extras.md',
    spawnImpl: (cmd, args) => { const c = makeFakeChild(); spawns.push({ args }); return c; },
    killImpl: (c) => c.kill(),
  });
  await backend.getOrCreateSession();
  const a = spawns[0].args;
  assert.equal(a[a.indexOf('--append-system-prompt-file') + 1], 'C:/tmp/extras.md');
});

test('append-system-prompt-file seeds ONLY a fresh session (absent once a session_id is captured)', async () => {
  const spawns = [];
  const backend = createClaudeBackend({
    cwd: 'C:/ws', appendSystemPromptFile: 'C:/tmp/seed.md',
    spawnImpl: (cmd, args) => {
      const c = makeFakeChild();
      spawns.push({ args, child: c });
      return c;
    },
    killImpl: (c) => c.kill(),
  });
  // First turn: fresh session (no id yet) -> the seed file MUST be appended.
  await backend.prompt({ text: 'q1' });
  assert.ok(spawns[0].args.includes('--append-system-prompt-file'), 'seed appended on the fresh session');
  // The turn captures a native session_id, then completes.
  spawns[0].child.feedLine(initLine('sid-fresh'));
  spawns[0].child.feedLine(resultLine('a1'));
  // A later turn respawns with --resume; the seed must NOT be re-appended.
  // (setModel drops the child; an idle abort() keeps it warm since 2026-10-18.)
  await backend.setModel(null);
  await backend.prompt({ text: 'q2' });
  assert.equal(spawns.length, 2);
  assert.ok(!spawns[1].args.includes('--append-system-prompt-file'), 'seed NOT re-appended once resuming');
  assert.equal(spawns[1].args[spawns[1].args.indexOf('--resume') + 1], 'sid-fresh');
});

test('append-system-prompt-file is skipped when a sessionId is supplied up front (already resuming)', async () => {
  const spawns = [];
  const backend = createClaudeBackend({
    cwd: 'C:/ws', sessionId: 'sid-existing', appendSystemPromptFile: 'C:/tmp/seed.md',
    spawnImpl: (cmd, args) => { const c = makeFakeChild(); spawns.push({ args }); return c; },
    killImpl: (c) => c.kill(),
  });
  await backend.getOrCreateSession();
  assert.ok(!spawns[0].args.includes('--append-system-prompt-file'), 'no seed when already resuming a session');
});

test('rolePrompt is written and appended at EVERY resume launch; the seed file (which carries the role) on a fresh one', async () => {
  const spawns = [];
  const spawnImpl = (cmd, args) => { const c = makeFakeChild(); spawns.push({ args }); return c; };
  const appended = (a) => a.filter((x, i) => a[i - 1] === '--append-system-prompt-file');
  const resuming = createClaudeBackend({
    cwd: 'C:/ws', sessionId: 'sid-existing', appendSystemPromptFile: 'C:/tmp/seed.md', rolePrompt: 'ROLE TEXT',
    spawnImpl, killImpl: (c) => c.kill(),
  });
  await resuming.getOrCreateSession();
  const [first] = appended(spawns[0].args);
  assert.equal(fs.readFileSync(first, 'utf8'), 'ROLE TEXT');
  // %TEMP% may be purged while the chat lives; a later launch must not point at a gone file.
  fs.rmSync(first);
  await resuming.setModel('opus');
  await resuming.getOrCreateSession();
  const [second] = appended(spawns[1].args);
  assert.equal(fs.readFileSync(second, 'utf8'), 'ROLE TEXT');
  fs.rmSync(second);
  const fresh = createClaudeBackend({
    cwd: 'C:/ws', appendSystemPromptFile: 'C:/tmp/seed.md', rolePrompt: 'ROLE TEXT',
    spawnImpl, killImpl: (c) => c.kill(),
  });
  await fresh.getOrCreateSession();
  assert.deepEqual(appended(spawns[2].args), ['C:/tmp/seed.md']);
});

test('captures session_id from init line and fires onSessionId once', async () => {
  const { backend, spawns, onSessionId } = makeBackend();
  await backend.getOrCreateSession();
  spawns[0].child.feedLine(initLine());
  spawns[0].child.feedLine(initLine()); // a second init must not re-fire
  assert.deepEqual(onSessionId, [SID]);
});

test('maps text_delta, tool_start, tool_end, turn_end', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e));
  await backend.prompt({ text: 'hi' });
  const c = spawns[0].child;
  c.feedLine(initLine());
  c.feedLine(textDelta('Hello'));
  c.feedLine(toolStart('toolu_1', 'Write'));
  c.feedLine(toolStop(1));
  c.feedLine(toolResult('toolu_1', false));
  c.feedLine(resultLine('Hello done'));
  const types = seen.map((e) => e.type);
  assert.ok(types.includes('text_delta'));
  assert.deepEqual(seen.find((e) => e.type === 'text_delta'), { type: 'text_delta', delta: 'Hello' });
  const ts = seen.find((e) => e.type === 'tool_start');
  assert.deepEqual(ts, { type: 'tool_start', stepId: 'toolu_1', tool: 'Write', input: {} });
  const te = seen.find((e) => e.type === 'tool_end');
  assert.deepEqual(te, { type: 'tool_end', stepId: 'toolu_1', outcome: 'ok', output: 'ok' });
  const end = seen.find((e) => e.type === 'turn_end');
  assert.equal(end.text, 'Hello done');
  assert.equal(end.cost, 0.28);
});

test('a successful result emits turn_end THEN agent_end (one response = one agent_end)', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e));
  await backend.prompt({ text: 'hi' });
  const c = spawns[0].child;
  c.feedLine(initLine());
  c.feedLine(resultLine('done'));
  const tail = seen.map((e) => e.type).filter((t) => t === 'turn_end' || t === 'agent_end');
  assert.deepEqual(tail, ['turn_end', 'agent_end'], 'agent_end follows the turn_end');
  assert.equal(seen.filter((e) => e.type === 'agent_end').length, 1, 'exactly one agent_end');
});

test('an error result does NOT emit agent_end', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e));
  await backend.prompt({ text: 'x' });
  spawns[0].child.feedLine({ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'limit', session_id: SID });
  assert.ok(seen.some((e) => e.type === 'error'));
  assert.equal(seen.some((e) => e.type === 'agent_end'), false, 'no agent_end on a failed turn');
});

test('tool_result is_error:true maps to outcome error', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e));
  await backend.prompt({ text: 'x' });
  const c = spawns[0].child;
  c.feedLine(toolStart('t2', 'Bash'));
  c.feedLine(toolStop(1));
  c.feedLine(toolResult('t2', true));
  assert.equal(seen.find((e) => e.type === 'tool_end').outcome, 'error');
});

test('result is_error:true emits an error event', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e));
  await backend.prompt({ text: 'x' });
  spawns[0].child.feedLine({ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'limit', session_id: SID });
  assert.ok(seen.some((e) => e.type === 'error'));
});

test('handles split + concatenated stdout lines (framing)', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e));
  await backend.prompt({ text: 'x' });
  const c = spawns[0].child;
  // two complete lines in one chunk
  c.feedRaw(JSON.stringify(textDelta('A')) + '\n' + JSON.stringify(textDelta('B')) + '\n');
  // one line split across two chunks
  const half = JSON.stringify(textDelta('C'));
  c.feedRaw(half.slice(0, 10));
  c.feedRaw(half.slice(10) + '\n');
  const deltas = seen.filter((e) => e.type === 'text_delta').map((e) => e.delta);
  assert.deepEqual(deltas, ['A', 'B', 'C']);
});

test('prompt writes a stream-json user line; images become content blocks', async () => {
  const { backend, spawns } = makeBackend();
  await backend.prompt({ text: 'look', images: [{ data: 'data:image/png;base64,AAAA', mime: 'image/png' }] });
  const written = JSON.parse(spawns[0].child.stdinWrites[0]);
  assert.equal(written.type, 'user');
  assert.equal(written.message.role, 'user');
  const content = written.message.content;
  assert.ok(Array.isArray(content));
  assert.deepEqual(content[0], { type: 'text', text: 'look' });
  const img = content.find((b) => b.type === 'image');
  assert.equal(img.source.type, 'base64');
  assert.equal(img.source.media_type, 'image/png');
  assert.equal(img.source.data, 'AAAA', 'data: URL prefix stripped');
});

test('prompt without images writes a string content', async () => {
  const { backend, spawns } = makeBackend();
  await backend.prompt({ text: 'plain' });
  const written = JSON.parse(spawns[0].child.stdinWrites[0]);
  assert.equal(written.message.content, 'plain');
});

test('getMessageHistory accumulates user + assistant turns', async () => {
  const { backend, spawns } = makeBackend();
  await backend.prompt({ text: 'q1' });
  spawns[0].child.feedLine(resultLine('a1'));
  const h = backend.getMessageHistory();
  assert.deepEqual(h, [{ role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' }]);
});

// --- Stop, phase 2 (2026-10-18): interrupt over stdin, kill only as the fallback.
// Measured against the real claude 2.1.294: a control_request interrupt answered
// control_response success and ended the turn with a result {is_error:true,
// subtype:'error_during_execution', terminal_reason:'aborted_tools' |
// 'aborted_streaming'} and NO `result` key, in 0.04-0.21s; the process lived on
// and the next turn remembered the stopped one's context.
const interruptedResult = (reason = 'aborted_tools') => ({
  type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: reason, session_id: SID,
});
const flush = () => new Promise((r) => setImmediate(r));

test('abort interrupts over stdin; the child survives and the next prompt reuses it', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e.type));
  await backend.prompt({ text: 'q1' });
  const child = spawns[0].child;
  child.feedLine(initLine('sid-live'));
  const stopping = backend.abort();
  const sent = lastStdinMessage(child);
  assert.equal(sent.type, 'control_request');
  assert.equal(sent.request.subtype, 'interrupt');
  assert.equal(child.killed, false, 'no kill while the CLI can stop itself');
  child.feedLine(textDelta('late words'));
  child.feedLine(interruptedResult());
  await stopping;
  assert.deepEqual(seen, [], 'the stopped turn emits nothing: no error toast, no turn_end, no late text');
  await backend.prompt({ text: 'q2' });
  assert.equal(spawns.length, 1, 'same child, context kept');
  assert.equal(lastStdinMessage(child).type, 'user');
});

test('an interrupt the CLI never answers falls back to the kill, and --resume keeps context', async () => {
  const { backend, spawns } = makeBackend({ interruptGraceMs: 20 });
  await backend.prompt({ text: 'q1' });
  spawns[0].child.feedLine(initLine('sid-live'));
  await backend.abort();
  assert.equal(spawns[0].child.killed, true);
  await backend.prompt({ text: 'q2' });
  assert.equal(spawns.length, 2, 'a new child is spawned');
  assert.equal(spawns[1].args[spawns[1].args.indexOf('--resume') + 1], 'sid-live');
});

test('a prompt sent while the interrupt settles waits for it instead of throwing', async () => {
  const { backend, spawns } = makeBackend();
  await backend.prompt({ text: 'q1' });
  const child = spawns[0].child;
  child.feedLine(initLine());
  backend.abort();
  const prompting = backend.prompt({ text: 'q2' });
  await flush();
  assert.equal(lastStdinMessage(child).type, 'control_request', 'q2 not written mid-interrupt');
  child.feedLine(interruptedResult('aborted_streaming'));
  await prompting;
  assert.equal(lastStdinMessage(child).message.content, 'q2');
});

test('abort with no turn in flight writes nothing and resolves', async () => {
  const { backend, spawns } = makeBackend();
  await backend.getOrCreateSession();
  await backend.abort();
  assert.equal(spawns[0].child.stdinWrites.length, 0);
  assert.equal(spawns[0].child.killed, false);
});

test('a child that exits mid-interrupt resolves the stop without an error', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e.type));
  await backend.prompt({ text: 'q1' });
  const stopping = backend.abort();
  spawns[0].child.emit('exit', 1);
  await stopping;
  assert.deepEqual(seen, []);
});

test('dispose during an interrupt kills and resolves it', async () => {
  const { backend, spawns } = makeBackend({ interruptGraceMs: 60_000 });
  await backend.prompt({ text: 'q1' });
  const stopping = backend.abort();
  await backend.dispose();
  await stopping;
  assert.equal(spawns[0].child.killed, true);
});

test('a stateless backend still stops by kill (its child ends every turn anyway)', async () => {
  const { backend, spawns } = makeBackend({ stateless: true });
  await backend.prompt({ text: 'q1' });
  await backend.abort();
  assert.equal(spawns[0].child.killed, true);
});

test('prompt rejects a concurrent turn while one is in flight', async () => {
  const { backend, spawns } = makeBackend();
  await backend.prompt({ text: 'a' });
  await assert.rejects(() => backend.prompt({ text: 'b' }), /already in progress/);
  // after the turn ends, a new prompt is allowed again
  spawns[0].child.feedLine(resultLine('done'));
  await assert.doesNotReject(() => backend.prompt({ text: 'c' }));
});

test('a child exit mid-turn surfaces an error, resets turnInFlight, allows respawn', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e));
  await backend.prompt({ text: 'a' });
  spawns[0].child.stderr.emit('data', Buffer.from('boom'));
  spawns[0].child.emit('exit', 1);
  assert.ok(seen.some((e) => e.type === 'error'), 'error surfaced on non-zero exit mid-turn');
  await assert.doesNotReject(() => backend.prompt({ text: 'b' }));
  assert.equal(spawns.length, 2, 'a fresh child respawns after the exit');
});

test('dispose kills the child and clears subscribers', async () => {
  const { backend, spawns } = makeBackend();
  await backend.getOrCreateSession();
  await backend.dispose();
  assert.equal(spawns[0].child.killed, true);
});

test('capabilities advertise native resume', () => {
  const { backend } = makeBackend();
  assert.deepEqual(backend.capabilities, {
    images: true, toolStreaming: true, nativeResume: true,
    activity: { thinking: 'redacted', toolInput: true, toolOutput: true, toolProgress: false },
  });
  assert.equal(backend.name, 'claude-code');
});

// ---------------------------------------------------------------------------
// Image media_type. Every image PRODUCER in this repo emits `mimeType`
// (client useAttachments.ts:204, channels/telegram.js:341,
// channels/whatsapp.js:225) but this backend read `img.mime`, so every image
// through it was declared image/png regardless of its bytes -- live for
// Telegram and WhatsApp photos, and unavoidable once screen frames arrive as
// JPEG. The legacy `mime` key is still honoured because AgentImage's JSDoc in
// core/agent-backend.js documents it.
// ---------------------------------------------------------------------------

test('image block carries the producer mimeType, not a hardcoded png', async () => {
  const { backend, spawns } = makeBackend();
  await backend.prompt({ text: 'what is this', images: [{ type: 'image', data: 'QUJD', mimeType: 'image/jpeg' }] });
  const [image] = imageBlocks(spawns[0].child);
  assert.equal(image.source.media_type, 'image/jpeg');
  assert.equal(image.source.data, 'QUJD');
});

test('image block honours the legacy `mime` key and defaults to png', async () => {
  const { backend, spawns } = makeBackend();
  await backend.prompt({ text: 'a', images: [{ data: 'QQ==', mime: 'image/webp' }, { data: 'Qg==' }] });
  const blocks = imageBlocks(spawns[0].child);
  assert.equal(blocks[0].source.media_type, 'image/webp');
  assert.equal(blocks[1].source.media_type, 'image/png', 'no mime anywhere still defaults');
});

test('a data URL is stripped and its mimeType still wins', async () => {
  const { backend, spawns } = makeBackend();
  await backend.prompt({ text: 'a', images: [{ data: 'data:image/jpeg;base64,QUJD', mimeType: 'image/jpeg' }] });
  const [image] = imageBlocks(spawns[0].child);
  assert.equal(image.source.data, 'QUJD');
  assert.equal(image.source.media_type, 'image/jpeg');
});

// ---------------------------------------------------------------------------
// Tool restriction. `--tools ""` disables only the BUILT-IN set: measured live
// on claude 2.1.219, a probe with `--tools ""` plus an MCP config still had
// mcp__pi__memory_write / create_task / settings_set, and WITHOUT
// --strict-mcp-config the CLI also merged the user's account-level connectors
// (~20 mcp__claude_ai_Canva__* tools, including edit-design). So "no tools"
// takes all three of: --tools "", --strict-mcp-config, and no mcpConfigPath.
// ---------------------------------------------------------------------------

test('restrictTools "none" disables built-ins AND pins mcp config to the flags', async () => {
  const { backend, spawns } = makeBackend({ restrictTools: 'none' });
  await backend.getOrCreateSession();
  const a = spawns[0].args;
  assert.equal(a[a.indexOf('--tools') + 1], '', '--tools with an empty value disables the built-in set');
  assert.ok(a.includes('--strict-mcp-config'), 'without this the user account connectors merge in');
});

test('restrictTools "none" with an mcpConfigPath throws at construction', () => {
  assert.throws(
    () => createClaudeBackend({ cwd: 'C:/ws', restrictTools: 'none', mcpConfigPath: 'C:/mcp.json' }),
    /restrictTools/,
    'the combination under-restricts silently, so it must fail fast rather than lie',
  );
});

test('restrictTools accepts an explicit allow-list', async () => {
  const { backend, spawns } = makeBackend({ restrictTools: ['Read', 'Grep', 'Glob'] });
  await backend.getOrCreateSession();
  const a = spawns[0].args;
  assert.equal(a[a.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.ok(a.includes('--strict-mcp-config'));
});

test('no restrictTools leaves every existing caller byte-identical', async () => {
  const { backend, spawns } = makeBackend();
  await backend.getOrCreateSession();
  assert.deepEqual(spawns[0].args, [
    '--print',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-mode', 'bypassPermissions',
    '--add-dir', 'C:/ws',
  ]);
});

// ---------------------------------------------------------------------------
// Statelessness. buildArgs pushes --resume once a session_id is captured, which
// happens on the first turn, so a long-lived one-shot reader accumulates every
// frame it has ever seen. The CLI also writes each session transcript (image
// blocks included, as base64) under ~/.claude/projects/, which caller-side
// dispose does NOT prevent -- only --no-session-persistence does.
// ---------------------------------------------------------------------------

test('stateless never resumes, never announces a session id, and respawns fresh', async () => {
  const { backend, spawns, onSessionId } = makeBackend({ stateless: true });
  await backend.prompt({ text: 'first' });
  assert.ok(spawns[0].args.includes('--no-session-persistence'));

  spawns[0].child.feedLine(initLine());
  spawns[0].child.feedLine(resultLine('done'));
  assert.deepEqual(onSessionId, [], 'a stateless reader has no session to announce');

  await backend.prompt({ text: 'second' });
  assert.equal(spawns.length, 2, 'the turn ended with the child gone, so a fresh one spawns');
  assert.ok(!spawns[1].args.includes('--resume'), 'the second call must not inherit the first frame');
});

test('stateless still delivers the turn text', async () => {
  const { backend, spawns } = makeBackend({ stateless: true });
  const seen = [];
  backend.subscribe((e) => seen.push(e));
  await backend.prompt({ text: 'read this screen' });
  spawns[0].child.feedLine(initLine());
  spawns[0].child.feedLine(resultLine('a login form'));
  const end = seen.find((e) => e.type === 'turn_end');
  assert.equal(end.text, 'a login form');
});

// ---------------------------------------------------------------------------
// Statelessness has to be a GUARANTEE, not a default. `--no-session-persistence`
// and the dropped session_id capture are worthless if a caller can hand in a
// sessionId or call resume(): buildArgs would push --resume anyway and the
// reader would carry the previous frame after all. Fail fast, the same way
// restrictTools + mcpConfigPath does.
// ---------------------------------------------------------------------------

test('stateless with a supplied sessionId throws rather than resuming', () => {
  assert.throws(
    () => createClaudeBackend({ cwd: 'C:/ws', stateless: true, sessionId: 'sid-1' }),
    /stateless/,
  );
});

test('stateless refuses resume() instead of silently becoming stateful', async () => {
  const { backend, spawns } = makeBackend({ stateless: true });
  await assert.rejects(() => backend.resume('sid-2'), /stateless/);
  await backend.prompt({ text: 'a' });
  assert.ok(!spawns[0].args.includes('--resume'));
});

// ---------------------------------------------------------------------------
// A killed child must not reach back into the next one. `child`, the stdout
// buffer and the stderr buffer were all single closure variables shared across
// every spawn, so a child killed at time T could still null the LIVE child's
// handle and push trailing bytes into its line framing. That race predates
// stateless mode, but stateless makes kill-then-respawn happen on EVERY turn
// instead of only when a user aborts.
// ---------------------------------------------------------------------------

test('a superseded child exiting late does not orphan the live one', async () => {
  const { backend, spawns } = makeBackend();
  await backend.prompt({ text: 'a' });
  const first = spawns[0].child;
  backend.abort();                       // kills A; the real OS exit lands later
  await backend.prompt({ text: 'b' });   // B is now the live child
  assert.equal(spawns.length, 2);

  first.emit('exit', 0);                 // A's exit finally arrives

  await backend.dispose();
  assert.equal(spawns[1].child.killed, true, 'dispose must still reach the live child B');
});

test('trailing stdout from a dead child cannot corrupt the next turn', async () => {
  const { backend, spawns } = makeBackend();
  const seen = [];
  backend.subscribe((e) => seen.push(e));
  await backend.prompt({ text: 'a' });
  const first = spawns[0].child;
  backend.abort();

  await backend.prompt({ text: 'b' });
  // A dribbles out an UNTERMINATED fragment after B is live. Sharing one buffer
  // leaves it sitting there to prefix B's next line, so B's result never parses
  // and the turn simply never ends -- silently, because handleLine swallows a
  // JSON error by design.
  first.feedRaw('{"type":"result","subty');
  spawns[1].child.feedLine(resultLine('B answered'));

  const ends = seen.filter((e) => e.type === 'turn_end');
  assert.equal(ends.length, 1, 'exactly one turn ended -- A\'s fragment must not merge into B');
  assert.equal(ends[0].text, 'B answered');
});
