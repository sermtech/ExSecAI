import type {
  TelegramConfig,
  TelegramTestResult,
  WhatsAppConfig,
  WhatsAppTestResult,
  WhatsAppPairingResponse,
} from '../types';
import { fetchJSON, BASE, JSON_HEADERS } from './base';

// Channels
export const fetchTelegramConfig = () => fetchJSON<TelegramConfig>(`${BASE}/channels/telegram`);
export const updateTelegramConfig = (config: Partial<TelegramConfig>) =>
  fetchJSON<{ ok: boolean; config: TelegramConfig }>(`${BASE}/channels/telegram`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(config),
  });
export const testTelegramConnection = (botToken?: string) =>
  fetchJSON<TelegramTestResult>(`${BASE}/channels/telegram/test`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(botToken ? { bot_token: botToken } : {}),
  });

// WhatsApp channel
export const fetchWhatsAppConfig = () => fetchJSON<WhatsAppConfig>(`${BASE}/channels/whatsapp`);
export const updateWhatsAppConfig = (config: Partial<WhatsAppConfig>) =>
  fetchJSON<{ ok: boolean; config: WhatsAppConfig }>(`${BASE}/channels/whatsapp`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(config),
  });
export const testWhatsAppConnection = () =>
  fetchJSON<WhatsAppTestResult>(`${BASE}/channels/whatsapp/test`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({}),
  });

// WhatsApp device pairing (Settings > WhatsApp > Link device)
export const fetchWhatsAppPairing = () =>
  fetchJSON<WhatsAppPairingResponse>(`${BASE}/channels/whatsapp/pairing`);
export const startWhatsAppPairing = () =>
  fetchJSON<WhatsAppPairingResponse>(`${BASE}/channels/whatsapp/pairing`, { method: 'POST' });
export const cancelWhatsAppPairing = () =>
  fetchJSON<WhatsAppPairingResponse>(`${BASE}/channels/whatsapp/pairing`, { method: 'DELETE' });
