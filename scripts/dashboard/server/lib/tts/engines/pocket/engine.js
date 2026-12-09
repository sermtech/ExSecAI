/**
 * Pocket TTS adapter (layer L3): the SpeechEngine port over `pocket-tts.exe serve`.
 *
 * One server process per language model, started on first use through an
 * injected factory (a LocalServerProcess in production, a fake in tests). Each
 * spoken piece is one `POST /tts`; the WAV stream is decoded, its edge silence
 * trimmed like kokoro's, and yielded as PCM16 chunks. The shared policies give
 * it the same lane, idle release and stall-aware hang deadline as kokoro.
 *
 * Measured facts this relies on (phase 0, 2026-10-30): dropping the request
 * stops generation (so barge-in is an abort, not a kill); the server is serial
 * (so the priority lane is needed); there is no speed control.
 */
import { SERVER_TTS_ENGINES, POCKET_VOICES, SPEECH_LANGUAGE_AUTO, pocketModelForCode } from '../../../../../../core/tts-engines.js';
import { detectSpeechLanguage } from '../../../../../../core/speech-language.js';
import { TtsError, abortError } from '../../contract.js';
import { PriorityLane } from '../../policies/priority-lane.js';
import { IdleRelease } from '../../policies/idle-release.js';
import { deadlineEach } from '../../policies/live-deadline.js';
import { createEdgeTrimmer } from '../../policies/edge-silence.js';
import { collectToWav } from '../../policies/collect.js';
import { createWavDecoder } from './wav-stream.js';
import { streamTts } from './tts-client.js';

const DEFAULT_MODEL = 'english';

/**
 * @typedef {{ ensure: () => Promise<string>, kill: (reason: string) => void }} PocketServer
 */

/**
 * `ensureBinary` throws TtsError ENGINE_NOT_INSTALLED when the exe is missing.
 * @param {{
 *   ensureBinary: () => Promise<void>,
 *   makeServer: (model: string) => PocketServer,
 *   isAllowed?: () => boolean,
 *   idleMs?: number,
 *   synthTimeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} deps
 * @returns {import('../../contract.js').SpeechEngine}
 */
