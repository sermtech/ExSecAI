import fs from 'fs';
import path from 'path';
import { makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, proto } from '@whiskeysockets/baileys';
import qrcode from 'qrcode';
import { savePdfUpload, saveUpload, cleanupOldUploads, buildPdfPromptBlock } from '../lib/pdf-uploads.js';
import { IDLE_PAIRING, reducePairing, jidDigits } from '../lib/whatsapp-pairing.js';
import { transcribeVoiceNote } from '../lib/whatsapp-voice.js';
import { openWhatsAppStore, extractMessageText, unwrapMessage } from '../lib/whatsapp-store.js';
import { createWorkspaceContext } from '../lib/workspace-context.js';
import { isGateReply } from '../lib/whatsapp-gate-reply.js';

const MAX_WHATSAPP_MSG = 65536;

// The prefix a transcribed voice note is prompted with. It says the text is a
// machine transcript because the agent otherwise treats a misheard word as
// fact: on 2026-10-02 "end-to-end" came through as "DN2" and the agent spent
// seven minutes grepping the whole data root, the repo and ~/.pi for it.
const TRANSCRIPT_WARNING = 'auto-transcribed -- may contain misheard words; ask if unclear, do not search for odd terms';
const VOICE_NOTE_PREFIX = `[Voice note, ${TRANSCRIPT_WARNING}]`;

// Inbound files bigger than this are refused in the chat BEFORE downloading,
// judged by the `fileLength` the message itself declares.
export const MAX_INBOUND_BYTES = 100 * 1024 * 1024;

/** fileLength arrives as a number, a string or a protobuf Long. */
function declaredBytes(media) {
  const n = media?.fileLength;
  if (n == null) return null;
  if (typeof n === 'number') return n;
  if (typeof n === 'string') return Number(n);
  if (typeof n.toNumber === 'function') return n.toNumber();
  if (typeof n.low === 'number') return n.low;
  return null;
}

