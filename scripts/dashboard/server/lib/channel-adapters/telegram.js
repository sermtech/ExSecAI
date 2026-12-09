import fs from 'fs';
import path from 'path';
import { InputFile } from 'grammy';
import { ChannelAdapter } from './base.js';
import { sendFormattedMessage, editFormattedMessage } from '../telegram-formatter.js';

/**
 * Telegram outbound notification adapter.
 *
 * Uses a Grammy Bot instance (or creates a one-shot API-only instance)
 * to send messages and files to Telegram chats.
 */
export class TelegramAdapter extends ChannelAdapter {
  /**
   * @param {import('grammy').Bot} bot - Grammy Bot instance
   * @param {string} configDir - Path to CONFIG/ directory
   */
  constructor(bot, configDir) {
    super();
    this._bot = bot;
    this._configDir = configDir;
  }

  get name() {
    return 'telegram';
  }

  isEnabled() {
    return !!this._bot;
  }

  /**
   * Read the telegram notifications config from channels-config.json.
   * @returns {object|null}
   */
  _getNotificationConfig() {
    try {
      const configPath = path.join(this._configDir, 'channels-config.json');
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return config.telegram?.notifications || null;
    } catch {
      return null;
    }
  }

  getDefaultChatId() {
    return this._getNotificationConfig()?.default_chat_id || null;
  }

  /**
   * Resolve chat ID: use provided value or fall back to default.
   * @param {string|number|null} chatId
   * @returns {string|number}
   */
  _resolveChat(chatId) {
    const resolved = chatId || this.getDefaultChatId();
    if (!resolved) {
      throw new Error('No chat ID provided and no default_chat_id configured for Telegram');
    }
    return resolved;
  }

  /** @returns {Promise<import('grammy').Message|null>} the sent message */
  async sendMessage(chatId, text, opts = {}) {
    return sendFormattedMessage(this._bot, this._resolveChat(chatId), text, opts);
  }

  async sendDocument(chatId, filePath, caption = '', opts = {}) {
    const source = new InputFile(filePath);
    return this._bot.api.sendDocument(this._resolveChat(chatId), source, { caption, ...opts });
  }

  /**
   * Replace a sent message's text, rendered the same way `sendMessage` renders it.
   * `removeKeyboard` strips its inline buttons (an empty `inline_keyboard`).
   */
  async editMessage(chatId, messageId, text, { removeKeyboard = false } = {}) {
    const opts = removeKeyboard ? { reply_markup: { inline_keyboard: [] } } : {};
    return editFormattedMessage(this._bot, chatId, messageId, text, opts);
  }

  /** Stop the tapping phone's spinner; `text` (may be empty) shows as a toast. */
  async answerCallback(callbackQueryId, text = '') {
    return this._bot.api.answerCallbackQuery(callbackQueryId, text ? { text } : {});
  }
}
