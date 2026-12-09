import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';

// getMessageHistory()/appendToHistory() resume from + persist to a chatStore
// (CHAT-SESSIONS/) rooted at projectRoot. A literal path like "/fake/root"
// resolves to a REAL shared directory (C:\fake\root on Windows), so successive
// test runs -- and any other test using the same literal -- accumulate chats
// there and leak state into "starts empty"/"isolates instances" assertions
// (observed: 14 "hello" messages piling up). Each test that touches history
// gets its own fresh temp root so the chatStore is empty and isolated.
function freshRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'csm-root-'));
}

describe('ChatSessionManager', () => {
  it('can be instantiated', () => {
    const root = freshRoot();
    const mgr = new ChatSessionManager(root);
    assert.ok(mgr);
    assert.equal(mgr.projectRoot, root);
  });

  it('starts with empty message history', () => {
    const mgr = new ChatSessionManager(freshRoot());
    assert.deepEqual(mgr.getMessageHistory(), []);
  });

  it('isolates message history between instances', () => {
    const mgr1 = new ChatSessionManager(freshRoot());
    const mgr2 = new ChatSessionManager(freshRoot());
    mgr1.appendToHistory({ role: 'user', content: 'hello' });
    assert.equal(mgr1.getMessageHistory().length, 1);
    assert.equal(mgr2.getMessageHistory().length, 0);
  });

  it('has no session initially', () => {
    const mgr = new ChatSessionManager(freshRoot());
    assert.equal(mgr.getSession(), null);
  });

  it('tracks stream text independently', () => {
    const mgr1 = new ChatSessionManager(freshRoot());
    const mgr2 = new ChatSessionManager(freshRoot());
    mgr1.setCurrentStreamText('streaming...');
    assert.equal(mgr1.getCurrentStreamText(), 'streaming...');
    assert.equal(mgr2.getCurrentStreamText(), '');
  });

  // seedPiTranscript is the workspace-agent seam: the agent-store is the source
  // of truth there, so the Pi lane must be seeded with an externally-owned
  // transcript and NOT clobbered by the chatStore resume.
  it('seedPiTranscript seeds the pi lane history (returned by getMessageHistory) without a chatStore resume', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-seed-'));
    const mgr = new ChatSessionManager(dir);
    const transcript = [
      { role: 'user', content: 'prior-q' },
      { role: 'assistant', content: 'prior-a' },
    ];
    mgr.seedPiTranscript(transcript);
    assert.deepEqual(mgr.getMessageHistory(), transcript);
    // The seed must bypass chatStore -- no CHAT-SESSIONS chat should be created.
    assert.equal(fs.existsSync(path.join(dir, 'CHAT-SESSIONS')), false,
      'seedPiTranscript must not trigger a chatStore resume/create');
  });

  it('appendToHistory on a seeded (external) pi lane appends without writing chatStore', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-ext-'));
    const mgr = new ChatSessionManager(dir);
    mgr.seedPiTranscript([{ role: 'user', content: 'q' }]);
    // An external lane has no chatStore id -- this must not throw a saveChat(null).
    assert.doesNotThrow(() => mgr.appendToHistory({ role: 'assistant', content: 'a' }));
    assert.equal(fs.existsSync(path.join(dir, 'CHAT-SESSIONS')), false,
      'an external lane must not persist to chatStore');
    assert.deepEqual(mgr.getMessageHistory().map((m) => m.content), ['q', 'a']);
  });

  it('resetSession clears the external flag so chatStore persistence resumes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-ext-'));
    const mgr = new ChatSessionManager(dir);
    mgr.seedPiTranscript([{ role: 'user', content: 'q' }]);
    await mgr.resetSession();
    assert.equal(mgr._lanes.pi.external, false, 'reset re-owns the lane via chatStore');
    mgr.appendToHistory({ role: 'user', content: 'after-reset' });
    assert.equal(fs.existsSync(path.join(dir, 'CHAT-SESSIONS')), true,
      'persistence resumes once the lane is chatStore-owned again');
  });
});

