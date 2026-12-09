/**
 * The web chat's vision guard, driven through the REAL WebSocket handler.
 *
 * This path had NO test, which is how it shipped with a hole: the old inline
 * guard refused only when the registry lookup SUCCEEDED and reported a
 * text-only model. A model spec that failed to resolve fell straight through,
 * the Pi SDK stripped the image, and the agent answered about a picture nobody
 * had looked at. The guard now lives in `lib/screen-attach.js` and treats an
 * unresolvable spec as blind.
 *
 * The load-bearing assertion here is not the refusal -- it is the pair. A guard
 * that refuses everything would "fix" the silent drop by breaking the feature,
 * so the vision-capable case is driven against the REAL model registry.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { initModelCatalog } from '../scripts/core/model-catalog.js';

const OPEN = 1;

/** Every message persisted in `root`'s main chats, read off disk. */
const persisted = (root) => chatStore.listChats(root)
  .flatMap((c) => chatStore.loadChat(root, c.id)?.messages ?? []);
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(REPO, 'scripts', 'dashboard', 'server');

/** A real registry entry that CAN see, and its text-only sibling. */
const SEEING_SPEC = 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L-vision';
const BLIND_SPEC = 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L';

const IMAGE = { type: 'image', data: 'AAAA', mimeType: 'image/png' };

// The registry is built from a fixture agent dir, never the machine's ~/.pi/agent: which models
// exist there differs per machine (the Linux box has none of these).
const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-agent-vision-'));
let prevAgentDir;
const modelEntry = (id, input) => ({
  id, name: id, reasoning: false, input,
  contextWindow: 32000, maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createFakeWs() {
  const handlers = {};
  return {
    readyState: OPEN,
    sent: [],
    on(event, handler) { handlers[event] = handler; },
    emit(event, ...args) { return handlers[event]?.(...args); },
    send(data) { this.sent.push(data); },
  };
}

function fakeChannelRouter({ promptThrows = null } = {}) {
  const prompts = [];
  const calls = [];
  return {
    prompts,
    calls,
    registerChannel() {},
    getActivitySnapshot() { return null; },
    onResponseComplete() {},
    markNextTurnInterjection() { calls.push('mark'); },
    clearInterjection() { calls.push('clear'); },
    async prompt(channel, text, options, meta) {
      prompts.push({ channel, text, options, meta });
      if (promptThrows) throw new Error(promptThrows);
    },
  };
}

/** A throwaway data root with the model-calling factory stages switched off. */
function tempRoot(settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-chat-vision-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'CONFIG', 'advanced-settings.json'),
    JSON.stringify({
      factory_enable_multiagent_injection: false,
      factory_enable_pre_execution_planning: false,
      factory_enable_evaluation: false,
      factory_enable_checkpoints: false,
      factory_enable_skill_extraction: false,
      factory_enable_model_per_role: false,
      chat_backend: 'pi',
      chat_model_override: null,
      ...settings,
    }, null, 2),
  );
  return root;
}

/** The chat the server says this socket shows; every prompt names it (2026-10-15). */
const shownChatOf = (ws) => [...ws.sent].map((s) => (typeof s === 'string' ? JSON.parse(s) : s))
  .reverse().find((m) => m.type === 'chat_history')?.chatId;

async function promptOverWs(root, message, services = {}, routerOpts = {}) {
  const channelRouter = fakeChannelRouter(routerOpts);
  const { wss } = setupChatWebSocket(root, new MainChatPool(root, { createRouter: () => channelRouter, reflect: null }), services);
  const ws = createFakeWs();
  wss.emit('connection', ws);
  ws.emit('message', Buffer.from(JSON.stringify({ chatId: shownChatOf(ws), ...message })), false);
  // Settle: either the prompt reaches the router, or an error is sent instead.
  for (let i = 0; i < 40; i++) {
    if (channelRouter.prompts.length > 0) break;
    if (ws.sent.some((s) => JSON.parse(s).type === 'error')) break;
    await sleep(20);
  }
  const errors = ws.sent.map((s) => JSON.parse(s)).filter((m) => m.type === 'error').map((m) => m.error);
  return { channelRouter, ws, errors };
}

