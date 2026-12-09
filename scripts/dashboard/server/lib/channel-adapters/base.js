/**
 * Base class for channel adapters.
 *
 * Each adapter represents an outbound notification channel (Telegram, Slack, etc.).
 * Subclasses must implement all methods.
 */
export class ChannelAdapter {
  /** @returns {string} Channel name (e.g. 'telegram', 'slack') */
  get name() {
    throw new Error('ChannelAdapter.name not implemented');
  }

  /** @returns {boolean} Whether this channel is currently enabled and ready */
  isEnabled() {
    throw new Error('ChannelAdapter.isEnabled not implemented');
  }

  /**
   * Get the default chat/channel ID for outbound notifications.
   * @returns {string|number|null}
   */
  getDefaultChatId() {
    return null;
  }

  /**
   * Send a text message to a chat/channel.
   * @param {string|number} chatId - Target chat ID
   * @param {string} text - Message text (may contain markdown)
   * @param {object} [opts] - Channel-specific options
   * @returns {Promise<void>}
   */
  async sendMessage(chatId, text, opts = {}) {
    throw new Error('ChannelAdapter.sendMessage not implemented');
  }

  /**
   * Send a file/document to a chat/channel.
   * @param {string|number} chatId - Target chat ID
   * @param {string} filePath - Absolute path to file
   * @param {string} [caption] - Optional caption
   * @param {object} [opts] - Channel-specific options
   * @returns {Promise<void>}
   */
  async sendDocument(chatId, filePath, caption = '', opts = {}) {
    throw new Error('ChannelAdapter.sendDocument not implemented');
  }
}
