import fs from 'fs';
import path from 'path';
import { Bot, InputFile } from 'grammy';
import { sendFormattedMessage } from '../lib/telegram-formatter.js';
import { savePdfUpload, cleanupOldUploads, buildPdfPromptBlock } from '../lib/pdf-uploads.js';
import { resolveModelSpec } from '../../../core/model-catalog.js';
import { readAdvancedSettings } from '../../../core/file-ops.js';

const MAX_TELEGRAM_MSG = 4096;

/**
 * Set up the Telegram bot channel.
 * Reads config from CONFIG/channels-config.json. If disabled or no token, skips silently.
 *
 * Supports DMs (user allowlist) and group chats (group allowlist + mention gating).
 *
 * @param {string} projectRoot - Absolute path to the project root
 * @param {import('../lib/channel-router.js').ChannelRouter} channelRouter
 * @param {object} [services]
 * @param {any} [services.ttsService]
 * @param {(query: object) => Promise<boolean>} [services.onCallbackQuery] - receives every
 *   button tap (`callback_query`). LAZY on purpose: the ask service that answers taps is
 *   built after this bot (it sends through the bot), the same reason `channels.js` takes
 *   `getWhatsApp`. Resolves true when it answered the query itself.
 * @param {(token: string) => Bot} [services.makeBot] - test seam (default `new Bot(token)`)
 * @param {number} [services.pollRetryDelayMs] - wait before restarting polling after a 409
 * @returns {{ bot: Bot|null, stop: () => void }} bot instance for shutdown, or null if disabled
 */