before(async () => {
  prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({
    providers: {
      'llama-swap': {
        baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', apiKey: 'x',
        models: [
          modelEntry(SEEING_SPEC.slice('llama-swap/'.length), ['text', 'image']),
          modelEntry(BLIND_SPEC.slice('llama-swap/'.length), ['text']),
        ],
      },
    },
  }));
  // A REAL ModelRegistry (built from the fixture models.json above), so the guard reads
  // capability from the registry, not from a stub. The pair differs only in "image" input.
  await initModelCatalog(REPO);
});

after(() => {
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
});

test('an image on a text-only model is REFUSED, not silently dropped', async () => {
  const root = tempRoot({ default_model: BLIND_SPEC });
  const { channelRouter, errors } = await promptOverWs(root, {
    type: 'prompt', text: 'what is this?', images: [IMAGE],
  });

  assert.equal(channelRouter.prompts.length, 0, 'the turn must not reach the model at all');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /cannot see images/i);
  assert.match(errors[0], /Ornith-1\.0-9B-Q5_K_L/, 'the message must name the model');
  // The wording belongs to THIS surface: a chat user has no live_assist_vision
  // setting, so sending them to one would be advice that changes nothing.
  assert.match(errors[0], /chat model/i);
  assert.doesNotMatch(errors[0], /live_assist_vision/);
});

test('an image on a vision-capable model still reaches the model, unchanged', async () => {
  // Without this, a guard that refused EVERYTHING would pass the test above.
  const root = tempRoot({ default_model: SEEING_SPEC });
  const { channelRouter, errors } = await promptOverWs(root, {
    type: 'prompt', text: 'what is this?', images: [IMAGE],
  });

  assert.deepEqual(errors, [], 'a model that lists "image" must not be refused');
  assert.equal(channelRouter.prompts.length, 1);
  assert.deepEqual(
    channelRouter.prompts[0].options?.images, [IMAGE],
    'the frames must reach the session as PromptOptions.images',
  );
});

test('a model spec that does not resolve counts as blind', async () => {
  // The old guard passed here: it required a SUCCESSFUL lookup that said
  // text-only, so an unknown spec fell through and the image was dropped.
  const root = tempRoot({ default_model: 'not-a-provider/not-a-model' });
  const { channelRouter, errors } = await promptOverWs(root, {
    type: 'prompt', text: 'what is this?', images: [IMAGE],
  });

  assert.equal(channelRouter.prompts.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /cannot see images/i);
});

test('an ordinary text turn on a blind model is completely unaffected', async () => {
  // The guard must be invisible when nothing is attached -- which is most
  // turns, and every turn on the text-only model this box often runs.
  const root = tempRoot({ default_model: BLIND_SPEC });
  const { channelRouter, errors } = await promptOverWs(root, {
    type: 'prompt', text: 'hello there',
  });

  assert.deepEqual(errors, []);
  assert.equal(channelRouter.prompts.length, 1);
  assert.equal(channelRouter.prompts[0].text, 'hello there');
  assert.equal(channelRouter.prompts[0].options?.images, undefined);
});

test('a refusal is recorded in the chat history, not only on the wire', async () => {
  // A socket error is gone on reload. The user needs to be able to see WHY the
  // photo they attached produced nothing.
  const root = tempRoot({ default_model: BLIND_SPEC });
  await promptOverWs(root, { type: 'prompt', text: 'look', images: [IMAGE] });

  const sys = persisted(root).filter((m) => m.role === 'system' && /cannot see images/i.test(m.content || ''));
  assert.ok(sys.length >= 1, 'the refusal must be persisted as a system message');
});

test('chat.js no longer keeps its own copy of the claude-code bypass', () => {
  // The bypass is now HARNESS_SEES_IMAGES in screen-attach.js, shared by every
  // surface. A second copy is how the two copies start disagreeing.
  const src = fs.readFileSync(path.join(SERVER, 'routes', 'realtime', 'chat.js'), 'utf-8');
  assert.equal(
    /activeBackend !== 'claude-code' && images\.length/.test(src), false,
    'the inline backend-name vision bypass must be gone, not merely unused',
  );
  assert.ok(/planAndReadScreen/.test(src), 'chat.js must route through the shared guard');
});

/**
 * The VISION STAGE on the chat surface (Phase B).
 *
 * Before `screen_vision` existed, a blind chat model could only be refused: the
 * guard stopped the silent drop but left the person unable to ask about a
 * screenshot at all. A configured reader turns the frame into prose the
 * reasoning model CAN read.
 */
