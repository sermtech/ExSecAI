/**
 * Integration: the REAL WorkspaceAgentManager + REAL createClaudeBackend (fake
 * spawn), proving that after a rewind the post-rewind Claude turn spawns a FRESH
 * session (no --resume of the old session) SEEDED with the truncated transcript
 * via --append-system-prompt-file whose content excludes the dropped tail.
 *
 * This is the seam the live smoke exercises; done in-process with a fake claude
 * child so it is deterministic and needs no dashboard.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'node:events';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { createClaudeBackend } from '../scripts/dashboard/server/lib/backends/claude-backend.js';
import { buildAgentTranscript } from '../scripts/dashboard/server/lib/agent-store.js';

function tmpWs() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ws-claude-int-')); }

/** A fake claude child that emits init (session_id) + a result on each prompt. */
function makeFakeChild(sid) {
  const child = new EventEmitter();
  child.pid = 1234;
  child.stdinWrites = [];
  child.stdin = { write: (s) => { child.stdinWrites.push(s); return true; }, on() {}, end() {} };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.emit('exit', null, 'SIGTERM'); return true; };
  child._sid = sid;
  return child;
}

test('post-rewind claude turn spawns FRESH (no --resume) + append-file excludes the dropped tail', async () => {
  const dir = tmpWs();
  const spawns = [];
  // Real createClaudeBackend, but with an injected spawn that records args and
  // drives the stream-json protocol (init -> result) so turns complete.
  const backendFactory = (workspace, chat, ctx) => {
    const sid = `sid-${spawns.length}`;
    return createClaudeBackend({
      cwd: workspace.directory,
      projectRoot: ctx.projectRoot,
      model: chat.model || null,
      sessionId: chat.claudeSessionId || null,
      mcpConfigPath: ctx.mcpConfigPath || null,
      appendSystemPromptFile: ctx.appendSystemPromptFile || null,
      onSessionId: ctx.onSessionId,
      spawnImpl: (_cmd, args) => {
        const child = makeFakeChild(sid);
        const rec = { args, child, sid };
        spawns.push(rec);
        // Emit init on spawn so the session id is captured (mirrors live claude).
        queueMicrotask(() => child.stdout.emit('data', Buffer.from(
          JSON.stringify({ type: 'system', subtype: 'init', session_id: sid }) + '\n')));
        return child;
      },
      killImpl: (c) => c.kill(),
    });
  };
  const wsManager = { get: (id) => ({ id, directory: dir }) };
  const threadManager = { async delegate() { return { id: 't' }; } };
  const memorySearch = async () => [];
  const mcpConfigBuilder = async () => 'C:/fake-mcp.json';
  const mgr = new WorkspaceAgentManager({ backendFactory, wsManager, threadManager, memorySearch, mcpConfigBuilder, projectRoot: dir });

  const { id: chatId } = await mgr.createChat('ws1', { backend: 'claude-code' });
  await mgr.getOrCreateAgent('ws1', chatId);
  const completeTurn = () => {
    // The latest spawned child completes its in-flight turn.
    const child = spawns[spawns.length - 1].child;
    child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: child._sid, total_cost_usd: 0 }) + '\n'));
  };

  await mgr.prompt('ws1', chatId, { text: 'remember mango', messageId: 'am-1' });
  completeTurn();
  await mgr.prompt('ws1', chatId, { text: 'remember 7788', messageId: 'am-2' });
  completeTurn();
  // wait a tick so onSessionId (queueMicrotask init) persists before rewind
  await new Promise(r => setTimeout(r, 10));

  const spawnsBefore = spawns.length;
  await mgr.rewind('ws1', chatId, 'am-2');

  // A NEW spawn happened for the rebuilt (post-rewind) session.
  assert.ok(spawns.length > spawnsBefore, 'a fresh child spawned on rewind');
  const fresh = spawns[spawns.length - 1].args;
  assert.ok(!fresh.includes('--resume'), 'the post-rewind spawn does NOT --resume the old session');
  assert.ok(fresh.includes('--append-system-prompt-file'), 'the post-rewind spawn seeds via append-file');

  // The append-file content is the TRUNCATED transcript: mango kept, 7788 dropped.
  const seedPath = fresh[fresh.indexOf('--append-system-prompt-file') + 1];
  const seed = fs.readFileSync(seedPath, 'utf8');
  assert.match(seed, /remember mango/, 'kept turn seeded');
  assert.ok(!/7788/.test(seed), 'the dropped tail is NOT in the seed');

  // And the live transcript is truncated to the kept turn only.
  const t = buildAgentTranscript(dir, chatId).map(m => m.content);
  assert.deepEqual(t.filter(c => /remember/.test(c)), ['remember mango']);
});
