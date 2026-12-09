/**
 * whatsapp-voice.js -- turn a WhatsApp voice note into text.
 *
 * Uses the SAME shared STTService the live voice path uses (one model, one
 * worker), and the capture pipeline's ffmpeg seams (`capture-media.js`) to
 * decode the Opus note to PCM16 16 kHz mono. The note is decoded in fixed
 * windows because one `sttService.transcribe` request is bounded by
 * REQUEST_TIMEOUT_MS, and a request that overruns it makes the watchdog kill
 * and respawn the live worker -- a long note sent whole would deafen the
 * dashboard's microphone for the respawn.
 *
 * Language: the live worker's model, i.e. the dashboard's voice language
 * (English parakeet on an `en*` setting). A note in another language comes
 * back as whatever that model makes of it.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { probeDurationMs, decodeWindow } from './capture-media.js';
import { TRANSCRIBE_WINDOW_MS } from './stt-service.js';

export const VOICE_WINDOW_MS = TRANSCRIBE_WINDOW_MS;

/**
 * @param {Buffer} audio - the downloaded voice note (any container ffmpeg reads)
 * @param {{ sttService: any, probe?: typeof probeDurationMs, decode?: typeof decodeWindow, windowMs?: number }} deps
 * @returns {Promise<string>} the transcript, '' when no window held any words
 */
export async function transcribeVoiceNote(audio, { sttService, probe = probeDurationMs, decode = decodeWindow, windowMs = VOICE_WINDOW_MS }) {
  if (!sttService) throw new Error('server speech-to-text is not available');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-voice-'));
  const file = path.join(dir, 'note.ogg');
  try {
    fs.writeFileSync(file, audio);
    const durationMs = await probe(file);
    const parts = [];
    for (let start = 0; start < durationMs; start += windowMs) {
      const pcm = await decode(file, start, Math.min(start + windowMs, durationMs));
      const { text } = await sttService.transcribe(pcm, pcm.length / 2);
      if (text && text.trim()) parts.push(text.trim());
    }
    return parts.join(' ');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
