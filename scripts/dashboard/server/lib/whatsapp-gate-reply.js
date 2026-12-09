// exsecai-ralph-icm gate replies are read by its runner from the archive (whatsapp.db).
// The chat agent must not answer them: it never sees the quoted gate text (spec E3, 2026-10-16).
import { extractMessageText } from './whatsapp-store.js';

export const GATE_TAG = /\[gate [^\]]*#[a-z0-9]{4}\]/;

export function isGateReply(msg) {
  const quoted = msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  if (!quoted) return false;
  return GATE_TAG.test(extractMessageText({ message: quoted }) || '');
}