// reloadModel is the chat model-picker seam. Regression (2026-07-20): picking a
// model "didn't stick" -- the override was persisted only AFTER a _modelChanged
// early-return, so a pick (or reset-to-null) that resolved to the model the
// session already ran never got written; and an unknown spec silently fell
// through to the default and looked "unchanged". These lock the fix.
describe('ChatSessionManager.reloadModel persistence', () => {
  // A manager with a fake live session + stubbed resolution/persist, so we test
  // the reloadModel control flow in isolation (no SDK infra / real registry).
  function stubbedManager({ current, resolves, registryFinds, session = true }) {
    const mgr = new ChatSessionManager(freshRoot());
    const persisted = [];
    const setModelCalls = [];
    mgr._persistChatModelOverride = (spec) => persisted.push(spec);
    // `session: false` is the state the picker is USED in most often: no turn has
    // been sent yet, or new_session/open_chat/rewind just tore the lane down.
    mgr._agentSession = session ? {
      isStreaming: false,
      model: current, // { provider, id }
      setModel: async (m) => { setModelCalls.push(m); },
    } : null;
    // resolveDefaultModel result: what the spec/default resolves TO.
    mgr._resolveCurrentModel = async () => ({
      model: resolves,
      provider: resolves.provider,
      modelId: resolves.id,
      // parseModelSpec(spec, registry) -> registry.find(provider, id)
      modelRegistry: { find: (p, id) => (registryFinds(p, id) ? { provider: p, id } : null) },
    });
    return { mgr, persisted, setModelCalls };
  }

  it('persists the override when the pick resolves to the SAME model the session runs (sticks)', async () => {
    const m = { provider: 'pi', id: 'big-pickle' };
    const { mgr, persisted, setModelCalls } = stubbedManager({
      current: m, resolves: m, registryFinds: () => true,
    });
    const res = await mgr.reloadModel('pi/big-pickle');
    assert.equal(res.changed, false); // model unchanged...
    assert.deepEqual(persisted, ['pi/big-pickle']); // ...but the pin IS written
    assert.equal(setModelCalls.length, 0);
  });

  it('persists null (clears the pin) on reset-to-default even when unchanged', async () => {
    const m = { provider: 'pi', id: 'big-pickle' };
    const { mgr, persisted } = stubbedManager({
      current: m, resolves: m, registryFinds: () => true,
    });
    await mgr.reloadModel(null); // "reset to default", default == current
    assert.deepEqual(persisted, [null]); // the stale pin is cleared
  });

  it('switches AND persists when the pick resolves to a DIFFERENT model', async () => {
    const { mgr, persisted, setModelCalls } = stubbedManager({
      current: { provider: 'pi', id: 'big-pickle' },
      resolves: { provider: 'pi', id: 'other' },
      registryFinds: () => true,
    });
    const res = await mgr.reloadModel('pi/other');
    assert.equal(res.changed, true);
    assert.deepEqual(persisted, ['pi/other']);
    assert.equal(setModelCalls.length, 1);
  });

  // Regression (2026-08-03): reset-to-default was REFUSED when no session was
  // live, and refused BEFORE the persist, so the stale pin survived on disk --
  // and the next connect handed it straight back to the client in chat_history.
  // That is the state the picker is used in most: before the first message of a
  // session, and immediately after New Session.
  it('clears the pin on reset-to-default when NO session is live', async () => {
    const m = { provider: 'pi', id: 'big-pickle' };
    const { mgr, persisted } = stubbedManager({
      current: m, resolves: m, registryFinds: () => true, session: false,
    });
    const res = await mgr.reloadModel(null);
    assert.equal(res.error, undefined, 'a reset with no session is not an error');
    assert.deepEqual(persisted, [null]);
  });

  it('still persists an explicit pick when no session is live', async () => {
    const { mgr, persisted } = stubbedManager({
      current: { provider: 'pi', id: 'big-pickle' },
      resolves: { provider: 'pi', id: 'other' },
      registryFinds: () => true,
      session: false,
    });
    const res = await mgr.reloadModel('pi/other');
    assert.equal(res.pending, true);
    assert.deepEqual(persisted, ['pi/other']);
  });

  it('still refuses an unknown spec when no session is live', async () => {
    const m = { provider: 'pi', id: 'big-pickle' };
    const { mgr, persisted } = stubbedManager({
      current: m, resolves: m, registryFinds: () => false, session: false,
    });
    const res = await mgr.reloadModel('bogus/model');
    assert.match(res.error || '', /not found in registry/);
    assert.deepEqual(persisted, []);
  });

  // A QUEUED reset has to survive being queued. `_pendingModelSpec` used null for
  // two different things -- "nothing queued" (its initial value) and "a reset is
  // queued" -- and both consumers tested truthiness, so a reset parked during a
  // streaming turn was dropped on the way out. Disk and the picker both said
  // Default while the live session kept answering on the old pinned model, which
  // is the same lie the original bug told, one layer down.
  it('applies a queued RESET once the turn ends, not just an explicit pick', async () => {
    const pinned = { provider: 'llama-swap', id: 'ornith' };
    const fallback = { provider: 'zen_bridge', id: 'big-pickle' };
    const { mgr, persisted, setModelCalls } = stubbedManager({
      current: pinned, resolves: fallback, registryFinds: () => true,
    });
    mgr._agentSession.isStreaming = true;

    const res = await mgr.reloadModel(null);
    assert.equal(res.pending, true, 'a reset mid-turn is queued, not refused');
    assert.deepEqual(persisted, [null]);

    mgr._agentSession.isStreaming = false;   // the turn finishes
    await mgr._applyPendingModel();

    assert.equal(setModelCalls.length, 1,
      'the queued reset must actually reach the live session');
    assert.deepEqual(setModelCalls[0], fallback);
  });

  it('a queued explicit pick still applies (the sentinel change must not break it)', async () => {
    const current = { provider: 'pi', id: 'big-pickle' };
    const picked = { provider: 'pi', id: 'other' };
    const { mgr, setModelCalls } = stubbedManager({
      current, resolves: picked, registryFinds: () => true,
    });
    mgr._agentSession.isStreaming = true;
    await mgr.reloadModel('pi/other');

    mgr._agentSession.isStreaming = false;
    await mgr._applyPendingModel();

    assert.deepEqual(setModelCalls, [picked]);
  });

  it('drains nothing when no model change was ever queued', async () => {
    const current = { provider: 'pi', id: 'big-pickle' };
    const { mgr, setModelCalls, persisted } = stubbedManager({
      current, resolves: current, registryFinds: () => true,
    });
    await mgr._applyPendingModel();

    assert.deepEqual(setModelCalls, [], 'an empty queue must not touch the session');
    assert.deepEqual(persisted, [], 'nor write an override nobody asked for');
  });

  it('errors and does NOT persist for an explicit spec not in the registry', async () => {
    const m = { provider: 'pi', id: 'big-pickle' };
    // Spec falls through to the default (resolves to current), but the registry
    // does NOT contain the requested spec -> must error, not silently persist.
    const { mgr, persisted, setModelCalls } = stubbedManager({
      current: m, resolves: m, registryFinds: () => false,
    });
    const res = await mgr.reloadModel('bogus/model');
    assert.match(res.error || '', /not found in registry/);
    assert.deepEqual(persisted, []);
    assert.equal(setModelCalls.length, 0);
  });
});
