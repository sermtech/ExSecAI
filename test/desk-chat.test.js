/**
 * Desk chat (docs/plans/2026-10-21-desk-chat-hotkey.md): where a spoken desk
 * turn goes, and how its reply is spoken. Every collaborator is a fake: no
 * chat session, no workspace, no kokoro, no speaker.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { createDeskChat, wavToPcm16 } from '../scripts/dashboard/server/lib/desk-chat.js';

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/** A minimal PCM16 mono WAV, the shape TTSService.synthesize returns. */
function wav(samples, rate = 24000) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(v, i * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const OUTPUT = { enabled: true, backend: 'kokoro', voice: 'bm_george', speed: 1.3, volume: 100, autoplay: true, autoplayMode: 'live' };
const DESK = { chatEnabled: true, chatTarget: 'general', chatConversation: 'continue' };

function rig({ desk = {}, output = {}, promptFails = null, viewers = 0, showing = viewers, wsViewers = 0 } = {}) {
  const calls = [];
  let channel = null;
  const mainChats = {
    registerChannel: (id, h) => { assert.equal(id, 'desk'); channel = h; },
    channelChatId: () => 'c-main',
    resetChannelChat: async () => { calls.push(['reset']); return 'c-new'; },
    appendChannelHistory: (id, m) => calls.push(['history', id, m.content]),
    broadcastUserMessage: (m) => calls.push(['broadcast', m.channelId, m.content]),
    prompt: (id, text, opts, meta) => {
      calls.push(['prompt', id, text, meta.sourceTag]);
      return promptFails ? Promise.reject(new Error(promptFails)) : new Promise(() => {});
    },
    showing: () => showing,
    speakers: () => viewers,
  };
  let wsHandler = null;
  const workspaceAgents = {
    defaultChatId: (ws) => { if (ws !== 'fw-1') throw new Error(`Unknown workspace: ${ws}`); return 'w-default'; },
    createChat: async (ws, { backend }) => { calls.push(['createChat', ws, backend]); return { id: 'w-new' }; },
    prompt: (ws, chatId, { text }) => {
      calls.push(['wsPrompt', ws, chatId, text]);
      return promptFails ? Promise.reject(new Error(promptFails)) : new Promise(() => {});
    },
    subscribe: (ws, chatId, h) => { calls.push(['subscribe', ws, chatId]); wsHandler = h; return () => calls.push(['unsubscribe', chatId]); },
    subscriberCount: () => wsViewers + (wsHandler ? 1 : 0),
  };
  const spoken = [];
  const synthesized = [];
  let stops = 0;
  const tts = {
    resolve: () => ({ engine: { ...OUTPUT, ...output }.backend }),
    start: async () => {},
    synthesize: async (text, opts) => { synthesized.push({ text, ...opts }); return { audio: wav([1000, -1000]), sampleRate: 24000 }; },
  };
  const chat = createDeskChat({
    mainChats,
    workspaceAgents,
    tts,
    readConfig: () => ({ desk: { ...DESK, ...desk }, output: { ...OUTPUT, ...output } }),
    speaker: { speak: (pcm, rate) => spoken.push({ pcm, rate }), stop: () => { stops += 1; } },
    acceptWindowMs: 20,
    logger: { log() {}, warn() {} },
  });
  return {
    chat, calls, spoken, synthesized,
    stops: () => stops,
    main: (ev) => channel({ chatId: 'c-main', sourceChannel: 'desk', ...ev }),
    ws: (ev) => wsHandler(ev),
  };
}

test('general / continue: the turn goes to the desk channel chat, tagged, the way Telegram sends one', async () => {
  const r = rig();
  await r.chat.send('what is on my calendar');
  assert.deepEqual(r.calls, [
    ['history', 'desk', '[via desk] what is on my calendar'],
    ['broadcast', 'desk', '[via desk] what is on my calendar'],
    ['prompt', 'desk', 'what is on my calendar', '[via desk]'],
  ]);
});

test('general / new: a fresh chat is bound before the turn', async () => {
  const r = rig({ desk: { chatConversation: 'new' } });
  await r.chat.send('hi');
  assert.deepEqual(r.calls[0], ['reset']);
});

test('a project target prompts that project agent: its default chat, or a new one', async () => {
  const cont = rig({ desk: { chatTarget: 'workspace:fw-1' } });
  await cont.chat.send('run the tests');
  assert.deepEqual(cont.calls.filter((c) => c[0] === 'wsPrompt'), [['wsPrompt', 'fw-1', 'w-default', '[via desk] run the tests']]);

  const fresh = rig({ desk: { chatTarget: 'workspace:fw-1', chatConversation: 'new' } });
  await fresh.chat.send('hi');
  assert.deepEqual(fresh.calls.filter((c) => c[0] !== 'subscribe').slice(0, 2), [
    ['createChat', 'fw-1', 'pi'],
    ['wsPrompt', 'fw-1', 'w-new', '[via desk] hi'],
  ]);
});

test('a vanished project or a prompt refused at once rejects, so the helper plays the fail tone', async () => {
  await assert.rejects(rig({ desk: { chatTarget: 'workspace:fw-gone' } }).chat.send('x'), /Unknown workspace: fw-gone/);
  await assert.rejects(rig({ promptFails: 'session would not start' }).chat.send('x'), /session would not start/);
});

test('speech off in the chat settings: the reply is not spoken', async () => {
  for (const output of [{ enabled: false }, { autoplay: false }]) {
    const r = rig({ output });
    await r.chat.send('hi');
    r.main({ type: 'text_delta', delta: 'Hello there. ' });
    r.main({ type: 'agent_end' });
    await tick(30);
    assert.deepEqual(r.spoken, [], JSON.stringify(output));
  }
});

test('live: each sentence is spoken as it completes, in the selected voice and at the chat volume', async () => {
  const r = rig({ output: { volume: 50 } });
  await r.chat.send('hi');
  r.main({ type: 'text_delta', delta: 'Hello there. How are' });
  await tick(30);
  assert.equal(r.spoken.length, 1, 'the first sentence did not wait for the end');
  r.main({ type: 'text_delta', delta: ' you?' });
  r.main({ type: 'agent_end' });
  await tick(30);
  // Desk names no voice or speed: the speech service resolves the selected
  // engine's own from voice.json (test/speech-service.test.js pins that).
  assert.deepEqual(r.synthesized.map((s) => [s.text, s.voice, s.speed]), [
    ['Hello there.', undefined, undefined],
    ['How are you?', undefined, undefined],
  ]);
  assert.equal(r.spoken[0].rate, 24000);
  assert.deepEqual([r.spoken[0].pcm.readInt16LE(0), r.spoken[0].pcm.readInt16LE(2)], [500, -500], 'volume 50 halves');
});

test('final: only the last turn is spoken, once, at agent_end', async () => {
  const r = rig({ output: { autoplayMode: 'final' } });
  await r.chat.send('hi');
  r.main({ type: 'text_delta', delta: 'Let me check. ' });
  r.main({ type: 'tool_start' });
  r.main({ type: 'turn_end' });
  r.main({ type: 'text_delta', delta: 'You have two meetings.' });
  await tick(30);
  assert.deepEqual(r.spoken, []);
  r.main({ type: 'turn_end' });
  r.main({ type: 'agent_end' });
  await tick(30);
  assert.deepEqual(r.synthesized.map((s) => s.text), ['You have two meetings.']);
});

// 2026-10-27 (docs/plans/2026-10-27-tts-per-device-spec.md D5): a tab speaks only
// turns it started, so a desk turn is never spoken by a tab and the desk helper
// speaks it even while a tab displays (or speaks) that chat.
test('a dashboard tab showing that chat does not silence the desk: the desk speaks it', async () => {
  const main = rig({ viewers: 1, showing: 1 });
  await main.chat.send('hi');
  main.main({ type: 'text_delta', delta: 'Hello there. ' });
  main.main({ type: 'agent_end' });
  await tick(30);
  assert.deepEqual(main.synthesized.map((s) => s.text), ['Hello there.']);

  const ws = rig({ desk: { chatTarget: 'workspace:fw-1' }, wsViewers: 1 });
  await ws.chat.send('hi');
  ws.ws({ type: 'text_delta', delta: 'Hello there. ' });
  ws.ws({ type: 'agent_end' });
  await tick(30);
  assert.deepEqual(ws.synthesized.map((s) => s.text), ['Hello there.']);
});

test('with no tab showing the chat the desk speaks it too', async () => {
  const r = rig({ viewers: 0, showing: 1 });
  await r.chat.send('hi');
  r.main({ type: 'text_delta', delta: 'Hello there. ' });
  r.main({ type: 'agent_end' });
  await tick(30);
  assert.deepEqual(r.synthesized.map((s) => s.text), ['Hello there.']);
});

test('only this desk turn is followed: other chats and other channels are ignored', async () => {
  const r = rig();
  await r.chat.send('hi');
  r.main({ chatId: 'c-other', type: 'text_delta', delta: 'Not mine. ' });
  r.main({ sourceChannel: 'telegram', type: 'text_delta', delta: 'Not mine either. ' });
  r.main({ type: 'agent_end' });
  await tick(30);
  assert.deepEqual(r.spoken, []);
});

test('a project reply is followed through a subscription that ends with the run', async () => {
  const r = rig({ desk: { chatTarget: 'workspace:fw-1' } });
  await r.chat.send('hi');
  r.ws({ type: 'text_delta', delta: 'Done. ' });
  r.ws({ type: 'agent_end' });
  await tick(30);
  assert.deepEqual(r.synthesized.map((s) => s.text), ['Done.']);
  assert.ok(r.calls.some((c) => c[0] === 'unsubscribe' && c[1] === 'w-default'));
});

test('silence (a desk key pressed) drops the rest of the reply; a new turn stops the old one', async () => {
  const r = rig();
  await r.chat.send('hi');
  r.main({ type: 'text_delta', delta: 'One. ' });
  await tick(30);
  r.chat.silence();
  r.main({ type: 'text_delta', delta: 'Two. ' });
  r.main({ type: 'agent_end' });
  await tick(30);
  assert.deepEqual(r.synthesized.map((s) => s.text), ['One.']);

  const stopsBefore = r.stops();
  await r.chat.send('again');
  assert.equal(r.stops(), stopsBefore + 1, 'a new desk turn stops the previous reply');
});

test('wavToPcm16 reads the rate and the samples and refuses anything but PCM16 mono', () => {
  const { pcm, rate } = wavToPcm16(wav([7, -7], 22050));
  assert.equal(rate, 22050);
  assert.deepEqual([pcm.readInt16LE(0), pcm.readInt16LE(2)], [7, -7]);
  const stereo = wav([1, 2]);
  stereo.writeUInt16LE(2, 22);
  assert.throws(() => wavToPcm16(stereo), /mono/);
  assert.throws(() => wavToPcm16(Buffer.from('nope')), /WAV/);
});

test('pocket: an ordinary sentence is spoken whole, not cut short-first as for kokoro', async () => {
  const sentence = 'The quarterly report shows that revenue grew steadily across every region while costs fell slightly because new contracts took effect.';
  for (const [backend, pieces] of [['pocket', 1], ['kokoro', 2]]) {
    const r = rig({ output: { backend } });
    await r.chat.send('hi');
    r.main({ type: 'text_delta', delta: `${sentence} ` });
    r.main({ type: 'agent_end' });
    await tick(30);
    assert.equal(r.synthesized.length, pieces, `${backend}: ${JSON.stringify(r.synthesized.map((s) => s.text))}`);
  }
});