function formatBytes(bytes) {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const MEDIA_KEYS = ['imageMessage', 'documentMessage', 'audioMessage', 'videoMessage'];

/**
 * Set up the WhatsApp channel via Baileys.
 * Reads config from CONFIG/channels-config.json.
 *
 * Supports DMs (phone number allowlist) and group chats (group JID allowlist + mention gating).
 *
 * TWO WAYS IN, deliberately. When the channel is ENABLED it connects at boot and
 * serves messages, as before. When it is DISABLED it stays idle but still answers
 * `startPairing()`, so the Settings panel can link a device without the channel
 * first being switched on and the server restarted. Linking is the step most
 * likely to fail outright (see `lib/whatsapp-pairing.js` on the passkey gate), so
 * it must be testable before committing to run the channel.
 *
 * @param {string} projectRoot - Absolute path to the project root
 * @param {import('../lib/channel-router.js').ChannelRouter} channelRouter
 * @param {{ ttsService?: object, baileys?: { makeWASocket: Function, fetchLatestBaileysVersion: Function }, storePath?: string }} [opts]
 *   `baileys` is injectable so the socket OPTIONS can be asserted without
 *   opening a connection to WhatsApp. Three of them are defaults that are
 *   wrong for a personal account (see `test/whatsapp-config.test.js`), and a
 *   test that had to link a device to check them would never be run.
 * @returns {{ sock: object|null, stop: () => void, startPairing: () => Promise<object>, cancelPairing: () => object, getPairing: () => object, store: ReturnType<typeof openWhatsAppStore> }}
 */
export function setupWhatsApp(projectRoot, channelRouter, { ttsService, sttService, transcribeVoice, baileys, storePath } = {}) {
  const createSocket = baileys?.makeWASocket || makeWASocket;
  const fetchVersion = baileys?.fetchLatestBaileysVersion || fetchLatestBaileysVersion;
  const downloadMedia = baileys?.downloadMediaMessage || downloadMediaMessage;
  const toTranscript = transcribeVoice || ((audio) => transcribeVoiceNote(audio, { sttService }));
  // The archive path is DEFINED in workspace-context.js and only read here --
  // the data-root contract forbids a second `path.join(root, 'MEMORY')` site.
  const store = openWhatsAppStore(storePath || createWorkspaceContext(projectRoot).whatsappStorePath);
  const configPath = path.join(projectRoot, 'CONFIG', 'channels-config.json');

  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    config = {};
  }

  const waConfig = config.whatsapp || {};
  const messagingEnabled = !!waConfig.enabled;

  const sessionPath = path.resolve(projectRoot, waConfig.session_path || 'CONFIG/whatsapp-session');
  const sendTyping = waConfig.send_typing_action !== false;
  // SELF-CHAT MODE: the linked device IS the owner's number, so the owner can
  // only reach the agent from their own "Message yourself" chat. Absent === off.
  const selfChat = waConfig.self_chat === true;

  // Allowed DM senders: stored as plain phone numbers, normalized to JIDs at runtime
  const allowedUserJids = new Set(
    (waConfig.allowed_user_ids || []).map(p => normalizeJid(String(p)))
  );

  // Group configuration
  const groupConfig = waConfig.groups || {};
  const groupAllowlist = new Set(groupConfig.allowlist || []);
  const groupSettings = groupConfig.settings || {};

  // Per-prompt state (sequential -- safe as module-level variables)
  let activeChatId = null;
  let activeMsg = null;
  let textBuffer = '';

  // Reconnect guard to prevent loops
  let stopped = false;
  let sock = null;

  /**
   * Pairing state, folded by the pure reducer in `lib/whatsapp-pairing.js`.
   * Read over HTTP by the Settings panel; never written anywhere but here.
   */
  let pairing = { ...IDLE_PAIRING };
  const applyPairing = (event) => { pairing = reducePairing(pairing, event, Date.now()); };

  /**
   * @param {{ messaging: boolean }} options - whether this connection also serves
   *   chat traffic. A pairing-only connection must NOT register a channel with the
   *   router or consume messages: it exists to answer "can this account link at all".
   */
  async function connect({ messaging }) {
    if (stopped) return null;

    // Ensure session directory exists
    fs.mkdirSync(sessionPath, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

    // THE CLIENT VERSION IS NOT OPTIONAL. Baileys ships a hardcoded WhatsApp Web
    // version that goes stale between releases, and WhatsApp rejects a stale
    // client during the handshake with 405 -- BEFORE issuing any QR, so it looks
    // exactly like "this account cannot be linked". Measured 2026-08-17: the
    // bundled default was 2.3000.1027934701 against a live 2.3000.1043857760,
    // and every pairing attempt closed with 405 and qrCount 0. Deliberately not
    // wrapped in a fallback to the bundled value: silently advertising the stale
    // version is the bug, and it presents as an unexplained refusal.
    const { version } = await fetchVersion();

    sock = createSocket({
      version,
      auth: state,
      browser: ['ExSecAI', 'Chrome', '127.0.0'],
      // THE OWNER'S PHONE MUST KEEP RINGING. Baileys defaults this to true,
      // and WhatsApp then treats this session as the foreground device and
      // stops pushing notifications to the phone. Linking the assistant would
      // silently deafen the owner's real phone, which reads as "my phone is
      // broken" rather than as a consequence of linking a device.
      markOnlineOnConnect: false,
      // HOW MUCH OF THE OWNER'S PRIVATE HISTORY LANDS ON DISK IS OUR CALL.
      // Baileys defaults this to true. Recent history plus everything from
      // now on is what this channel needs; older messages are pulled on
      // demand with `sock.fetchMessageHistory` rather than hoovered up front.
      // (Full history additionally requires the macOS Desktop browser preset
      // -- with the Chrome preset above, WhatsApp caps the initial sync.)
      syncFullHistory: false,
      // REQUIRED beside syncFullHistory, not optional. Left absent, Baileys
      // rc.9 substitutes `() => !!syncFullHistory`, which with `false` drops
      // EVERY history notification -- the recent sync and the contacts it
      // carries included. The first real link (2026-10-02) archived 0
      // contacts, so the send guard refused every recipient.
      shouldSyncHistoryMessage: (msg) => msg.syncType !== proto.HistorySync.HistorySyncType.FULL,
      // Baileys calls this when a message fails to decrypt, to re-encrypt the
      // original and resend. Returning nothing is not free: the retry fails
      // silently and the RECIPIENT sees "This message took a while", a defect
      // invisible from this side. Answers from the message store; an unknown
      // key resolves undefined rather than throwing, because Baileys calls
      // this mid-decrypt.
      getMessage: async (key) => store.getMessage(key),
      // Suppress noisy Baileys logs
      logger: makeSilentLogger(),
    });

    sock.ev.on('creds.update', saveCreds);

    // THE ARCHIVE IS FED EVEN WHEN THE CHANNEL IS NOT SERVING MESSAGES.
    // These events fire on every connection, pairing-only included, and
    // Baileys keeps none of it. Subscribing below the `messaging` check would
    // mean the contact list only exists while the channel happens to be
    // enabled -- and the initial history sync arrives exactly once per link,
    // so a missed one is not re-delivered on demand.
    sock.ev.on('messaging-history.set', (payload) => {
      try {
        store.ingestHistory(payload);
      } catch (err) {
        console.error('[WhatsApp] History sync failed to store:', err.message);
      }
    });
    sock.ev.on('contacts.upsert', (contacts) => {
      try {
        store.ingestContacts(contacts);
      } catch (err) {
        console.error('[WhatsApp] Failed to store contacts:', err.message);
      }
    });
    sock.ev.on('contacts.update', (contacts) => {
      try {
        store.ingestContacts(contacts);
      } catch (err) {
        console.error('[WhatsApp] Failed to store contacts:', err.message);
      }
    });
    sock.ev.on('chats.upsert', (chats) => {
      try {
        store.ingestChats(chats);
      } catch (err) {
        console.error('[WhatsApp] Failed to store chats:', err.message);
      }
    });
    sock.ev.on('chats.update', (chats) => {
      try {
        store.ingestChats(chats);
      } catch (err) {
        console.error('[WhatsApp] Failed to store chats:', err.message);
      }
    });
    // Archiving is deliberately SEPARATE from routing. The routing handler
    // below drops `fromMe` messages and anything off the allowlist, which is
    // right for deciding what the agent answers and wrong for a history the
    // owner asked to be able to read: their own replies are half of every
    // conversation.
    sock.ev.on('messages.upsert', ({ messages }) => {
      try {
        store.ingestMessages(messages);
      } catch (err) {
        console.error('[WhatsApp] Failed to store messages:', err.message);
      }
    });

    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        applyPairing({ type: 'qr', qr });
        // printQRInTerminal was removed in Baileys v7 -- it now only warns and
        // prints nothing, which is why this channel could not be paired at all.
        // Render it ourselves; the dashboard reads the same string over HTTP.
        qrcode.toString(qr, { type: 'terminal', small: true })
          .then((art) => console.log(`[WhatsApp] Scan to link a device:\n${art}`))
          .catch((err) => console.error('[WhatsApp] Failed to render QR:', err.message));
      }

      if (connection === 'close') {
        const statusCode = /** @type {any} */ (lastDisconnect?.error)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        applyPairing({ type: 'close', statusCode, loggedOut });

        if (loggedOut) {
          console.log('[WhatsApp] Logged out. Clear the session directory and pair again to reconnect.');
          stopped = true;
          sock = null;
          return;
        }

        console.log(`[WhatsApp] Connection closed (code=${statusCode}), reconnecting...`);
        // Re-run setup to get a fresh socket (recursive, but guarded by stopped flag)
        setTimeout(() => connect({ messaging }), 3000);
      }

      if (connection === 'open') {
        applyPairing({ type: 'open', id: sock?.user?.id, name: sock?.user?.name });
        console.log('[WhatsApp] Connected as', sock?.user?.id || '(unknown)');
      }
    });

    if (!messaging) return sock;

    // Register event handler with the channel router
    const eventHandler = (event) => {
      if (!activeChatId) return;
      if (event.sourceChannel && event.sourceChannel !== 'whatsapp') return;
      const chatId = activeChatId;

      if (event.type === 'text_delta') {
        textBuffer += event.delta;
        return;
      }

      if (event.type === 'turn_end') {
        const text = textBuffer.trim();
        textBuffer = '';
        if (text) {
          sendLongMessage(chatId, text).catch((err) => {
            console.error('[WhatsApp] Failed to send turn_end message:', err.message);
          });
        }
        return;
      }

      if (event.type === 'agent_end') {
        const remaining = textBuffer.trim();
        textBuffer = '';
        if (remaining) {
          sendLongMessage(chatId, remaining).catch((err) => {
            console.error('[WhatsApp] Failed to send agent_end message:', err.message);
          });
        }
        return;
      }

      if (event.type === 'thinking' || event.type === 'tool_start') {
        if (sendTyping && sock) {
          sock.sendPresenceUpdate('composing', chatId).catch(() => {});
        }
        return;
      }

      if (event.type === 'status') {
        const statusMessages = { compacting: '(compacting context...)', retrying: '(retrying...)' };
        const statusText = statusMessages[event.status];
        if (statusText && sock) {
          sock.sendMessage(chatId, { text: statusText }).catch(() => {});
        }
        return;
      }

      if (event.type === 'error' && sock) {
        sock.sendMessage(chatId, { text: 'Error: ' + (event.error || 'unknown') }).catch(() => {});
        return;
      }
    };

    eventHandler.setPromptMeta = (meta) => {
      if (meta && meta.chatId) {
        activeChatId = meta.chatId;
        activeMsg = meta.originalMsg || null;
      }
    };

    channelRouter.registerChannel('whatsapp', eventHandler);

    // Handle incoming messages
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      for (const msg of messages) {
        const remoteJid = msg.key.remoteJid;
        if (!remoteJid) continue;

        // Everything typed on the owner's phone is fromMe. Exactly ONE chat is
        // exempt -- their own -- because a fromMe message anywhere else is the
        // owner talking to someone, which the agent must never answer. No loop:
        // the bot's own sends arrive as type 'append', filtered above.
        const ownChat = selfChat && isOwnChat(remoteJid);
        if (msg.key.fromMe && !ownChat) continue;
        if (ownChat && isGateReply(msg)) continue; // exsecai-ralph-icm reads gate replies from the archive

        const isGroup = remoteJid.endsWith('@g.us');

        // Extract text from various message types
        const text = extractMessageText(msg);
        // Classify the UNWRAPPED message: an album photo or a view-once video
        // arrives inside a wrapper, and the albumMessage parent has no media.
        const inner = unwrapMessage(msg.message);
        const hasMedia = MEDIA_KEYS.some((k) => inner[k]);

        if (!text && !hasMedia) continue;

        if (isGroup) {
          // Group: check allowlist
          if (!isAllowedGroup(remoteJid)) continue;

          const settings = groupSettings[remoteJid] || {};
          const requireMention = settings.requireMention !== false;

          if (requireMention && !isBotMentioned(msg)) continue;

          const cleanedText = stripBotMention(text || '');
          await handleMessage(msg, cleanedText || (hasMedia ? '' : null));
        } else {
          // DM: check sender allowlist
          const senderJid = msg.key.participant || remoteJid;
          if (!ownChat && !isAllowedDm(senderJid)) continue;

          await handleMessage(msg, text || (hasMedia ? '' : null));
        }
      }
    });

    return sock;
  }

  /** Say something in the chat, quoting the message. Never throws. */
  function say(msg, text) {
    if (sock) sock.sendMessage(msg.key.remoteJid, { text }, { quoted: msg }).catch(() => {});
  }

  /** Download through the injectable downloader; it needs the media under `.message`. */
  function download(msg, inner) {
    return downloadMedia({ ...msg, message: inner }, 'buffer', {}, /** @type {any} */ ({ reuploadRequest: sock.updateMediaMessage }));
  }

  /**
   * The one inbound media switch. Returns the prompt text and options, or null
   * when the attachment was refused or failed (already said in the chat).
   * @returns {Promise<{ text: string, extraOptions?: object }|null>}
   */
  async function resolveMedia(msg, inner, text) {
    const media = inner.imageMessage || inner.documentMessage || inner.audioMessage || inner.videoMessage;
    const declared = declaredBytes(media);
    if (declared != null && declared > MAX_INBOUND_BYTES) {
      say(msg, `That file is ${formatBytes(declared)}, over the ${formatBytes(MAX_INBOUND_BYTES)} limit -- not downloaded.`);
      return null;
    }

    if (inner.audioMessage) {
      try {
        const transcript = await toTranscript(await download(msg, inner));
        if (!transcript) {
          say(msg, 'I could not hear any words in that voice note.');
          return null;
        }
        return { text: `${VOICE_NOTE_PREFIX} ${transcript}` };
      } catch (err) {
        console.error('[WhatsApp] Voice note error:', err.message);
        say(msg, 'Failed to transcribe voice note: ' + err.message);
        return null;
      }
    }

    if (inner.imageMessage) {
      try {
        const buffer = await download(msg, inner);
        const images = [{ type: 'image', data: buffer.toString('base64'), mimeType: inner.imageMessage.mimetype || 'image/jpeg' }];
        return { text: text || 'What is in this image?', extraOptions: { images } };
      } catch (err) {
        console.error('[WhatsApp] Image processing error:', err.message);
        say(msg, 'Failed to process image.');
        return null;
      }
    }

    if (inner.videoMessage) {
      try {
        const video = inner.videoMessage;
        const buffer = await download(msg, inner);
        const ext = String(video.mimetype || 'video/mp4').split('/')[1].split(';')[0] || 'mp4';
        const savedPath = saveUpload(projectRoot, `video.${ext}`, buffer, 'wa');
        cleanupOldUploads(projectRoot);
        let transcriptPart;
        try {
          const transcript = await toTranscript(buffer);
          transcriptPart = transcript ? `audio transcript: ${transcript}; ${TRANSCRIPT_WARNING}` : 'audio transcript: no speech heard';
        } catch (err) {
          transcriptPart = `audio transcript failed: ${err.message}`;
        }
        return { text: `[Video ${video.seconds ?? '?'}s, saved to ${savedPath}; caption: ${text || 'none'}; ${transcriptPart}]` };
      } catch (err) {
        console.error('[WhatsApp] Video processing error:', err.message);
        say(msg, 'Failed to process video: ' + err.message);
        return null;
      }
    }

    const doc = inner.documentMessage;
    const mimeType = doc.mimetype || 'application/octet-stream';
    const fileName = doc.fileName || 'document';
    const caption = text || '';
    const withCaption = (block) => ({ text: caption ? `${caption}\n\n${block}` : block });
    try {
      const buffer = await download(msg, inner);
      if (mimeType.startsWith('image/')) {
        const images = [{ type: 'image', data: buffer.toString('base64'), mimeType }];
        return { text: caption || 'What is in this image?', extraOptions: { images } };
      }
      if (mimeType === 'application/pdf') {
        const savedPath = savePdfUpload(projectRoot, fileName, buffer.toString('base64'));
        cleanupOldUploads(projectRoot);
        return withCaption(buildPdfPromptBlock(fileName, savedPath));
      }
      if (mimeType.startsWith('text/')) {
        return withCaption(`[File: ${fileName}]\n${buffer.toString('utf8')}`);
      }
      const savedPath = saveUpload(projectRoot, fileName, buffer, 'wa');
      cleanupOldUploads(projectRoot);
      return withCaption(`[File received: ${fileName} (${mimeType}, ${formatBytes(buffer.length)}), saved to ${savedPath}]`);
    } catch (err) {
      console.error('[WhatsApp] Document processing error:', err.message);
      say(msg, 'Failed to process document.');
      return null;
    }
  }

  /**
   * Handle an incoming message (DM or group).
   * @param {object} msg - Baileys message object
   * @param {string|null} text
   * @param {object} [extraOptions]
   */
  async function handleMessage(msg, text, extraOptions) {
    const remoteJid = msg.key.remoteJid;
    const isGroup = remoteJid.endsWith('@g.us');
    const pushName = msg.pushName || 'User';

    // Media: resolved ONCE on the unwrapped message, then prompted below. Every
    // outcome but a prompt is said IN THE CHAT, because a dropped attachment is
    // indistinguishable from an agent that ignored you.
    const inner = unwrapMessage(msg.message);
    if (MEDIA_KEYS.some((k) => inner[k])) {
      const resolved = await resolveMedia(msg, inner, text);
      if (!resolved) return;
      text = resolved.text;
      extraOptions = resolved.extraOptions || extraOptions;
    }

    if (!text) return;

    // Build source tag
    let sourceTag;
    if (isGroup) {
      const settings = groupSettings[remoteJid] || {};
      const groupName = settings.name || remoteJid;
      sourceTag = `[via WhatsApp group "${groupName}", user: ${pushName}]`;
    } else {
      sourceTag = `[via WhatsApp, user: ${pushName}]`;
    }

    // Add user message to shared history
    const userMessage = {
      id: 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      role: 'user',
      content: `${sourceTag} ${text}`,
      timestamp: Date.now(),
      channelId: 'whatsapp',
    };
    channelRouter.appendChannelHistory('whatsapp', userMessage);

    // Broadcast to other channels (web dashboard)
    channelRouter.broadcastUserMessage(userMessage);

    if (sendTyping && sock) {
      sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});
    }

    try {
      textBuffer = '';
      await channelRouter.prompt('whatsapp', text, extraOptions || null, {
        chatId: remoteJid,
        originalMsg: msg,
        sourceTag,
      });
    } catch (err) {
      console.error('[WhatsApp] Prompt error:', err.message);
      if (sock) {
        sock.sendMessage(remoteJid, { text: 'Error: ' + err.message }, { quoted: msg }).catch(() => {});
      }
    }
  }

  /**
   * Send a (potentially long) text message, splitting if needed.
   * WhatsApp limit is much higher than Telegram so splitting is rarely needed.
   */
  async function sendLongMessage(chatId, text) {
    if (!text || !sock) return;

    if (text.length <= MAX_WHATSAPP_MSG) {
      const sendOpts = activeMsg ? { quoted: activeMsg } : {};
      await sock.sendMessage(chatId, { text }, sendOpts);
      return;
    }

    // Split at line boundaries
    const lines = text.split('\n');
    let chunk = '';
    let isFirst = true;
    for (const line of lines) {
      if (chunk.length + line.length + 1 > MAX_WHATSAPP_MSG) {
        if (chunk) {
          const sendOpts = isFirst && activeMsg ? { quoted: activeMsg } : {};
          await sock.sendMessage(chatId, { text: chunk }, sendOpts);
          chunk = '';
          isFirst = false;
        }
        if (line.length > MAX_WHATSAPP_MSG) {
          for (let i = 0; i < line.length; i += MAX_WHATSAPP_MSG) {
            const sendOpts = isFirst && activeMsg ? { quoted: activeMsg } : {};
            await sock.sendMessage(chatId, { text: line.slice(i, i + MAX_WHATSAPP_MSG) }, sendOpts);
            isFirst = false;
          }
          continue;
        }
      }
      chunk += (chunk ? '\n' : '') + line;
    }
    if (chunk) {
      const sendOpts = isFirst && activeMsg ? { quoted: activeMsg } : {};
      await sock.sendMessage(chatId, { text: chunk }, sendOpts);
    }
  }

  /**
   * Is this the owner's own chat? WhatsApp addresses it by phone number OR by
   * LID (the owner's own messages arrive under the LID), so both are matched,
   * device suffix stripped, server part included -- a group id that starts
   * with the owner's digits is not their chat.
   */
  function isOwnChat(remoteJid) {
    const me = sock?.user;
    if (!me) return false;
    const bare = (jid) => `${jidDigits(jid)}@${String(jid).split('@')[1]}`;
    return [me.id, me.lid].filter(Boolean).some((jid) => bare(jid) === remoteJid);
  }

  /**
   * Check if a DM sender JID is in the allowed list.
   */
  function isAllowedDm(senderJid) {
    if (allowedUserJids.size === 0) return false;
    // Compare normalized JID
    return allowedUserJids.has(senderJid) || allowedUserJids.has(normalizeJid(senderJid));
  }

  /**
   * Check if a group JID is in the allowed groups list.
   */
  function isAllowedGroup(groupJid) {
    if (groupAllowlist.size === 0) return false;
    return groupAllowlist.has(groupJid);
  }

  /**
   * Check if the bot is mentioned in a message (via contextInfo or name).
   */
  function isBotMentioned(msg) {
    if (!sock?.user) return false;
    const botJid = sock.user.id;
    // Check mentionedJid list
    const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    if (mentioned.includes(botJid)) return true;
    // Check if message quotes a bot message
    const quotedParticipant = msg.message?.extendedTextMessage?.contextInfo?.participant;
    if (quotedParticipant && quotedParticipant === botJid) return true;
    return false;
  }

  /**
   * Strip bot mention from text (WhatsApp uses @phonenumber mentions).
   */
  function stripBotMention(text) {
    if (!sock?.user || !text) return text;
    // WhatsApp mentions are @phonenumber (digits only)
    const phone = jidDigits(sock.user.id);
    return text.replace(new RegExp(`@${phone}\\b`, 'g'), '').trim();
  }

  /**
   * Open a connection and report the pairing state. Safe to call repeatedly: an
   * attempt already in flight is returned as-is rather than opening a second
   * socket, which WhatsApp would treat as another companion device.
   */
  async function startPairing() {
    if (sock && (pairing.status === 'connecting' || pairing.status === 'awaiting_scan' || pairing.status === 'paired')) {
      return pairing;
    }
    stopped = false;
    applyPairing({ type: 'start' });
    try {
      await connect({ messaging: messagingEnabled });
    } catch (err) {
      applyPairing({ type: 'error', message: err.message });
    }
    return pairing;
  }

  /** Close the socket and forget the attempt. Does NOT delete stored credentials. */
  function cancelPairing() {
    closeSocket();
    applyPairing({ type: 'stop' });
    return pairing;
  }

  function closeSocket() {
    stopped = true;
    try {
      if (sock) {
        sock.end();
        console.log('[WhatsApp] Connection closed');
      }
    } catch (err) {
      console.error('[WhatsApp] Error stopping:', err.message);
    }
    sock = null;
  }

  if (messagingEnabled) {
    // Start connection (async, non-blocking)
    connect({ messaging: true }).then(connSock => {
      if (connSock) sock = connSock;
    }).catch((err) => {
      applyPairing({ type: 'error', message: err.message });
      console.error('[WhatsApp] Failed to connect:', err.message);
    });
  } else {
    console.log('[WhatsApp] Disabled -- not connecting. Pairing can still be started from Settings.');
  }

  return {
    get sock() { return sock; },
    stop: closeSocket,
    startPairing,
    cancelPairing,
    getPairing: () => pairing,
    // The archive, for the agent tools and the dashboard to read. Exposed
    // rather than re-opened by each caller: two handles on one SQLite file is
    // how a write lands in one connection and a read misses it.
    store,
  };
}

/**
 * Normalize a phone number or JID to WhatsApp JID format.
 * @param {string} value
 * @returns {string}
 */
function normalizeJid(value) {
  if (!value) return value;
  if (value.includes('@')) return value;
  const digits = value.replace(/^\+/, '').replace(/\s/g, '');
  return `${digits}@s.whatsapp.net`;
}

/**
 * Create a minimal silent logger compatible with Baileys.
 * Baileys requires a pino-compatible logger interface.
 */
function makeSilentLogger() {
  const noop = () => {};
  const logger = {
    level: 'silent',
    trace: noop,
    debug: noop,
    info: noop,
    warn: (msg) => console.warn('[WhatsApp]', typeof msg === 'object' ? JSON.stringify(msg) : msg),
    error: (msg) => console.error('[WhatsApp]', typeof msg === 'object' ? JSON.stringify(msg) : msg),
    fatal: noop,
    child: () => logger,
  };
  return logger;
}
