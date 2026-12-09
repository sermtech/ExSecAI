/**
 * Self-chat mode: the owner talks to the agent from their OWN "Message
 * yourself" chat, because the linked device IS the owner's number. Everything
 * typed on the phone arrives `fromMe`, which the router otherwise drops, so the
 * exception must be exactly one chat wide -- a `fromMe` message anywhere else is
 * the owner talking to someone, and the agent must never answer that.
 *
 * The bot's own replies cannot loop: Baileys emits locally-sent messages as
 * `type: 'append'`, never `'notify'` (messages-send.js emitOwnEvents), and the
 * handler only routes `'notify'`. The last test pins that.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { setupWhatsApp } from '../scripts/dashboard/server/channels/whatsapp.js';

const ME = { id: '15555550100:88@s.whatsapp.net', lid: '45200000000001:88@lid' };
const SELF_LID = '45200000000001@lid';
const SELF_PN = '15555550100@s.whatsapp.net';

function tempRoot(waExtra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-self-'));
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'CONFIG', 'channels-config.json'),
    JSON.stringify({ whatsapp: { enabled: true, session_path: 'CONFIG/whatsapp-session', send_typing_action: false, ...waExtra } }),
  );
  return dir;
}

function fakeBaileys({ download } = {}) {
  const handlers = new Map();
  const sent = [];
  const socket = {
    ev: { on: (e, fn) => { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(fn); } },
    user: ME,
    end: () => {},
    sendMessage: async (jid, content) => { sent.push({ jid, content }); return { key: { id: 'BOT' + sent.length } }; },
    sendPresenceUpdate: async () => {},
  };
  const emit = async (e, payload) => { for (const fn of handlers.get(e) || []) await fn(payload); };
  return {
    sent,
    emit,
    ready: () => handlers.has('messages.upsert') && handlers.get('messages.upsert').length === 2,
    deps: {
      makeWASocket: () => socket,
      fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
      downloadMediaMessage: download || (async () => Buffer.from('ogg')),
    },
  };
}

function fakeRouter() {
  const prompts = [];
  return {
    prompts,
    registerChannel: () => {},
    appendChannelHistory: () => {},
    broadcastUserMessage: () => {},
    prompt: async (channel, text, options, meta) => { prompts.push({ channel, text, options, chatId: meta.chatId }); },
  };
}

async function boot(waExtra, opts = {}) {
  const fake = fakeBaileys(opts);
  const router = fakeRouter();
  const root = tempRoot(waExtra);
  const wa = setupWhatsApp(root, router, { baileys: fake.deps, transcribeVoice: opts.transcribeVoice });
  for (let i = 0; i < 100 && !fake.ready(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(fake.ready(), 'the routing handler never registered');
  return { fake, router, wa, root };
}

const upsert = (remoteJid, message, { fromMe = true, type = 'notify', id = 'M' + Math.random() } = {}) => ({
  type,
  messages: [{ key: { remoteJid, id, fromMe }, messageTimestamp: 1790950000, message }],
});

test('a message typed in my own chat (LID form) reaches the agent, and the reply goes back there', async () => {
  const { fake, router, wa } = await boot({ self_chat: true });
  await fake.emit('messages.upsert', upsert(SELF_LID, { conversation: 'what is on my calendar' }));
  assert.equal(router.prompts.length, 1);
  assert.equal(router.prompts[0].text, 'what is on my calendar');
  assert.equal(router.prompts[0].chatId, SELF_LID);
  wa.stop();
});

test('the phone-number form of my own chat counts too', async () => {
  const { fake, router, wa } = await boot({ self_chat: true });
  await fake.emit('messages.upsert', upsert(SELF_PN, { conversation: 'hi' }));
  assert.equal(router.prompts.length, 1);
  wa.stop();
});

test('my messages in ANY other chat are never answered', async () => {
  const { fake, router, wa } = await boot({ self_chat: true });
  await fake.emit('messages.upsert', upsert('15551230000@s.whatsapp.net', { conversation: 'to a friend' }));
  await fake.emit('messages.upsert', upsert('15555550100-1500000000@g.us', { conversation: 'to my own group' }));
  assert.equal(router.prompts.length, 0);
  wa.stop();
});

test('self-chat is off unless self_chat is true', async () => {
  const { fake, router, wa } = await boot({});
  await fake.emit('messages.upsert', upsert(SELF_LID, { conversation: 'hello?' }));
  assert.equal(router.prompts.length, 0);
  wa.stop();
});

test('the bot\'s own sends (type append) never re-enter the agent', async () => {
  const { fake, router, wa } = await boot({ self_chat: true });
  await fake.emit('messages.upsert', upsert(SELF_LID, { conversation: 'agent reply' }, { type: 'append' }));
  assert.equal(router.prompts.length, 0);
  wa.stop();
});

test('a voice note in my own chat is transcribed and the transcript is prompted', async () => {
  const heard = [];
  const { fake, router, wa } = await boot({ self_chat: true }, {
    transcribeVoice: async (buf) => { heard.push(buf.toString()); return 'remind me to call mom'; },
  });
  await fake.emit('messages.upsert', upsert(SELF_LID, { audioMessage: { ptt: true, seconds: 3, mimetype: 'audio/ogg; codecs=opus' } }));
  assert.deepEqual(heard, ['ogg'], 'the downloaded audio must reach the transcriber');
  assert.equal(router.prompts.length, 1);
  assert.equal(router.prompts[0].text, `[Voice note, auto-transcribed -- may contain misheard words; ask if unclear, do not search for odd terms] remind me to call mom`);
  wa.stop();
});

test('a voice note with no words says so instead of prompting an empty turn', async () => {
  const { fake, router, wa } = await boot({ self_chat: true }, { transcribeVoice: async () => '' });
  await fake.emit('messages.upsert', upsert(SELF_LID, { audioMessage: { ptt: true } }));
  assert.equal(router.prompts.length, 0);
  assert.match(fake.sent.at(-1).content.text, /could not hear any words/);
  wa.stop();
});

test('a transcription failure is reported in the chat, with the reason', async () => {
  const { fake, router, wa } = await boot({ self_chat: true }, {
    transcribeVoice: async () => { throw new Error('server speech-to-text is not available'); },
  });
  await fake.emit('messages.upsert', upsert(SELF_LID, { audioMessage: { ptt: true } }));
  assert.equal(router.prompts.length, 0);
  assert.match(fake.sent.at(-1).content.text, /speech-to-text is not available/);
  wa.stop();
});

// ---- inbound attachments (docs/plans/2026-10-02-whatsapp-attachments.md) ----

const JPG = Buffer.from('jpegbytes');
const uploaded = (root) => {
  const dir = path.join(root, '.dashboard-uploads');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

test('a captioned image reaches the agent as the image PLUS the caption', async () => {
  const { fake, router, wa } = await boot({ self_chat: true }, { download: async () => JPG });
  await fake.emit('messages.upsert', upsert(SELF_LID, { imageMessage: { caption: 'what plant is this?', mimetype: 'image/png' } }));
  assert.equal(router.prompts.length, 1);
  assert.equal(router.prompts[0].text, 'what plant is this?');
  assert.equal(router.prompts[0].options.images.length, 1);
  assert.equal(router.prompts[0].options.images[0].data, JPG.toString('base64'));
  assert.equal(router.prompts[0].options.images[0].mimeType, 'image/png');
  wa.stop();
});

test('an image without a caption is asked about with the default question', async () => {
  const { fake, router, wa } = await boot({ self_chat: true }, { download: async () => JPG });
  await fake.emit('messages.upsert', upsert(SELF_LID, { imageMessage: {} }));
  assert.equal(router.prompts[0].text, 'What is in this image?');
  assert.equal(router.prompts[0].options.images.length, 1);
  assert.equal(router.prompts[0].options.images[0].mimeType, 'image/jpeg');
  wa.stop();
});

test('an album child (associatedChildMessage) is prompted as the image it is', async () => {
  const seen = [];
  const { fake, router, wa } = await boot({ self_chat: true }, { download: async (m) => { seen.push(m); return JPG; } });
  await fake.emit('messages.upsert', upsert(SELF_LID, { associatedChildMessage: { message: { imageMessage: { mimetype: 'image/jpeg' } } } }));
  assert.equal(router.prompts.length, 1);
  assert.equal(router.prompts[0].options.images.length, 1);
  assert.ok(seen[0].message.imageMessage, 'download must get the unwrapped message under .message');
  assert.ok(seen[0].key, 'download must still get the key');
  wa.stop();
});

test('the albumMessage parent carries no media and is ignored', async () => {
  const { fake, router, wa } = await boot({ self_chat: true });
  await fake.emit('messages.upsert', upsert(SELF_LID, { albumMessage: { expectedImageCount: 3 } }));
  assert.equal(router.prompts.length, 0);
  assert.equal(fake.sent.length, 0);
  wa.stop();
});

test('a video is saved to uploads and its audio transcript is prompted', async () => {
  const heard = [];
  const { fake, router, wa, root } = await boot({ self_chat: true }, {
    download: async () => Buffer.from('mp4bytes'),
    transcribeVoice: async (buf) => { heard.push(buf.toString()); return 'remind me to call the dentist'; },
  });
  await fake.emit('messages.upsert', upsert(SELF_LID, { videoMessage: { seconds: 20, caption: 'clip', mimetype: 'video/mp4' } }));
  assert.deepEqual(heard, ['mp4bytes']);
  const files = uploaded(root);
  assert.equal(files.length, 1);
  const saved = path.join(root, '.dashboard-uploads', files[0]);
  assert.equal(fs.readFileSync(saved, 'utf8'), 'mp4bytes');
  const text = router.prompts[0].text;
  assert.ok(text.startsWith('[Video 20s, saved to '), text);
  assert.ok(text.includes(saved), text);
  assert.ok(text.includes('caption: clip'), text);
  assert.ok(text.includes('audio transcript: remind me to call the dentist'), text);
  assert.ok(text.includes('may contain misheard words'), text);
  wa.stop();
});

test('a video with no speech says so', async () => {
  const { fake, router, wa } = await boot({ self_chat: true }, {
    download: async () => Buffer.from('mp4'), transcribeVoice: async () => '',
  });
  await fake.emit('messages.upsert', upsert(SELF_LID, { videoMessage: { seconds: 5 } }));
  assert.match(router.prompts[0].text, /caption: none; audio transcript: no speech heard/);
  wa.stop();
});

test('a video whose transcription fails is still prompted, with the path and the reason', async () => {
  const { fake, router, wa, root } = await boot({ self_chat: true }, {
    download: async () => Buffer.from('mp4'),
    transcribeVoice: async () => { throw new Error('stt down'); },
  });
  await fake.emit('messages.upsert', upsert(SELF_LID, { videoMessage: { seconds: 9 } }));
  assert.equal(router.prompts.length, 1);
  const saved = path.join(root, '.dashboard-uploads', uploaded(root)[0]);
  assert.ok(router.prompts[0].text.includes(saved));
  assert.match(router.prompts[0].text, /audio transcript failed: stt down/);
  wa.stop();
});

test('an xlsx is saved and described instead of refused', async () => {
  const { fake, router, wa, root } = await boot({ self_chat: true }, { download: async () => Buffer.from('PKxlsx') });
  const mimetype = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  await fake.emit('messages.upsert', upsert(SELF_LID, { documentMessage: { fileName: 'budget.xlsx', mimetype, caption: 'check this' } }));
  assert.equal(router.prompts.length, 1);
  const saved = path.join(root, '.dashboard-uploads', uploaded(root)[0]);
  const text = router.prompts[0].text;
  assert.ok(text.includes('[File received: budget.xlsx ('), text);
  assert.ok(text.includes(mimetype), text);
  assert.ok(text.includes(`saved to ${saved}]`), text);
  assert.ok(text.includes('check this'), text);
  assert.ok(!fake.sent.some((s) => /Only images/.test(s.content.text || '')), 'no refusal may be sent');
  wa.stop();
});

test('a 150 MB document is refused in the chat without downloading', async () => {
  let downloads = 0;
  const { fake, router, wa } = await boot({ self_chat: true }, { download: async () => { downloads++; return Buffer.from('x'); } });
  await fake.emit('messages.upsert', upsert(SELF_LID, { documentMessage: { fileName: 'big.zip', mimetype: 'application/zip', fileLength: 150 * 1024 * 1024 } }));
  assert.equal(downloads, 0);
  assert.equal(router.prompts.length, 0);
  assert.equal(fake.sent.at(-1).content.text, 'That file is 150 MB, over the 100 MB limit -- not downloaded.');
  wa.stop();
});

test('fileLength as a string or a protobuf Long is read for the size cap', async () => {
  let downloads = 0;
  const { fake, wa } = await boot({ self_chat: true }, { download: async () => { downloads++; return Buffer.from('x'); } });
  const big = 200 * 1024 * 1024;
  await fake.emit('messages.upsert', upsert(SELF_LID, { videoMessage: { fileLength: String(big) } }));
  await fake.emit('messages.upsert', upsert(SELF_LID, { videoMessage: { fileLength: { toNumber: () => big } } }));
  assert.equal(downloads, 0);
  assert.equal(fake.sent.length, 2);
  wa.stop();
});

test('a PDF document keeps its existing path-based prompt', async () => {
  const { fake, router, wa } = await boot({ self_chat: true }, { download: async () => Buffer.from('%PDF-1.4 x') });
  await fake.emit('messages.upsert', upsert(SELF_LID, { documentMessage: { fileName: 'a.pdf', mimetype: 'application/pdf' } }));
  assert.match(router.prompts[0].text, /^\[PDF saved: a\.pdf\]/);
  wa.stop();
});
