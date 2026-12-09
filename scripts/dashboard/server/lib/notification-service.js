import path from 'path';
import { readJsonFile } from '../../../core/file-ops.js';

/**
 * Create an Error with an HTTP status code attached.
 * @param {string} message
 * @param {number} statusCode
 * @returns {Error}
 */
function httpError(message, statusCode) {
  const err = /** @type {Error & { statusCode: number }} */ (new Error(message));
  err.statusCode = statusCode;
  return err;
}

/**
 * Format a task notification message.
 * @param {object} task
 * @param {object} taskResult
 * @returns {string}
 */
function formatTaskNotification(task, taskResult) {
  const isFailure = taskResult?.status === 'Failed';
  const status = isFailure ? 'FAILED' : 'COMPLETED';
  const priority = task.priority || 'Medium';
  const duration = taskResult.durationMs
    ? `${(taskResult.durationMs / 1000).toFixed(1)}s`
    : 'N/A';
  const cost = taskResult.cost?.usd
    ? `$${taskResult.cost.usd.toFixed(4)}`
    : 'N/A';

  let text = `[Task ${status}] ${task.name}\nPriority: ${priority}\nDuration: ${duration}\nCost: ${cost}`;

  if (isFailure && taskResult.failureReason) {
    text += `\nReason: ${taskResult.failureReason.slice(0, 200)}`;
  }

  return text;
}

/**
 * Channel-agnostic outbound notification service.
 *
 * Dispatches messages and files to registered channel adapters (Telegram, Slack, etc.).
 * Authorization is gated by the `system_notification` action tier in advanced-settings.json.
 * Rate limiting prevents runaway sends.
 */
export class NotificationService {
  /**
   * @param {string} configDir - Absolute path to CONFIG/ directory
   */
  constructor(configDir) {
    this._configDir = configDir;
    /** @type {Map<string, import('./channel-adapters/base.js').ChannelAdapter>} */
    this._adapters = new Map();
    /** @type {number[]} Ring buffer of send timestamps for rate limiting */
    this._sendLog = [];
    this._defaultRateLimitPerMinute = 30;
  }

  /**
   * Register a channel adapter.
   * @param {import('./channel-adapters/base.js').ChannelAdapter} adapter
   */
  registerAdapter(adapter) {
    this._adapters.set(adapter.name, adapter);
  }

  /**
   * List channels that are enabled and ready to send.
   * @returns {string[]}
   */
  getAvailableChannels() {
    return [...this._adapters.entries()]
      .filter(([, adapter]) => adapter.isEnabled())
      .map(([name]) => name);
  }

  /**
   * Whether any channel is available for sending.
   * @returns {boolean}
   */
  isEnabled() {
    return this.getAvailableChannels().length > 0;
  }

  /**
   * Read the system_notification action tier from advanced-settings.json.
   * @returns {'autonomous'|'approval_required'|'blocked'}
   */
  getAuthorizationTier() {
    const settings = readJsonFile(
      path.join(this._configDir, 'advanced-settings.json'),
      {}
    );
    return settings.action_tiers?.system_notification || 'autonomous';
  }

  /**
   * Read notification config for a specific channel from channels-config.json.
   * @param {string} channelName
   * @returns {object|null}
   */
  _getChannelNotificationConfig(channelName) {
    const config = readJsonFile(
      path.join(this._configDir, 'channels-config.json'),
      {}
    );
    return config[channelName]?.notifications || null;
  }

  /**
   * Get the effective rate limit (uses first channel config found, else default).
   * @returns {number}
   */
  _getRateLimit() {
    for (const channelName of this._adapters.keys()) {
      const notifConfig = this._getChannelNotificationConfig(channelName);
      if (notifConfig?.rate_limit_per_minute) {
        return notifConfig.rate_limit_per_minute;
      }
    }
    return this._defaultRateLimitPerMinute;
  }

  /**
   * Check rate limit. Throws if exceeded.
   */
  _checkRateLimit() {
    const now = Date.now();
    const windowMs = 60 * 1000;
    const limit = this._getRateLimit();

    // Prune entries older than 1 minute
    this._sendLog = this._sendLog.filter(ts => now - ts < windowMs);

    if (this._sendLog.length >= limit) {
      throw httpError(`Rate limit exceeded: ${limit} notifications per minute`, 429);
    }

    this._sendLog.push(now);
  }

