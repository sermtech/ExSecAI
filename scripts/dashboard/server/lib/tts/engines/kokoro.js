/**
 * Kokoro adapter (layer L3): the existing TTSService, unchanged, behind the
 * SpeechEngine port. TTSService stays the kokoro implementation -- pool, IPC,
 * respawn, breaker, watchdog -- and this file only translates.
 */
import { SERVER_TTS_ENGINES } from '../../../../../core/tts-engines.js';
import { TtsError } from '../contract.js';

/**
 * Anything kokoro throws that is not already typed is a crashed or failed
 * worker; the message is kept. An AbortError is the caller's own cancel and
 * passes through as is.
 * @param {any} err
 */
function typed(err) {
  if (err instanceof TtsError || err?.name === 'AbortError') return err;
  return new TtsError('ENGINE_CRASHED', err?.message || String(err));
}

/**
 * A Kokoro voice ID's language label (moved from routes/realtime/tts.js, 2026-10-30).
 * Voice IDs follow the pattern: {lang_code}_{name}
 * e.g., af_heart -> Afrikaans, am_adam -> American English, bf_emma -> British English
 */
function kokoroVoiceGroup(voiceId) {
  const prefix = voiceId.slice(0, 2);
  const langMap = {
    af: 'American English (Female)',
    am: 'American English (Male)',
    bf: 'British English (Female)',
    bm: 'British English (Male)',
    ef: 'Spanish (Female)',
    em: 'Spanish (Male)',
    ff: 'French (Female)',
    fm: 'French (Male)',
    hf: 'Hindi (Female)',
    hm: 'Hindi (Male)',
    if: 'Italian (Female)',
    im: 'Italian (Male)',
    jf: 'Japanese (Female)',
    jm: 'Japanese (Male)',
    pf: 'Portuguese (Female)',
    pm: 'Portuguese (Male)',
    zf: 'Chinese (Female)',
    zm: 'Chinese (Male)',
  };
  return langMap[prefix] || prefix;
}

/**
 * @param {import('../../tts-service.js').TTSService} tts
 * @returns {import('../contract.js').SpeechEngine}
 */
export function createKokoroEngine(tts) {
  return {
    id: 'kokoro',
    capabilities: SERVER_TTS_ENGINES.kokoro,
    get isReady() { return tts.isReady; },
    get currentVoice() { return tts.currentVoice; },

    async start({ voice } = {}) {
      try { await tts.start(voice); } catch (err) { throw typed(err); }
    },

    listVoices() {
      return tts.listVoices();
    },

    voiceGroup(voice) {
      return kokoroVoiceGroup(voice);
    },

    /**
     * Breaking out of TTSService's stream sends the worker its abort, which stops
     * it before the next sentence; so an abort here breaks at the next chunk.
     */
    async *stream(text, { voice, speed } = {}, signal) {
      try {
        for await (const chunk of tts.synthesizeStream(text, { voice, speed })) {
          if (signal?.aborted) return;
          yield chunk;
        }
      } catch (err) {
        throw typed(err);
      }
    },

    async synthesize(text, { voice, speed, priority } = {}, signal) {
      try {
        return await tts.synthesize(text, { voice, speed, priority, signal });
      } catch (err) {
        throw typed(err);
      }
    },

    release(reason) { tts.release(reason); },
    shutdown() { tts.shutdown(); },
  };
}
