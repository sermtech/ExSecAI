// ATDD: headless one-shot agent turn used by Space widget generation. Verifies
// backend selection (Pi vs Claude Code), model passthrough, final-text capture,
// error + timeout. Uses the AgentBackend fake as an injected backend factory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { makeRunAgentTurn } from '../scripts/dashboard/server/lib/run-agent-turn.js';

// A factory matching defaultBackendFactory(workspace, chat, ctx) that records
// its calls and returns a scripted fake backend.
function capturingFactory(script) {
  const calls = [];
  const factory = (workspace, chat, ctx) => {
    calls.push({ workspace, chat, ctx });
    return makeFakeBackend({ name: chat.backend === 'claude-code' ? 'claude-code' : 'pi', script });
  };
  factory.calls = calls;
  return factory;
}

test('runAgentTurn returns the final turn_end text', async () => {
  const factory = capturingFactory((input) => [{ type: 'turn_end', text: 'RESULT for ' + input.text }]);
  const run = makeRunAgentTurn({ backendFactory: factory });
  const out = await run({ workspaceDir: '/ws', prompt: 'hello', model: null, agent: 'pi' });
  assert.equal(out, 'RESULT for hello');
});

test('runAgentTurn selects Pi by default and Claude Code when agent is claude/claude-code', async () => {
  const factory = capturingFactory(() => [{ type: 'turn_end', text: 'ok' }]);
  const run = makeRunAgentTurn({ backendFactory: factory });
  await run({ workspaceDir: '/ws', prompt: 'p', agent: null });
  await run({ workspaceDir: '/ws', prompt: 'p', agent: 'claude-code' });
  await run({ workspaceDir: '/ws', prompt: 'p', agent: 'claude' });
  assert.equal(factory.calls[0].chat.backend, 'pi');
  assert.equal(factory.calls[1].chat.backend, 'claude-code');
  assert.equal(factory.calls[2].chat.backend, 'claude-code');
});

test('runAgentTurn passes any model and the workspace dir into the factory', async () => {
  const factory = capturingFactory(() => [{ type: 'turn_end', text: 'ok' }]);
  const run = makeRunAgentTurn({ backendFactory: factory });
  await run({ workspaceDir: '/ws/x', prompt: 'p', model: 'claude-opus-4-8', agent: 'claude-code' });
  assert.equal(factory.calls[0].chat.model, 'claude-opus-4-8');
  assert.equal(factory.calls[0].workspace.directory, '/ws/x');
});

test('runAgentTurn accumulates text_delta when turn_end carries no text', async () => {
  const factory = capturingFactory(() => [
    { type: 'text_delta', delta: 'AB' }, { type: 'text_delta', delta: 'CD' }, { type: 'turn_end', text: '' },
  ]);
  const run = makeRunAgentTurn({ backendFactory: factory });
  assert.equal(await run({ workspaceDir: '/ws', prompt: 'p' }), 'ABCD');
});

test('runAgentTurn rejects on an error event', async () => {
  const factory = capturingFactory(() => [{ type: 'error', error: 'boom' }]);
  const run = makeRunAgentTurn({ backendFactory: factory });
  await assert.rejects(run({ workspaceDir: '/ws', prompt: 'p' }), /boom/);
});

test('runAgentTurn times out when the backend never ends the turn', async () => {
  const factory = () => makeFakeBackend({ script: () => [] });
  const run = makeRunAgentTurn({ backendFactory: factory, timeoutMs: 50 });
  await assert.rejects(run({ workspaceDir: '/ws', prompt: 'p' }), /tim(e|ed) out/i);
});
