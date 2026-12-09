/**
 * The workspace agent's vision guard.
 *
 * THE DEFECT THIS FIXES, which shipped and was live: `prompt()` forwarded
 * `images` straight to `entry.backend.prompt` with no guard of any kind, and
 * `pi-backend.js` declares `capabilities: { images: true }` -- a claim about the
 * TRANSPORT that says nothing about the model at the other end. So a text-only
 * pi model received a workspace screenshot, the Pi SDK stripped it, and the
 * agent answered as though nothing had been attached. Nothing anywhere said so.
 *
 * `routes/realtime/chat.js` had had a guard for exactly this since the Telegram
 * photo path; the workspace surface simply never got one.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { readAgentEvents } from '../scripts/dashboard/server/lib/agent-store.js';
import { WorkspaceBusyRegistry } from '../scripts/dashboard/server/lib/workspace-busy.js';
import { buildOnScreenBlock } from '../scripts/dashboard/server/lib/screen-attach.js';

/** The two real registry shapes, so the fixtures cannot drift from the real ones. */
const SEEING = { id: 'bartowski/Ornith-1.0-9B-Q5_K_L-vision', input: ['text', 'image'] };
const BLIND = { id: 'bartowski/Ornith-1.0-9B-Q5_K_L', input: ['text'] };

const IMAGE = { type: 'image', data: 'AAAA', mimeType: 'image/png' };

function tmpWs() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ws-vision-'));
}

function makeDeps(dir, { model = SEEING, backendName = 'pi', defaultModel = 'some/model' } = {}) {
  const backends = [];
  const backendFactory = () => {
    const b = makeFakeBackend({ name: backendName, script: (i) => [{ type: 'turn_end', text: `re:${i.text}` }, { type: 'agent_end' }] });
    backends.push(b);
    return b;
  };
  return {
    backendFactory,
    backends,
    wsManager: { get(id) { return { id, directory: dir }; } },
    projectRoot: dir,
    threadManager: { async delegate() { return { id: 'th-0' }; } },
    memorySearch: async () => [],
    // Injected so the guard never touches the real registry (which needs a
    // booted model catalog) or the real advanced-settings.json.
    resolveModel: () => model,
    readSettings: () => ({ default_model: defaultModel }),
  };
}

test('RED: a text-only model REFUSES a workspace image instead of dropping it', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir, { model: BLIND });
  const mgr = new WorkspaceAgentManager(deps);

  await assert.rejects(
    () => mgr.prompt('ws1', null, { text: 'what is this error?', images: [IMAGE] }),
    (err) => {
      // The message has to name the model, or the report is not fixable.
      assert.match(err.message, /cannot see images/i);
      assert.match(err.message, /some\/model/);
      return true;
    },
  );

  // The backend must not have been driven at all: an answer produced from a
  // silently-stripped image is worse than no answer, because it looks like one.
  const entry = await mgr.getOrCreateAgent('ws1');
  assert.equal(deps.backends[0].prompts.length, 0, 'the backend must not be prompted');

  // And the transcript must not claim a turn happened.
  const events = readAgentEvents(dir, entry.chatId);
  assert.equal(
    events.filter((e) => e.type === 'user_message').length, 0,
    'a refused turn must not persist a user_message',
  );
});

test('a vision-capable model receives the images, unchanged', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir, { model: SEEING });
  const mgr = new WorkspaceAgentManager(deps);

  await mgr.prompt('ws1', null, { text: 'what is this?', images: [IMAGE] });

  assert.equal(deps.backends[0].prompts.length, 1);
  assert.deepEqual(deps.backends[0].prompts[0].images, [IMAGE]);
});

test('claude-code is never refused, whatever the registry says', async () => {
  const dir = tmpWs();
  // resolveModel throws: for claude-code it must never be consulted, because
  // the CLI drives models that are not in our registry at all.
  const deps = makeDeps(dir, { backendName: 'claude-code' });
  deps.resolveModel = () => { throw new Error('resolveModel must not be called for claude-code'); };
  const mgr = new WorkspaceAgentManager(deps);

  await mgr.prompt('ws1', null, { text: 'look', images: [IMAGE] });
  assert.deepEqual(deps.backends[0].prompts[0].images, [IMAGE]);
});