export function setupTelegram(projectRoot, channelRouter, {
  ttsService, onCallbackQuery, makeBot = (token) => new Bot(token), pollRetryDelayMs = 10_000,
} = {}) {
  const configPath = path.join(projectRoot, 'CONFIG', 'channels-config.json');

  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    console.log('[Telegram] No channels-config.json found, skipping Telegram setup');
    return { bot: null, stop() {} };
  }

  const tgConfig = config.telegram;
  if (!tgConfig || !tgConfig.enabled || !tgConfig.bot_token) {
    console.log('[Telegram] Disabled or no bot_token configured, skipping');
    return { bot: null, stop() {} };
  }

  const allowedUserIds = new Set((tgConfig.allowed_user_ids || []).map(Number));
  const sendTyping = tgConfig.send_typing_action !== false;
  const ttsEnabled = tgConfig.tts_enabled === true;

  // Group configuration
  const groupConfig = tgConfig.groups || {};
  const groupAllowlist = new Set((groupConfig.allowlist || []).map(Number));
  const groupSettings = groupConfig.settings || {};

  let bot;
  try {
    bot = makeBot(tgConfig.bot_token);
  } catch (err) {
    console.error('[Telegram] Failed to create bot:', err.message);
    return { bot: null, stop() {} };
  }

  // Store bot username for mention detection (populated on start)
  let botUsername = '';

  // Per-prompt state. Safe as single variables because session.prompt() is
  // sequential/awaited -- a new prompt cannot start until the previous one
  // finishes and all its events (including agent_end) have fired.
  let activeChatId = null;
  let activeReplyToMessageId = null;
  let activeThreadId = null;
  let textBuffer = '';

  /**
   * Build sendMessage options for reply threading and forum topics.
   * @returns {object}
   */
  function buildSendOptions() {
    const opts = {};
    if (activeReplyToMessageId) {
      opts.reply_parameters = { message_id: activeReplyToMessageId };
    }
    if (activeThreadId) {
      opts.message_thread_id = activeThreadId;
    }
    return opts;
  }

  /**
   * Send text to a Telegram chat with HTML formatting, splitting at line
   * boundaries if > 4096 chars. Falls back to plain text if HTML is rejected.
   */
  async function sendLongFormattedMessage(chatId, markdown) {
    if (!markdown) return;

    const baseOpts = buildSendOptions();

    if (markdown.length <= MAX_TELEGRAM_MSG) {
      await sendFormattedMessage(bot, chatId, markdown, baseOpts);
      return;
    }

    // Only the first chunk gets reply_parameters
    let isFirstChunk = true;

    async function sendChunk(text) {
      const opts = isFirstChunk ? baseOpts : { ...baseOpts, reply_parameters: undefined };
      await sendFormattedMessage(bot, chatId, text, opts);
      isFirstChunk = false;
    }

    // Split at line boundaries
    const lines = markdown.split('\n');
    let chunk = '';
    for (const line of lines) {
      if (chunk.length + line.length + 1 > MAX_TELEGRAM_MSG) {
        if (chunk) {
          await sendChunk(chunk);
          chunk = '';
        }
        // If a single line exceeds the limit, force-split it
        if (line.length > MAX_TELEGRAM_MSG) {
          for (let i = 0; i < line.length; i += MAX_TELEGRAM_MSG) {
            await sendChunk(line.slice(i, i + MAX_TELEGRAM_MSG));
          }
          continue;
        }
      }
      chunk += (chunk ? '\n' : '') + line;
    }
    if (chunk) {
      await sendChunk(chunk);
    }
  }

  /**
   * Synthesize text to speech and send as a Telegram voice message.
   * Non-blocking, best-effort -- errors are logged but do not affect text delivery.
   */
  async function sendTtsVoice(chatId, text) {
    try {
      if (!ttsService.isReady) {
        await ttsService.start();
      }
      const { audio } = await ttsService.synthesize(text);
      const inputFile = new InputFile(audio, 'response.wav');
      await bot.api.sendVoice(chatId, inputFile, buildSendOptions());
    } catch (err) {
      console.error('[Telegram] TTS voice reply failed:', err.message);
    }
  }

  // Register event handler with the channel router.
  // Receives ALL events from ALL channels (broadcast model).
  // Only act on events that originated from a Telegram prompt.
  const eventHandler = (event) => {
    if (!activeChatId) return;
    // Only process events that originated from the telegram channel.
    // Without this guard, events from WebSocket prompts would be echoed to Telegram.
    if (event.sourceChannel && event.sourceChannel !== 'telegram') return;
    const chatId = activeChatId;

    if (event.type === 'text_delta') {
      textBuffer += event.delta;
      return;
    }

    if (event.type === 'turn_end') {
      const text = textBuffer.trim();
      textBuffer = '';
      if (text) {
        sendLongFormattedMessage(chatId, text).catch((err) => {
          console.error('[Telegram] Failed to send turn_end message:', err.message);
        });
        // TTS voice reply (non-blocking, best-effort)
        if (ttsService && ttsEnabled) {
          sendTtsVoice(chatId, text);
        }
      }
      return;
    }

    if (event.type === 'agent_end') {
      const remaining = textBuffer.trim();
      textBuffer = '';
      // Don't clear activeChatId here -- followUp prompts may be queued
      if (remaining) {
        sendLongFormattedMessage(chatId, remaining).catch((err) => {
          console.error('[Telegram] Failed to send agent_end message:', err.message);
        });
        // TTS voice reply (non-blocking, best-effort)
        if (ttsService && ttsEnabled) {
          sendTtsVoice(chatId, remaining);
        }
      }
      return;
    }

    // Send typing indicator for thinking and tool starts
    const shouldType = (event.type === 'thinking' && event.isThinking) || event.type === 'tool_start';
    if (shouldType && sendTyping) {
      const opts = activeThreadId ? { message_thread_id: activeThreadId } : {};
      bot.api.sendChatAction(chatId, 'typing', opts).catch(() => {});
      return;
    }

    if (event.type === 'status') {
      const statusMessages = { compacting: '(compacting context...)', retrying: '(retrying...)' };
      const statusText = statusMessages[event.status];
      if (statusText) {
        bot.api.sendMessage(chatId, statusText, buildSendOptions()).catch(() => {});
      }
      return;
    }

    if (event.type === 'error') {
      const sendOpts = buildSendOptions();
      bot.api.sendMessage(chatId, 'Error: ' + (event.error || 'unknown'), sendOpts).catch(() => {});
      return;
    }
  };

  // Allow the router to set per-prompt metadata (chatId, reply info)
  eventHandler.setPromptMeta = (meta) => {
    if (meta) {
      if (meta.chatId) activeChatId = meta.chatId;
      activeReplyToMessageId = meta.replyToMessageId || null;
      activeThreadId = meta.threadId || null;
    }
  };

  channelRouter.registerChannel('telegram', eventHandler);

  // -- Command handlers --

  bot.command('start', (ctx) => {
    ctx.reply('ExSecAI bot is connected. Send me a message and I will relay it to your AI assistant.').catch(() => {});
  });

  bot.command('id', (ctx) => {
    const chatType = ctx.chat.type;
    let msg = `Your Telegram user ID: ${ctx.from.id}`;
    if (chatType === 'group' || chatType === 'supergroup') {
      msg += `\nThis group's chat ID: ${ctx.chat.id}`;
    }
    ctx.reply(msg).catch(() => {});
  });

  bot.command('new', async (ctx) => {
    if (!isAllowedDm(ctx) && !isAllowedGroup(ctx)) return;
    try {
      // Telegram drives its OWN chat: /new binds it to a fresh one. Nothing else
      // (no web chat, no running turn) is touched.
      await channelRouter.resetChannelChat('telegram');
      ctx.reply('Session reset.').catch(() => {});
    } catch (err) {
      console.error('[Telegram] Reset session error:', err.message);
      ctx.reply('Failed to reset session: ' + err.message).catch(() => {});
    }
  });

  // -- Regular messages --

  bot.on('message:text', async (ctx) => {
    const chatType = ctx.chat.type;
    const text = ctx.message.text;

    // Skip commands (already handled above)
    if (text.startsWith('/')) return;

    // -- DM handling --
    if (chatType === 'private') {
      if (!isAllowedDm(ctx)) {
        ctx.reply('Access denied.').catch(() => {});
        return;
      }
      await handleMessage(ctx, text);
      return;
    }

    // -- Group / supergroup handling --
    if (chatType === 'group' || chatType === 'supergroup') {
      if (!isAllowedGroup(ctx)) {
        return; // silently ignore groups not in allowlist
      }

      const chatId = ctx.chat.id;
      const settings = groupSettings[String(chatId)] || {};

      // Mention gating: check if bot is @mentioned
      const requireMention = settings.requireMention !== false; // default: true
      if (requireMention) {
        if (!isBotMentioned(text)) {
          return; // silently ignore non-mentioned messages
        }
      }

      // Strip the @mention from the text before sending to agent
      const cleanedText = stripBotMention(text);
      if (!cleanedText.trim()) return;

      await handleMessage(ctx, cleanedText);
      return;
    }
  });

  /**
   * Check DM/group access and mention gating for attachment messages (photo/document).
   * Returns true if the message should be processed, false if it should be ignored.
   */
  function isAttachmentAllowed(ctx) {
    const chatType = ctx.chat.type;
    if (chatType === 'private') return isAllowedDm(ctx);
    if (chatType === 'group' || chatType === 'supergroup') {
      if (!isAllowedGroup(ctx)) return false;
      const settings = groupSettings[String(ctx.chat.id)] || {};
      if (settings.requireMention !== false && !isBotMentioned(ctx.message.caption || '')) return false;
      return true;
    }
    return false;
  }

  /**
   * Download a file from Telegram by file_id. Returns a Buffer.
   */
  async function downloadTelegramFile(ctx, fileId) {
    const file = await ctx.api.getFile(fileId);
    const fileUrl = `https://api.telegram.org/file/bot${tgConfig.bot_token}/${file.file_path}`;
    const response = await fetch(fileUrl);
    return Buffer.from(await response.arrayBuffer());
  }

  /** Send an error reply to the user's message. */
  function replyWithError(ctx, text) {
    const opts = { reply_parameters: { message_id: ctx.message.message_id } };
    ctx.api.sendMessage(ctx.chat.id, text, opts).catch(() => {});
  }

  // -- Photo messages --
  bot.on('message:photo', async (ctx) => {
    if (!isAttachmentAllowed(ctx)) return;

    try {
      const photo = ctx.message.photo[ctx.message.photo.length - 1];
      const buffer = await downloadTelegramFile(ctx, photo.file_id);
      const images = [{ type: 'image', data: buffer.toString('base64'), mimeType: 'image/jpeg' }];
      const caption = ctx.message.caption ? stripBotMention(ctx.message.caption) : 'What is in this image?';
      await handleMessage(ctx, caption, { images });
    } catch (err) {
      console.error('[Telegram] Photo processing error:', err.message);
      replyWithError(ctx, 'Failed to process image.');
    }
  });

  // -- Document messages (images/text files/PDFs sent as documents) --
  bot.on('message:document', async (ctx) => {
    if (!isAttachmentAllowed(ctx)) return;

    const doc = ctx.message.document;
    const mimeType = doc.mime_type || 'application/octet-stream';
    const isImage = mimeType.startsWith('image/');
    const isPdf = mimeType === 'application/pdf';
    const isText = mimeType.startsWith('text/') || mimeType === 'application/json'
      || mimeType === 'application/xml' || mimeType === 'application/javascript'
      || mimeType === 'application/typescript' || mimeType === 'application/x-yaml';

    if (!isImage && !isText && !isPdf) {
      replyWithError(ctx, 'Only images, text files, and PDFs are supported as attachments.');
      return;
    }

    try {
      const buffer = await downloadTelegramFile(ctx, doc.file_id);
      const caption = ctx.message.caption ? stripBotMention(ctx.message.caption) : '';

      if (isImage) {
        const images = [{ type: 'image', data: buffer.toString('base64'), mimeType }];
        await handleMessage(ctx, caption || 'What is in this image?', { images });
      } else if (isPdf) {
        const savedPath = savePdfUpload(projectRoot, doc.file_name || 'document.pdf', buffer.toString('base64'));
        const pdfBlock = buildPdfPromptBlock(doc.file_name || 'document.pdf', savedPath);
        await handleMessage(ctx, caption ? `${caption}\n\n${pdfBlock}` : pdfBlock);
        // Opportunistic cleanup (non-blocking)
        cleanupOldUploads(projectRoot);
      } else {
        const textContent = buffer.toString('utf8');
        const fileBlock = `[File: ${doc.file_name}]\n${textContent}`;
        await handleMessage(ctx, caption ? `${caption}\n\n${fileBlock}` : fileBlock);
      }
    } catch (err) {
      console.error('[Telegram] Document processing error:', err.message);
      replyWithError(ctx, 'Failed to process document.');
    }
  });

  /**
   * Handle an incoming text message (DM or group), optionally with image attachments.
   * @param {import('grammy').Context} ctx
   * @param {string} text - the message text (with @mention stripped for groups)
   * @param {object} [extraOptions] - additional PromptOptions (e.g. { images: [...] })
   */
  async function handleMessage(ctx, text, extraOptions) {
    // Fail-fast: if images are attached but the chat Telegram drives cannot see them,
    // the Pi SDK silently strips them. Tell the user instead of dropping silently.
    // THAT chat's model (its own, else the default for chats without one), not the global setting.
    if (extraOptions?.images?.length > 0) {
      const modelSpec = channelRouter.channelModel('telegram') || readAdvancedSettings(projectRoot).default_model;
      const model = modelSpec ? resolveModelSpec(modelSpec) : null;
      if (model && Array.isArray(model.input) && !model.input.includes('image')) {
        replyWithError(ctx, `The current chat model (${modelSpec}) cannot receive images. Switch to a vision-capable model (e.g. claude-haiku-4-5) and resend the photo.`);
        return;
      }
    }

    const userName = ctx.from.first_name || 'User';
    const chatType = ctx.chat.type;
    const chatId = ctx.chat.id;
    const messageId = ctx.message.message_id;
    const threadId = ctx.message.message_thread_id || null;

    // Build source tag
    let sourceTag;
    if (chatType === 'private') {
      sourceTag = `[via Telegram, user: ${userName}]`;
    } else {
      const groupName = ctx.chat.title || 'Group';
      sourceTag = `[via Telegram group "${groupName}", user: ${userName}]`;
    }

    // Add user message to shared history (so web dashboard sees it)
    const userMessage = {
      id: 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      role: 'user',
      content: `${sourceTag} ${text}`,
      timestamp: Date.now(),
      channelId: 'telegram',
    };
    channelRouter.appendChannelHistory('telegram', userMessage);

    // Broadcast to other channels (e.g. WebUI) so they see the message in real-time
    channelRouter.broadcastUserMessage(userMessage);

    if (sendTyping) {
      const typingOpts = threadId ? { message_thread_id: threadId } : {};
      ctx.api.sendChatAction(chatId, 'typing', typingOpts).catch(() => {});
    }

    try {
      // Reset text buffer for this new prompt
      textBuffer = '';
      await channelRouter.prompt('telegram', text, extraOptions || null, {
        chatId,
        replyToMessageId: messageId,
        threadId,
        sourceTag,
      });
    } catch (err) {
      console.error('[Telegram] Prompt error:', err.message);
      const replyOpts = { reply_parameters: { message_id: messageId } };
      if (threadId) replyOpts.message_thread_id = threadId;
      ctx.api.sendMessage(chatId, 'Error: ' + err.message, replyOpts).catch(() => {});
    }
  }

  /**
   * Check if a DM sender is in the allowed user list.
   * @param {import('grammy').Context} ctx
   * @returns {boolean}
   */
  function isAllowedDm(ctx) {
    if (allowedUserIds.size === 0) return false;
    return ctx.from && allowedUserIds.has(ctx.from.id);
  }

  /**
   * Check if a group chat is in the allowed groups list.
   * If no allowlist is configured, all groups are denied by default.
   * @param {import('grammy').Context} ctx
   * @returns {boolean}
   */
  function isAllowedGroup(ctx) {
    if (groupAllowlist.size === 0) return false;
    return groupAllowlist.has(ctx.chat.id);
  }

  /**
   * Check if the bot is @mentioned in the text.
   * Checks for @botUsername (case-insensitive).
   * @param {string} text
   * @returns {boolean}
   */
  function isBotMentioned(text) {
    if (!botUsername) return false;
    const pattern = new RegExp(`@${botUsername}\\b`, 'i');
    return pattern.test(text);
  }

  /**
   * Remove the bot @mention from text.
   * @param {string} text
   * @returns {string}
   */
  function stripBotMention(text) {
    if (!botUsername) return text;
    const pattern = new RegExp(`@${botUsername}\\b`, 'gi');
    return text.replace(pattern, '').trim();
  }

  // -- Inline-button taps (Telegram approval buttons, lib/telegram-ask-service.js) --
  // Every tap goes to the ask service; one it does not own (or any tap while it is
  // not wired) still gets an empty answer, or the owner's phone shows a spinner.
  bot.on('callback_query:data', async (ctx) => {
    let handled = false;
    try {
      handled = onCallbackQuery ? await onCallbackQuery(ctx.callbackQuery) : false;
    } catch (err) {
      console.error('[Telegram] callback_query handler failed:', err.message);
    }
    if (!handled) await ctx.answerCallbackQuery().catch(() => {});
  });

  // Catch Grammy errors to avoid crashing the server (must be before bot.start)
  bot.catch((err) => {
    console.error('[Telegram] Bot error:', err.message || err);
  });

  // Start bot polling (non-blocking).
  // Grammy 1.40 RETHROWS a 409 (a second getUpdates consumer) and its polling loop
  // exits for good (measured from node_modules/grammy/out/bot.js, 2026-10-02). The
  // `/telegram` skill's direct ask route short-polls this bot while no dashboard
  // answers, so a dashboard starting mid-ask can meet one 409. Restart a few times,
  // then stay down loudly: a genuine second instance would otherwise fight forever.
  const MAX_POLL_RESTARTS = 3;
  let stopped = false;
  let restartTimer = null;
  function startPolling(restarts) {
    // Called SYNCHRONOUSLY, as before: start() issues getMe before setupTelegram
    // returns, which test/voice-output-backend-headless.test.js relies on.
    bot.start({
      onStart: async (botInfo) => {
        botUsername = botInfo.username || '';
        console.log(`[Telegram] Bot started polling (username: @${botUsername})`);
      },
    }).catch((err) => {
      if (!stopped && err?.error_code === 409 && restarts < MAX_POLL_RESTARTS) {
        console.error(`[Telegram] Polling hit 409 (${err.message}); restarting in ${pollRetryDelayMs}ms (${restarts + 1}/${MAX_POLL_RESTARTS})`);
        restartTimer = setTimeout(() => startPolling(restarts + 1), pollRetryDelayMs);
        return;
      }
      console.error('[Telegram] Bot polling failed:', err.message);
    });
  }
  startPolling(0);

  return {
    bot,
    stop() {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      try {
        Promise.resolve(bot.stop()).catch((err) => console.error('[Telegram] Error stopping bot:', err.message));
        console.log('[Telegram] Bot stopped');
      } catch (err) {
        console.error('[Telegram] Error stopping bot:', err.message);
      }
    },
  };
}
