import fs from 'fs';
import path from 'path';
import { ChannelAdapter } from './base.js';
import { buildOutboundContent } from '../whatsapp-media.js';

/**
 * WhatsApp outbound notification adapter.
 *
 * Uses a Baileys WASocket to send messages and files to WhatsApp chats. The
 * socket connects asynchronously after boot, so the adapter holds a GETTER and
 * reads the live socket on every call; capturing it at construction meant the
 * adapter was never registered and, once registered, would stay socketless.
 */
export class WhatsAppAdapter extends ChannelAdapter {
  /**
   * @param {() => (object|null)} getSock - returns the live Baileys WASocket, or null
   * @param {string} configDir - Path to CONFIG/ directory
   */
  constructor(getSock, configDir) {
    super();
    if (typeof getSock !== 'function') throw new Error('WhatsAppAdapter: getSock must be a function');
    this._getSock = getSock;
    this._configDir = configDir;
  }

  get name() {
    return 'whatsapp';
  }

  isEnabled() {
    return !!this._getSock()?.user;
  }

  /**
   * Read the whatsapp notifications config from channels-config.json.
   * @returns {object|null}
   */
  _getNotificationConfig() {
    try {
      const configPath = path.join(this._configDir, 'channels-config.json');
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return config.whatsapp?.notifications || null;
    } catch {
      return null;
    }
  }

  getDefaultChatId() {
    return this._getNotificationConfig()?.default_chat_id || null;
  }

  /**
   * Resolve chat ID: use provided value or fall back to default.
   * Normalizes phone numbers to WhatsApp JID format.
   * @param {string|null} chatId
   * @returns {string}
   */
  _resolveChat(chatId) {
    const resolved = chatId || this.getDefaultChatId();
    if (!resolved) {
      throw new Error('No chat ID provided and no default_chat_id configured for WhatsApp');
    }
    return normalizeJid(String(resolved));
  }

  _liveSock() {
    const sock = this._getSock();
    if (!sock) throw new Error('WhatsApp is not connected: no live socket');
    return sock;
  }

  async sendMessage(chatId, text, _opts = {}) {
    await this._liveSock().sendMessage(this._resolveChat(chatId), { text });
  }

  async sendDocument(chatId, filePath, caption = '', _opts = {}) {
    const sock = this._liveSock();
    const jid = this._resolveChat(chatId);
    const buffer = fs.readFileSync(filePath);
    await sock.sendMessage(jid, buildOutboundContent({ buffer, fileName: path.basename(filePath), caption }));
  }
}

/**
 * Normalize a phone number or JID to WhatsApp JID format.
 * Plain phone number "15551234567" -> "15551234567@s.whatsapp.net"
 * Already a JID -> returned as-is.
 * @param {string} value
 * @returns {string}
 */
export function normalizeJid(value) {
  if (!value) return value;
  if (value.includes('@')) return value;
  // Strip leading '+' and spaces
  const digits = value.replace(/^\+/, '').replace(/\s/g, '');
  return `${digits}@s.whatsapp.net`;
}