test('a configured vision stage lets a BLIND chat model answer about a screen', async () => {
  const root = tempRoot({
    default_model: BLIND_SPEC,
    screen_vision: { harness: 'pi', model: 'some/vision-model' },
  });
  const seen = [];
  const { channelRouter, errors } = await promptOverWs(root, {
    type: 'prompt', text: 'what is this error?', images: [IMAGE],
  }, {
    createVisionReader: () => ({
      async describe(args) { seen.push(args); return 'a TypeError at line 42 of server.js'; },
      async dispose() {},
    }),
  });

  assert.deepEqual(errors, [], 'a configured reader means there is nothing to refuse');
  assert.equal(seen.length, 1, 'the reader ran');
  assert.deepEqual(seen[0].frames, [IMAGE]);

  assert.equal(channelRouter.prompts.length, 1);
  const sent = channelRouter.prompts[0];
  assert.equal(sent.options?.images, undefined, 'the blind reasoner must NOT also receive pixels');
  assert.match(sent.text, /## On screen/);
  assert.match(sent.text, /TypeError at line 42/);
  assert.ok(sent.text.endsWith('what is this error?'), 'the question still comes last');
});

test('the reader output is persisted, so a wrong answer can be attributed', async () => {
  const root = tempRoot({
    default_model: BLIND_SPEC,
    screen_vision: { harness: 'pi', model: 'm' },
  });
  await promptOverWs(root, { type: 'prompt', text: 'help', images: [IMAGE] }, {
    createVisionReader: () => ({
      async describe() { return 'a login form with an empty password box'; },
      async dispose() {},
    }),
  });

  const hist = persisted(root);
  assert.ok(
    hist.some((m) => m.role === 'system' && /login form with an empty password box/.test(m.content || '')),
    'what the reader said must be recoverable after the fact',
  );
  // The user's own message stays their own words.
  assert.ok(hist.some((m) => m.role === 'user' && m.content === 'help'));
});

test('the LEGACY live_assist_vision key still configures the chat stage', async () => {
  // It is on disk in real data roots. Honouring only the new key would turn a
  // configured vision stage into none, silently.
  const root = tempRoot({
    default_model: BLIND_SPEC,
    live_assist_vision: { harness: 'pi', model: 'm' },
  });
  const { channelRouter, errors } = await promptOverWs(root, {
    type: 'prompt', text: 'help', images: [IMAGE],
  }, {
    createVisionReader: () => ({
      async describe() { return 'the legacy key still works'; },
      async dispose() {},
    }),
  });
  assert.deepEqual(errors, []);
  assert.match(channelRouter.prompts[0].text, /the legacy key still works/);
});

// ---------------------------------------------------------------------------
// The PROACTIVE dispatch (Phase D). What matters here is the failure path: the
// interjection flag is set BEFORE the prompt is dispatched, so a dispatch that
// throws must release it -- otherwise the next answer the person actually asks
// for is not streamed, and is dropped entirely if it starts with the sentinel.
// ---------------------------------------------------------------------------

test('a proactive turn marks the router as interjecting', async () => {
  const root = tempRoot({ default_model: SEEING_SPEC });
  const { channelRouter } = await promptOverWs(root, {
    type: 'proactive_prompt', images: [IMAGE],
  });
  assert.deepEqual(channelRouter.calls, ['mark']);
  assert.equal(channelRouter.prompts.length, 1);
  assert.match(channelRouter.prompts[0].text, /NOTHING_WORTH_SAYING/);
});

test('a FAILED proactive dispatch releases the flag instead of muting the lane', async () => {
  const root = tempRoot({ default_model: SEEING_SPEC });
  const { channelRouter, errors } = await promptOverWs(
    root,
    { type: 'proactive_prompt', images: [IMAGE] },
    {},
    { promptThrows: 'session is wedged' },
  );
  assert.deepEqual(channelRouter.calls, ['mark', 'clear'], 'the flag must be released');
  assert.ok(errors.some((e) => /session is wedged/.test(e)), 'and the failure must be visible');
});

test('a proactive turn on a BLIND model reports, and persists nothing', async () => {
  // A turn nobody asked for must not leave a configuration complaint in the
  // transcript -- it would otherwise repeat on every interval forever.
  const root = tempRoot({ default_model: BLIND_SPEC });
  const { channelRouter, errors } = await promptOverWs(root, {
    type: 'proactive_prompt', images: [IMAGE],
  });
  assert.equal(channelRouter.prompts.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /cannot see images/i);
  assert.deepEqual(channelRouter.calls, [], 'nothing was marked, so nothing needs clearing');
});

// ---------------------------------------------------------------------------
// A READ THAT FAILS FOR A REASON OTHER THAN REFUSAL.
//
// `vision-reader.js` throws a PLAIN Error for a read timeout, a provider error
// and an empty description -- all ordinary on a local model, where a single
// read has been measured at 315.7s on this hardware. These used to be
// re-thrown, and the chat message handler has no enclosing try/catch, so they
// became unhandled rejections: the user's message and screenshot disappeared
// with no error, no history entry and no reply. The identical failure has
// always been visible on Live Assist, which wraps the same call.
// ---------------------------------------------------------------------------

const READER_THAT_FAILS = {
  createVisionReader: () => ({
    async describe() { throw new Error('processChunk timed out after 420000ms'); },
    async dispose() {},
  }),
};

test('a vision read that TIMES OUT is reported, not silently swallowed', async () => {
  const root = tempRoot({
    default_model: BLIND_SPEC,
    screen_vision: { harness: 'pi', model: 'some/slow-vision-model' },
  });
  const { channelRouter, errors } = await promptOverWs(
    root, { type: 'prompt', text: 'what is this?', images: [IMAGE] }, READER_THAT_FAILS,
  );

  assert.equal(channelRouter.prompts.length, 0, 'the turn did not happen');
  assert.equal(errors.length, 1, 'and the user is told so');
  assert.match(errors[0], /timed out/);
});

test('a transient read failure is NOT written into the transcript', async () => {
  // A refusal is a durable fact about the configuration and is persisted. A
  // timeout is not: writing one into the chat would leave a permanent scar for
  // a moment of slowness.
  const root = tempRoot({
    default_model: BLIND_SPEC,
    screen_vision: { harness: 'pi', model: 'm' },
  });
  const before = persisted(root).filter((m) => m.role === 'system').length;

  await promptOverWs(root, { type: 'prompt', text: 'look', images: [IMAGE] }, READER_THAT_FAILS);

  const after = persisted(root).filter((m) => m.role === 'system').length;
  assert.equal(after, before, 'a transient failure leaves no system message');
});

test('a PROACTIVE read that fails is reported and dispatches nothing', async () => {
  const root = tempRoot({
    default_model: BLIND_SPEC,
    screen_vision: { harness: 'pi', model: 'm' },
  });
  const { channelRouter, errors } = await promptOverWs(
    root, { type: 'proactive_prompt', images: [IMAGE] }, READER_THAT_FAILS,
  );

  assert.equal(channelRouter.prompts.length, 0);
  assert.deepEqual(channelRouter.calls, [], 'nothing was marked as interjecting');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /timed out/);
});

