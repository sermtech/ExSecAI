/**
 * Changing the chat model from inside the turn that is asking for it.
 *
 * Observed live on 2026-08-03: asked to switch the Pi chat model, the agent called
 * `settings_set` twice, both refused, and it fell back to editing
 * CONFIG/advanced-settings.json by hand -- which writes the value but does not reach
 * the running session. The refusal is `agent-chat.js:436`, "Cannot change model while
 * streaming", and the agent is ALWAYS streaming when it calls a tool, because the tool
 * call is part of the turn. So the one caller that most wants this could never use it.
 *
 * `reloadModel` already had the shape of the answer for a DIFFERENT case: with no live
 * session it validates, persists, parks the spec in `_pendingModelSpec` and reports
 * `{changed:true, pending:true}`. The streaming case now does the same.
 *
 * The second half matters as much as the first: `_pendingModelSpec` was drained ONLY at
 * `agent-chat.js:165`, inside session CREATION, and `getOrCreateSession` returns a
 * cached session before ever reaching it. A queue nothing drains is worse than a
 * refusal, because the refusal at least tells the truth.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';

/** A manager with the model-resolution seam stubbed, so no registry or SDK is needed. */
function managerWith({ isStreaming }) {
  const mgr = new ChatSessionManager('E:/PROJECTS/exsecai');
  const persisted = [];
  const setModelCalls = [];
  mgr._agentSession = {
    isStreaming,
    setModel: async (m) => { setModelCalls.push(m); },
  };
  mgr._resolveCurrentModel = async () => ({
    model: { id: 'big-pickle' },
    provider: 'zen_bridge',
    modelId: 'big-pickle',
    // parseModelSpec calls registry.find(provider, modelId) -- a plain object is not a
    // registry, and a fake that does not honour that contract fails for the wrong reason.
    modelRegistry: { find: (p, id) => (p === 'zen_bridge' && id === 'big-pickle' ? { id } : null) },
  });
  mgr._persistChatModelOverride = (spec) => persisted.push(spec);
  mgr._modelChanged = () => true;
  return { mgr, persisted, setModelCalls };
}

describe('reloadModel while a turn is streaming', () => {
  test('QUEUES the change instead of refusing it', async () => {
    const { mgr, persisted } = managerWith({ isStreaming: true });
    const out = await mgr.reloadModel('zen_bridge/big-pickle');
    assert.equal(out.changed, true, 'a queued change is a change');
    assert.equal(out.pending, true, 'and it must say it has not landed yet');
    assert.equal(mgr._pendingModelSpec, 'zen_bridge/big-pickle');
    assert.deepEqual(persisted, ['zen_bridge/big-pickle'], 'persisted now, applied later');
  });

  test('still refuses a model that is not in the registry, rather than queueing junk', async () => {
    const { mgr, persisted } = managerWith({ isStreaming: true });
    mgr._resolveCurrentModel = async () => ({
      model: null, provider: 'zen_bridge', modelId: 'nope', modelRegistry: { find: () => null },
    });
    const out = await mgr.reloadModel('zen_bridge/nope');
    assert.equal(out.changed, false);
    assert.match(out.error, /not found in registry/);
    // undefined, not null: null is a REAL queued value here (a reset to default),
    // and while the two shared a sentinel every queued reset was silently dropped.
    assert.equal(mgr._pendingModelSpec, undefined, 'nothing queued');
    assert.deepEqual(persisted, [], 'nothing persisted');
  });

  test('applies immediately when nothing is streaming -- the queue is only for the busy case', async () => {
    const { mgr, setModelCalls } = managerWith({ isStreaming: false });
    const out = await mgr.reloadModel('zen_bridge/big-pickle');
    assert.equal(out.changed, true);
    assert.notEqual(out.pending, true);
    assert.equal(setModelCalls.length, 1, 'the live session was actually swapped');
  });
});

describe('draining the queue', () => {
  test('the next prompt applies a spec queued during the previous turn', async () => {
    // Every prompt goes through getOrCreateSession, which returned the cached session
    // without ever looking at _pendingModelSpec.
    const { mgr, setModelCalls } = managerWith({ isStreaming: false });
    mgr._pendingModelSpec = 'zen_bridge/big-pickle';
    await mgr.getOrCreateSession();
    assert.equal(mgr._pendingModelSpec, undefined, 'the queue is emptied');
    assert.equal(setModelCalls.length, 1, 'and the model actually swapped');
  });

  test('leaves the spec queued while the session is still streaming', async () => {
    const { mgr, setModelCalls } = managerWith({ isStreaming: true });
    mgr._pendingModelSpec = 'zen_bridge/big-pickle';
    await mgr.getOrCreateSession();
    assert.equal(mgr._pendingModelSpec, 'zen_bridge/big-pickle', 'still queued for later');
    assert.equal(setModelCalls.length, 0);
  });

  test('does nothing at all when no spec is queued', async () => {
    const { mgr, setModelCalls, persisted } = managerWith({ isStreaming: false });
    await mgr.getOrCreateSession();
    assert.equal(setModelCalls.length, 0);
    assert.deepEqual(persisted, []);
  });
});