  /**
   * Send a message or file to a specific channel (or default channel).
   *
   * @param {string|null} channel - Channel name, or null for first available
   * @param {string|number|null} chatId - Target chat ID, or null for channel default
   * @param {object} payload
   * @param {string} [payload.message] - Text message to send
   * @param {string} [payload.filePath] - Absolute path to file to send
   * @param {string} [payload.caption] - Caption for file sends
   * @param {object} [payload.replyMarkup] - Telegram `reply_markup` (inline keyboard) for a text send
   * @returns {Promise<{ messageId: number|null }>} the sent message's id, when the channel reports one
   */
  async send(channel, chatId, { message, filePath, caption, replyMarkup } = {}) {
    const tier = this.getAuthorizationTier();
    if (tier === 'blocked') {
      throw httpError('Notifications are blocked by system_notification action tier', 403);
    }

    this._checkRateLimit();

    const adapter = channel
      ? this._adapters.get(channel)
      : [...this._adapters.values()].find(a => a.isEnabled());

    if (!adapter || !adapter.isEnabled()) {
      throw httpError(`Channel "${channel || 'default'}" is not available`, 503);
    }

    let sent;
    if (filePath) {
      sent = await adapter.sendDocument(chatId, filePath, caption || '');
    } else if (message) {
      sent = replyMarkup
        ? await adapter.sendMessage(chatId, message, { reply_markup: replyMarkup })
        : await adapter.sendMessage(chatId, message);
    } else {
      throw httpError('Either message or filePath is required', 400);
    }
    return { messageId: sent?.message_id ?? null };
  }

  /**
   * Send a structured task result notification to all enabled channels.
   * Filters by priority and completion/failure status per channel config.
   *
   * @param {object} task - Task object with name, content, priority, path
   * @param {object} taskResult - Result object with status, failureReason, etc.
   * @param {string} outputDir - Path to task output directory
   * @returns {Promise<void>}
   */
  async notifyTaskResult(task, taskResult, outputDir) {
    const tier = this.getAuthorizationTier();
    if (tier === 'blocked') return;

    for (const [channelName, adapter] of this._adapters) {
      if (!adapter.isEnabled()) continue;

      const notifConfig = this._getChannelNotificationConfig(channelName);
      if (!notifConfig?.enabled) continue;

      // Priority filter
      const priority = task.priority || 'Medium';
      if (notifConfig.notify_priorities?.length &&
          !notifConfig.notify_priorities.includes(priority)) {
        continue;
      }

      // Completion vs failure filter
      const isFailure = taskResult?.status === 'Failed';
      if (isFailure && !notifConfig.notify_on_task_failure) continue;
      if (!isFailure && !notifConfig.notify_on_task_complete) continue;

      const chatId = adapter.getDefaultChatId();
      if (!chatId) continue;

      const text = formatTaskNotification(task, taskResult);

      try {
        this._checkRateLimit();
        await adapter.sendMessage(chatId, text);
      } catch (err) {
        console.error(`[Notification] Failed to send to ${channelName}: ${err.message}`);
      }
    }
  }
}

/**
 * Generic one-off Telegram push, used by the `notify` agent tool (so a
 * scheduled prompt-task with no live channel can reach the user) and available
 * for other proactive senders. Guards on the telegram channel config + the
 * `system_notification` action tier, then sends. NEVER throws -- returns
 * { sent, reason?, chatId? }. `opts.sendImpl(chatId, text)` is a test seam
 * (default = real Grammy send). `opts.chatId` overrides the configured default.
 */
export async function sendTelegramMessage(configDir, text, opts = {}) {
  const channelsConfig = readJsonFile(path.join(configDir, 'channels-config.json'), null);
  const tg = channelsConfig?.telegram;
  if (!tg?.enabled || !tg?.bot_token) return { sent: false, reason: 'telegram-disabled' };
  const chatId = opts.chatId || tg?.notifications?.default_chat_id;
  if (!chatId) return { sent: false, reason: 'no-chat-id' };

  // Action-tier gate -- default to blocked on unreadable config (fail-safe).
  const advancedSettings = readJsonFile(path.join(configDir, 'advanced-settings.json'), null);
  const tier = advancedSettings?.action_tiers?.system_notification;
  if (!tier || tier === 'blocked') return { sent: false, reason: 'blocked' };

  try {
    const send = opts.sendImpl || (async (cid, t) => {
      const { Bot } = await import('grammy');
      const bot = new Bot(tg.bot_token);
      await bot.api.sendMessage(cid, t);
    });
    await send(chatId, text);
    return { sent: true, chatId };
  } catch (err) {
    return { sent: false, reason: err.message };
  }
}
