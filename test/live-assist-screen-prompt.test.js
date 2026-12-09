/**
 * Where the screen actually enters the reasoning turn.
 *
 * This is the seam a feature quietly dies in: frames land, get acked, and are
 * then never looked at. These tests drive the real LiveAssistSession with its
 * agent stubbed, so they assert on the prompt and options that would have gone
 * to a model.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { LiveAssistSession } from '../scripts/dashboard/server/lib/live-assist-session.js';

const FRAME = { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' };

/**
 * A session on a throwaway data root (so nothing here reads or writes the real
 * one) carrying the given advanced-settings, with its agent stubbed: it records
 * the prompt and options, and answers with a NOOP so no card is written unless
 * the test wants one.
 */
function stubbedSession(settings, answer = 'LIVE_ASSIST_NOOP') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-screen-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.mkdirSync(path.join(root, 'LIVE-ASSIST-SESSIONS'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify(settings, null, 2));

  const session = new LiveAssistSession(root, {});
  const calls = [];
  session._initAgent = async () => ({
    model: { api: 'stub' },
    isStreaming: false,
    subscribe: () => () => {},
    prompt: async (prompt, opts) => { calls.push({ prompt, opts }); },
  });
  // The SDK's streamed text is what _parseResponse reads; the stub emits none,
  // so drive the parse directly by making the answer the whole response.
  session._parseResponse = () => (answer === 'LIVE_ASSIST_NOOP'
    ? { noop: true }
    : { noop: false, title: 't', summary: 's', content: answer });
  return { session, calls };
}

test('with no frames, nothing about the turn changes', async () => {
  const { session, calls } = stubbedSession({ default_model: 'anything/blind' });
  await session.processChunk('c1', 'hello there', new Date().toISOString(), () => {}, []);
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].opts.images, 'no images option when there were no frames');
  assert.doesNotMatch(calls[0].prompt, /## On screen/);
});

test('a vision-capable reasoning model gets the frames attached directly', async () => {
  const { session, calls } = stubbedSession({ default_model: 'claudebridge-local/claude-haiku-4-5' });
  // The real registry only exists after initModelCatalog runs at server boot,
  // so the lookup is injected rather than left to a module global.
  session._resolveModel = () => ({ input: ['text', 'image'] });
  await session.processChunk('c1', 'what is this', new Date().toISOString(), () => {}, [FRAME]);
  assert.deepEqual(calls[0].opts.images, [FRAME]);
  assert.doesNotMatch(calls[0].prompt, /## On screen/, 'no description: the model reads the pixels itself');
});

test('a configured vision stage puts PROSE in the prompt and no images', async () => {
  const { session, calls } = stubbedSession({
    default_model: 'zen_bridge/big-pickle',
    live_assist_vision: { harness: 'pi', model: 'some-vision-model' },
  });
  // Stub the reader rather than the model: what matters here is that its answer
  // reaches the prompt as text, and that the frames do NOT also go along.
  session._readScreen = async (text, frames) => {
    assert.deepEqual(frames, [FRAME]);
    return { onScreen: 'a failing test named vision-config', images: [] };
  };
  await session.processChunk('c1', 'why is it red', new Date().toISOString(), () => {}, [FRAME]);
  assert.match(calls[0].prompt, /## On screen/);
  assert.match(calls[0].prompt, /a failing test named vision-config/);
  assert.ok(!calls[0].opts.images, 'a blind reasoning model must not be handed images');
});

test('a blind reasoning model with no vision stage REFUSES, and writes no card', async () => {
  // The shipped default on this machine. The Pi SDK strips images it cannot
  // accept, so without this guard the agent answers confidently about a screen
  // nobody looked at.
  const { session, calls } = stubbedSession({ default_model: 'zen_bridge/big-pickle' });
  session._resolveModel = () => ({ input: ['text'] });   // as big-pickle really is declared
  const events = [];
  await session.processChunk('c1', 'what is this', new Date().toISOString(), (e) => events.push(e), [FRAME]);

  assert.equal(calls.length, 0, 'the model must not be prompted at all');
  const err = events.find((e) => e.type === 'error');
  assert.ok(err, 'the refusal has to be visible');
  assert.match(err.message, /big-pickle/);
  assert.match(err.message, /cannot see/i);
});

test('the vision text is persisted on the card, so a wrong card can be attributed', async () => {
  const { session } = stubbedSession({
    default_model: 'zen_bridge/big-pickle',
    live_assist_vision: { harness: 'pi', model: 'some-vision-model' },
  }, 'here is what to do');
  session._readScreen = async () => ({ onScreen: 'a stack trace in the console', images: [] });
  await session.processChunk('c1', 'help', new Date().toISOString(), () => {}, [FRAME]);

  const card = session.getCurrentRun().cards[0];
  assert.equal(card.onScreen, 'a stack trace in the console');
});

// ---------------------------------------------------------------------------
// Prompt shape. The format contract lives ONLY in _buildPrompt -- a second copy
// in the persona is how two copies start disagreeing. The screen block is
// per-turn because a local 9B weights the immediate turn far more than
// system-prompt prose, and proactive mode fires turns with NO question at all,
// where the ordering rule is the only thing holding NOOP discipline.
// ---------------------------------------------------------------------------

test('the prompt spells out that markers are BARE lines, not markdown', async () => {
  const { session, calls } = stubbedSession({ default_model: 'anything/blind' });
  await session.processChunk('c1', 'hi', new Date().toISOString(), () => {}, []);
  const p = calls[0].prompt;
  assert.match(p, /bare line/i);
  assert.match(p, /no markdown/i, 'the observed failure was **TITLE: ...** in the body');
});

test('frames attached DIRECTLY add an ordering block; no frames does not', async () => {
  const { session, calls } = stubbedSession({ default_model: 'claudebridge-local/claude-haiku-4-5' });
  session._resolveModel = () => ({ input: ['text', 'image'] });

  await session.processChunk('c1', 'what is this', new Date().toISOString(), () => {}, [FRAME]);
  const withFrames = calls[0].prompt;
  // A DIFFERENT heading from the vision stage's `## On screen`: one says
  // someone described the screen to you, the other says you are looking at it.
  // Sharing a heading would make two different claims indistinguishable.
  assert.match(withFrames, /## Their screen/);
  assert.match(withFrames, /attached/i);
  assert.match(withFrames, /before/i, 'answer what was asked BEFORE adding anything');

  await session.processChunk('c2', 'just talking', new Date().toISOString(), () => {}, []);
  assert.doesNotMatch(calls[1].prompt, /screenshots of this person/i);
});

test('the vision path gets the On screen block, not the attached-screenshot block', async () => {
  const { session, calls } = stubbedSession({
    default_model: 'zen_bridge/big-pickle',
    live_assist_vision: { harness: 'pi', model: 'm' },
  });
  session._readScreen = async () => ({ onScreen: 'a login form', images: [] });
  await session.processChunk('c1', 'help', new Date().toISOString(), () => {}, [FRAME]);
  assert.match(calls[0].prompt, /## On screen/);
  // It did NOT see the pixels itself, so it must not be told that it did.
  assert.doesNotMatch(calls[0].prompt, /screenshots of this person/i);
});