test('a text turn on a blind model is completely unaffected', async () => {
  // The guard must be invisible when no image is attached -- which is most
  // turns, and every turn on a text-only model.
  const dir = tmpWs();
  const deps = makeDeps(dir, { model: BLIND });
  deps.resolveModel = () => { throw new Error('the model must not be resolved for a text-only turn'); };
  const mgr = new WorkspaceAgentManager(deps);

  await mgr.prompt('ws1', null, { text: 'hello' });

  assert.equal(deps.backends[0].prompts.length, 1);
  const entry = await mgr.getOrCreateAgent('ws1');
  const events = readAgentEvents(dir, entry.chatId);
  assert.ok(events.some((e) => e.type === 'user_message'), 'the ordinary path still persists the turn');
});

test('a refused turn releases the turn lock, so the workspace is not left busy', async () => {
  // _beginTurn runs before any await; a guard that threw without reaching
  // _endTurn would leave the workspace permanently marked busy, so a later
  // merge would wait for a turn that already failed.
  //
  // The registry has to be REAL and injected for this to mean anything. The
  // first version of this test used the default deps, where busyRegistry is
  // null and _beginTurn/_endTurn are near no-ops -- it passed with the
  // _endTurn deleted, i.e. it asserted nothing.
  const dir = tmpWs();
  const deps = makeDeps(dir, { model: BLIND });
  const busy = new WorkspaceBusyRegistry();
  const mgr = new WorkspaceAgentManager({ ...deps, busyRegistry: busy });

  await assert.rejects(() => mgr.prompt('ws1', null, { text: 'x', images: [IMAGE] }));

  assert.equal(busy.isTurnActive('ws1'), false, 'the refused turn must not leave the workspace busy');

  // And the next ordinary turn still goes through.
  await mgr.prompt('ws1', null, { text: 'plain text' });
  assert.equal(deps.backends[0].prompts.length, 1);
  assert.ok(deps.backends[0].prompts[0].text.endsWith('plain text'));
});

/**
 * The VISION STAGE on the workspace surface (Phase B).
 *
 * Before `screen_vision` existed, a blind workspace model could only be
 * refused: the guard stopped the silent drop but left the person with no way to
 * ask about a screenshot at all. A configured reader turns the frame into prose
 * the reasoning model CAN read.
 */
test('a configured vision stage reads the frame and the blind model gets PROSE', async () => {
    const dir = tmpWs();
    const deps = makeDeps(dir, { model: BLIND });
    deps.readSettings = () => ({
      default_model: 'some/model',
      screen_vision: { harness: 'pi', model: 'some/vision-model' },
    });
    deps.createVisionReader = () => ({
      async describe({ frames, question }) {
        assert.deepEqual(frames, [IMAGE]);
        assert.match(question, /what is this error/);
        return 'a TypeError at line 42 of server.js';
      },
      async dispose() {},
    });
    const mgr = new WorkspaceAgentManager(deps);

    await mgr.prompt('ws1', null, { text: 'what is this error?', images: [IMAGE] });

    const sent = deps.backends[0].prompts[0];
    assert.deepEqual(sent.images, [], 'the blind reasoner must NOT also receive pixels');
    assert.match(sent.text, /## On screen/);
    assert.match(sent.text, /TypeError at line 42/);
    assert.ok(
      sent.text.endsWith('what is this error?'),
      'the user question still comes last, after the injected block',
    );
  });

test('the description is persisted, so a wrong answer can be attributed', async () => {
    // The same reason Live Assist stores `onScreen` on the card: when the answer
    // is wrong, the only way to tell a bad READER from a bad REASONER is to have
    // kept what the reader said.
    const dir = tmpWs();
    const deps = makeDeps(dir, { model: BLIND });
    deps.readSettings = () => ({ default_model: 'some/model', screen_vision: { harness: 'pi', model: 'm' } });
    deps.createVisionReader = () => ({
      async describe() { return 'a login form with an empty password box'; },
      async dispose() {},
    });
    const mgr = new WorkspaceAgentManager(deps);

    await mgr.prompt('ws1', null, { text: 'help', images: [IMAGE] });

    const entry = await mgr.getOrCreateAgent('ws1');
    const events = readAgentEvents(dir, entry.chatId);
    const desc = events.find((e) => e.type === 'screen_description');
    assert.ok(desc, 'the reader output must be on disk');
    assert.equal(desc.text, 'a login form with an empty password box');
    // And the user_message stays the user's own words.
    assert.equal(events.find((e) => e.type === 'user_message').text, 'help');
  });

test('the On screen block has ONE definition, shared with Live Assist', () => {
    // Two hand-written copies of this heading is how one surface ends up
    // claiming the model saw the screen while the other says it was described.
    assert.match(buildOnScreenBlock('X'), /^## On screen/);
    assert.ok(buildOnScreenBlock('X').includes('X'));
    assert.equal(buildOnScreenBlock(''), '');
    assert.equal(buildOnScreenBlock(null), '');
});