test('a proactive turn is NOT fired onto a session that is already answering', async () => {
  // The client checks turnInFlight when it FIRES, but the vision read that
  // follows takes 43-58s on this machine's local model -- easily long enough
  // for the person to start typing. Setting the interjection flag mid-answer
  // suppresses the rest of THEIR streaming reply, holds its text instead of
  // persisting it, and on a decline drops it entirely: their message freezes
  // mid-sentence and is gone from history after a reload. Dropping the
  // interjection is the right trade -- nobody asked for it.
  const root = tempRoot({ default_model: SEEING_SPEC });
  const { channelRouter } = await promptOverWs(
    root,
    { type: 'proactive_prompt', images: [IMAGE] },
    { _getSession: () => ({ isStreaming: true }) },
  );
  assert.equal(channelRouter.prompts.length, 0, 'nothing may be dispatched onto a busy session');
  assert.deepEqual(channelRouter.calls, [], 'and the interjection flag must never be set');
});

test('a proactive turn IS fired when the session is idle', async () => {
  // The control. Without it, a guard that refused ALWAYS would pass the test
  // above while silently disabling the whole feature.
  const root = tempRoot({ default_model: SEEING_SPEC });
  const { channelRouter } = await promptOverWs(
    root,
    { type: 'proactive_prompt', images: [IMAGE] },
    { _getSession: () => ({ isStreaming: false }) },
  );
  assert.equal(channelRouter.prompts.length, 1);
  assert.deepEqual(channelRouter.calls, ['mark']);
});