export function createPocketEngine({
  ensureBinary, makeServer, isAllowed = () => true, idleMs = 0, synthTimeoutMs = 30_000, fetchImpl,
}) {
  /** @type {Map<string, PocketServer>} */
  const servers = new Map();
  let ready = false;
  let shutdown = false;
  let currentVoice = 'alba';

  /**
   * English plus at most one other model resident: a new language releases the
   * previous OTHER one's server. English stays because the cues and most replies
   * are English, and in auto mode a German reply must not kill the server a cue
   * render is using (nor restart it on every switch back).
   */
  const serverFor = (model) => {
    if (!servers.has(model)) {
      for (const [other, s] of servers) {
        if (other === DEFAULT_MODEL) continue;
        s.kill(`language changed to ${model}`);
        servers.delete(other);
      }
      servers.set(model, makeServer(model));
    }
    return servers.get(model);
  };

  /** Auto mode: the language last spoken, kept while a piece is too short to tell. */
  let autoModel = DEFAULT_MODEL;
  /** @param {string | undefined} language @param {string} text */
  const modelFor = (language, text) => {
    if (language !== SPEECH_LANGUAGE_AUTO) return language || DEFAULT_MODEL;
    const code = detectSpeechLanguage(text);
    if (code) autoModel = pocketModelForCode(code);
    return autoModel;
  };

  /** @param {{ voice?: string, speed?: number }} opts */
  function check({ voice, speed }) {
    if (speed !== undefined && speed !== 1) {
      throw new TtsError('SPEED_UNSUPPORTED', `Pocket TTS has no speed control; asked for speed ${speed}`);
    }
    if (voice !== undefined && !POCKET_VOICES.includes(voice)) {
      throw new TtsError('VOICE_UNKNOWN', `Pocket TTS has no voice "${voice}"`);
    }
  }

  /** @param {any} err */
  const typed = (err) => (err instanceof TtsError || err?.name === 'AbortError'
    ? err : new TtsError('ENGINE_CRASHED', `pocket: ${err?.message || err}`));

  /**
   * @param {string} text
   * @param {{ voice?: string, language?: string, trim: boolean }} opts
   * @param {AbortSignal} [signal]
   */
  async function* speak(text, { voice, language, trim }, signal) {
    const server = serverFor(modelFor(language, text));
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const baseUrl = await server.ensure();
      const bytes = deadlineEach(
        streamTts({ baseUrl, text, voice: voice || currentVoice, signal: ac.signal, fetchImpl }),
        synthTimeoutMs,
        () => { ac.abort(); server.kill('hung'); },
        () => new TtsError('ENGINE_HUNG', `Pocket TTS unresponsive after ${synthTimeoutMs / 1000}s; server killed`),
      );
      const decoder = createWavDecoder();
      let trimmer = null;
      const out = (pcm) => ({ audio: new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), sampleRate: decoder.sampleRate, text });
      for await (const b of bytes) {
        for (const pcm of decoder.push(b)) {
          if (trim && !trimmer) trimmer = createEdgeTrimmer(decoder.sampleRate);
          for (const piece of trim ? trimmer.push(pcm) : [pcm]) {
            if (piece.length) { idle.arm(); yield out(piece); }
          }
        }
      }
      decoder.end();
      for (const piece of trimmer ? trimmer.end() : []) if (piece.length) yield out(piece);
    } catch (err) {
      if (signal?.aborted && err?.name === 'AbortError') return; // the caller's own cancel
      throw typed(err);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      ac.abort();
    }
  }

  /**
   * One-shot WAV. An abort REJECTS even when some audio already arrived: a clipped
   * file resolved as success would be stored as a finished cue and never redone.
   * @param {string} text
   * @param {{ voice?: string, language?: string }} opts
   * @param {AbortSignal} [signal]
   */
  async function oneShot(text, opts, signal) {
    let wav;
    try {
      wav = await collectToWav(speak(text, { ...opts, trim: false }, signal));
    } catch (err) {
      if (signal?.aborted) throw abortError('TTS synthesis aborted; result discarded');
      throw err;
    }
    if (signal?.aborted) throw abortError('TTS synthesis aborted; result discarded');
    return wav;
  }

  const lane = new PriorityLane(oneShot);
  const idle = new IdleRelease(idleMs, (reason) => engine.release(reason));

  const engine = {
    id: 'pocket',
    capabilities: SERVER_TTS_ENGINES.pocket,
    get isReady() { return ready; },
    get currentVoice() { return currentVoice; },

    /** @param {{ voice?: string, language?: string }} [opts] */
    async start({ voice, language } = {}) {
      if (shutdown) throw new TtsError('ENGINE_CRASHED', 'Pocket TTS is shut down');
      if (!isAllowed()) throw new TtsError('ENGINE_DISABLED', 'TTS is disabled in Voice settings');
      check({ voice });
      await ensureBinary();
      try {
        // Auto warms the language last spoken (English until a reply says otherwise).
        await serverFor(modelFor(language, '')).ensure();
      } catch (err) {
        throw typed(err);
      }
      if (voice) currentVoice = voice;
      ready = true;
      idle.arm();
    },

    listVoices() {
      return [...POCKET_VOICES];
    },

    /** Every pocket voice speaks every pocket language, so one group. */
    voiceGroup() {
      return 'Pocket TTS voices';
    },

    /**
     * @param {string} text
     * @param {{ voice?: string, speed?: number, language?: string }} [opts]
     * @param {AbortSignal} [signal]
     */
    async *stream(text, { voice, speed, language } = {}, signal) {
      check({ voice, speed });
      if (!ready) throw new TtsError('ENGINE_CRASHED', 'Pocket TTS is not started');
      yield* lane.runLiveStream(() => speak(text, { voice, language, trim: true }, signal));
    },

    /**
     * @param {string} text
     * @param {{ voice?: string, speed?: number, language?: string, priority?: 'live' | 'background' }} [opts]
     * @param {AbortSignal} [signal]
     */
    async synthesize(text, { voice, speed, language, priority = 'live' } = {}, signal) {
      check({ voice, speed });
      if (!ready) throw new TtsError('ENGINE_CRASHED', 'Pocket TTS is not started');
      if (signal?.aborted) throw abortError('TTS synthesis aborted before dispatch');
      // One-shot audio is untrimmed, as kokoro's is (cue renders).
      if (priority === 'background') return lane.enqueueBackground(text, { voice, language }, signal);
      return lane.runLive(() => oneShot(text, { voice, language }, signal));
    },

    release(reason) {
      lane.drop(`Pocket TTS released (${reason})`);
      idle.cancel();
      for (const s of servers.values()) s.kill(reason);
      servers.clear();
      ready = false;
    },

    shutdown() {
      shutdown = true;
      engine.release('shutdown');
    },
  };
  return engine;
}
