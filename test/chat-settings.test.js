/**
 * `chat-settings.js` -- the ONE validated definition of "change a chat setting",
 * shared by the REST endpoint and therefore by every agent that can make an HTTP call.
 *
 * The re-cut: `settings_set` first shipped holding the in-process
 * `ChatSessionManager`, which made it Pi-lane-only -- the Claude lane's tools come from
 * the MCP server, a separate process with no handle on that singleton. Memory does not
 * have this problem because its work is self-contained (LanceDB + files), so MCP can
 * carry it; switching a backend is not self-contained. The layer every harness shares
 * is HTTP, which is exactly what the agent reached for on its own with curl. Its
 * instinct was right; the API simply had no correct endpoint.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAT_SETTING_KEYS, validateChatSetting, applyChatSetting,
} from '../scripts/dashboard/server/lib/chat-settings.js';

function fakeManagerModule() {
  const calls = [];
  return {
    calls,
    setBackend: async (root, name) => { calls.push(['setBackend', root, name]); return { backend: name }; },
    setClaudeModel: async (root, spec) => { calls.push(['setClaudeModel', root, spec]); return { model: spec }; },
  };
}

test('advertises exactly the keys it can apply', () => {
  assert.deepEqual([...CHAT_SETTING_KEYS].sort(),
    ['chat_backend', 'chat_claude_model', 'chat_model_override']);
});

test('rejects the value from the 2026-08-02 incident, naming the legal ones', () => {
  const err = validateChatSetting('chat_backend', 'claude');
  assert.ok(err);
  assert.match(err, /claude-code/);
  assert.match(err, /\bpi\b/);
});

test('accepts both legal backends and a string-or-null model', () => {
  assert.equal(validateChatSetting('chat_backend', 'pi'), null);
  assert.equal(validateChatSetting('chat_backend', 'claude-code'), null);
  assert.equal(validateChatSetting('chat_claude_model', 'sonnet'), null);
  assert.equal(validateChatSetting('chat_claude_model', null), null);
  assert.match(validateChatSetting('chat_claude_model', 7) || '', /string or null/i);
});

test('rejects an unknown key and lists the settable ones', () => {
  const err = validateChatSetting('chat_backendd', 'pi');
  assert.match(err, /chat_backendd/);
  assert.match(err, /chat_backend/);
});

test('applying a backend goes through setBackend, never a file write', async () => {
  const mod = fakeManagerModule();
  const out = await applyChatSetting('/root', 'chat_backend', 'claude-code', { manager: mod });
  assert.deepEqual(mod.calls, [['setBackend', '/root', 'claude-code']]);
  assert.deepEqual(out, { backend: 'claude-code' });
});

test('applying a model goes through setClaudeModel', async () => {
  const mod = fakeManagerModule();
  await applyChatSetting('/root', 'chat_claude_model', null, { manager: mod });
  assert.deepEqual(mod.calls, [['setClaudeModel', '/root', null]]);
});

test('apply refuses an invalid value even if a caller skipped validate', async () => {
  // Validation lives in one place, but apply is not allowed to trust its caller: the
  // endpoint and any future in-process caller must not be able to diverge.
  const mod = fakeManagerModule();
  await assert.rejects(
    () => applyChatSetting('/root', 'chat_backend', 'claude', { manager: mod }),
    /claude-code/,
  );
  assert.deepEqual(mod.calls, []);
});

/**
 * chat_model_override -- the PI lane's model, added after a live test on the owner's
 * own dashboard failed in the way this tool was built to prevent.
 *
 * Asked to switch the chat model to Big Pickle (backend `pi`), the agent reached for
 * settings_set, found only `chat_backend` and `chat_claude_model` on offer, wrote the
 * Pi model id into the CLAUDE lane's key, and reported success. Nothing changed. My own
 * comment warned that advertising a key with no applier teaches the agent the tool is
 * unreliable; OMITTING a key the user will obviously ask for is worse, because the tool
 * then steers a confident wrong write instead of letting the agent find the API.
 *
 * The applier is `reloadModel`, which is what the chat model picker and the
 * `reload_model` WS verb already use (chat-selection.js:7). It validates the spec
 * against the model registry and persists via _persistChatModelOverride -- so unlike
 * chat_claude_model, a nonsense value is rejected rather than stored.
 */
describe('chat_model_override', () => {
  const managerWith = (reload) => ({
    setBackend: async () => ({}),
    setClaudeModel: async () => ({}),
    reloadModel: reload,
  });

  test('is offered alongside the other two keys', () => {
    assert.ok(CHAT_SETTING_KEYS.includes('chat_model_override'));
  });

  test('takes a string or null, and nothing else', () => {
    assert.equal(validateChatSetting('chat_model_override', 'zen_bridge/big-pickle'), null);
    assert.equal(validateChatSetting('chat_model_override', null), null);
    assert.match(validateChatSetting('chat_model_override', 7) || '', /string or null/i);
  });

  test('applies through reloadModel -- the picker\'s own path, not a settings write', () => {
    const calls = [];
    const mgr = managerWith(async (spec) => { calls.push(spec); return { changed: true, provider: 'zen_bridge' }; });
    return applyChatSetting('/root', 'chat_model_override', 'zen_bridge/big-pickle', { manager: mgr })
      .then(() => assert.deepEqual(calls, ['zen_bridge/big-pickle']));
  });

  test('a refused reload is a FAILURE, never a silent success', async () => {
    // reloadModel returns {changed:false, error} for an unknown model or a missing
    // session rather than throwing. Passing that through as "applied" would reproduce
    // the exact false-success this tool exists to stop.
    const mgr = managerWith(async () => ({ changed: false, error: 'Model "nope" not found in registry' }));
    await assert.rejects(
      () => applyChatSetting('/root', 'chat_model_override', 'nope', { manager: mgr }),
      /not found in registry/,
    );
  });

  test('changed:false with NO error is SUCCESS -- it persisted, nothing to reload', async () => {
    // reloadModel persists the override BEFORE its unchanged early-return
    // (agent-chat.js:453-455, deliberately, with its own comment), then returns a bare
    // `{changed:false}` when the live session already runs that model. Treating every
    // changed:false as a failure reported a 500 for a change that HAD been written --
    // observed live on 2026-08-03, and the exact mirror of the false-success this
    // module exists to stop.
    const mgr = managerWith(async () => ({ changed: false }));
    const out = await applyChatSetting('/root', 'chat_model_override', 'x/y', { manager: mgr });
    assert.equal(out.changed, false);
  });

  test('a reload with no active session also fails loudly', async () => {
    const mgr = managerWith(async () => ({ changed: false, error: 'No active session' }));
    await assert.rejects(
      () => applyChatSetting('/root', 'chat_model_override', 'x/y', { manager: mgr }),
      /No active session/,
    );
  });
});
