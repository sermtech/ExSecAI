/**
 * `output.backend` is a BROWSER-SURFACE setting. This suite is the guard on the
 * constraint that made "make browser TTS the default" safe (Phase 5).
 *
 * Telegram synthesizes its voice notes SERVER-SIDE and HEADLESS -- there is no
 * `speechSynthesis` in a Node process -- so a server engine is mandatory there. If the
 * headless path ever learned to read `output.backend` itself, a 'browser' value
 * would silently turn Telegram voice replies off, and nothing else in
 * the suite would notice: the text reply still arrives.
 *
 * So this asserts BOTH halves:
 *   1. behaviourally, with voice.json saying 'browser', a Telegram reply still
 *      calls ttsService.synthesize() and still sends a voice note;
 *   2. structurally, the headless files do not reference the setting at all.
 *
 * Offline: every Bot API call is intercepted with grammy's documented
 * `api.config.use` transformer seam, so no request leaves the process. The ONE
 * exception is grammy's own `getMe`, issued from inside `bot.start()` before
 * setupTelegram returns the bot -- it fails and is logged by the handler that
 * already existed. It is not part of what this suite asserts.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { readVoiceConfig, writeVoiceConfig, VOICE_DEFAULTS } from '../scripts/core/voice-config.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'scripts', 'dashboard', 'server');

// --- a DATA_ROOT whose voice.json selects the BROWSER backend ---------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-headless-'));
const configDir = path.join(root, 'CONFIG');
fs.mkdirSync(configDir, { recursive: true });

/** Every Telegram Bot API call the transformer saw, in order. */
const apiCalls = [];

before(() => {
  writeVoiceConfig(configDir, { output: { enabled: true, backend: 'browser' } });
  fs.writeFileSync(path.join(configDir, 'channels-config.json'), JSON.stringify({
    telegram: {
      enabled: true,
      bot_token: '123456:TEST-TOKEN-NOT-REAL',
      allowed_user_ids: [7],
      tts_enabled: true,
      send_typing_action: false,
    },
  }, null, 2));
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

test("voice.json really says 'browser' (so this guard is not vacuous)", () => {
  // The DEFAULT is no longer 'browser' (pocket since 2026-10-30), so the premise
  // is the value written in before(), not the default.
  assert.notEqual(VOICE_DEFAULTS.output.backend, 'browser');
  assert.equal(readVoiceConfig(configDir).output.backend, 'browser');
});

test('a Telegram reply still synthesizes server-side', async () => {
  const { setupTelegram } = await import('../scripts/dashboard/server/channels/telegram.js');

  const synthesized = [];
  const ttsService = {
    isReady: false,
    starts: 0,
    async start() { this.starts++; this.isReady = true; },
    async synthesize(text) {
      synthesized.push(text);
      return { audio: Buffer.from('RIFF-not-really-a-wav') };
    },
  };

  let eventHandler = null;
  const channelRouter = {
    registerChannel(name, handler) { eventHandler = handler; },
    broadcastUserMessage() {},
    async prompt() {},
  };

  const { bot, stop } = setupTelegram(root, channelRouter, { ttsService });
  // Intercept every Bot API call: nothing leaves the process, and the payload is
  // observable. Installed before any reply is produced.
  bot.api.config.use(async (_prev, method, payload) => {
    apiCalls.push({ method, payload });
    if (method === 'getUpdates') return { ok: true, result: [] };
    return { ok: true, result: {} };
  });
  try {
    assert.ok(eventHandler, 'the channel event handler must be registered');

    // Drive the reply path the router drives: a prompt is in flight for a chat,
    // text streams in, the agent finishes.
    eventHandler.setPromptMeta({ chatId: 42, replyToMessageId: 7 });
    eventHandler({ type: 'text_delta', delta: 'The meeting is at four.' });
    eventHandler({ type: 'agent_end' });

    // sendTtsVoice is deliberately non-blocking; give its promise chain a turn.
    for (let i = 0; i < 20 && synthesized.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }

    assert.deepEqual(synthesized, ['The meeting is at four.'],
      'kokoro must still synthesize headless even though output.backend is browser');
    assert.equal(ttsService.starts, 1, 'a cold kokoro service must still be started');
    for (let i = 0; i < 20 && !apiCalls.some((c) => c.method === 'sendVoice'); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const voiceNote = apiCalls.find((c) => c.method === 'sendVoice');
    assert.ok(voiceNote, 'the voice note must still be sent');
    assert.ok(voiceNote.payload.voice, 'the voice note must carry the synthesized audio');
  } finally {
    stop();
  }
});

test('the headless files never read output.backend', () => {
  // A grep-shaped guard, because the failure mode is an ADDITION: someone wiring
  // the new setting "everywhere TTS happens" would break Telegram silently.
  const files = [
    path.join(SERVER, 'channels', 'telegram.js'),
    path.join(SERVER, 'lib', 'tts-service.js'),
  ];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const forbidden of ['voice-config', 'readVoiceConfig', 'output.backend', "'backend'", '/api/voice']) {
      assert.ok(
        !source.includes(forbidden),
        `${path.basename(file)} must not reference ${forbidden}: it synthesizes headless, `
        + 'where speechSynthesis does not exist, so a server engine is mandatory there',
      );
    }
  }
});

test('choosing the browser backend does not disable server-side synthesis anywhere', () => {
  // The server has ONE synthesis entry point and it is unconditional. Nothing in
  // this phase touched the server, and this pins that: the browser backend is
  // implemented purely by the client not asking.
  const source = fs.readFileSync(path.join(SERVER, 'routes', 'realtime', 'chat-tts-handlers.js'), 'utf8');
  assert.ok(!source.includes('backend'),
    'the WS TTS handlers must speak whenever a client asks, whatever the browser preference is');
});
