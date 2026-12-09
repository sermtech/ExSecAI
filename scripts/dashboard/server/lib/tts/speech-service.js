/**
 * The speech FACADE (layer L4, docs/plans/2026-10-29-pocket-tts-rust-engine.md).
 *
 * It exposes the API every caller already used on TTSService -- start, isReady,
 * synthesize, synthesizeStream, listVoices, isAllowed, currentVoice, release,
 * shutdown -- so chat, live assist, the workspace dock, Telegram, cue renders and
 * the REST routes keep their logic. Underneath, every call goes to the engine
 * `settings()` selects NOW (voice.json, the one source), with that engine's voice,
 * speed and language unless the caller names its own. Engines are injected; this
 * file imports no adapter.
 */
import { SERVER_TTS_ENGINES } from '../../../../core/tts-engines.js';
import { assertSpeechEngine } from './contract.js';

/**
 * @param {{
 *   engines: Record<string, import('./contract.js').SpeechEngine>,
 *   settings: () => { engine: string, voice: string, speed: number, language: string },
 *   isAllowed: () => boolean,
 * }} deps
 */
export function createSpeechService({ engines, settings, isAllowed }) {
  const declared = Object.keys(SERVER_TTS_ENGINES).sort();
  const wired = Object.keys(engines).sort();
  if (declared.join() !== wired.join()) {
    throw new Error(`speech engines wired (${wired.join(', ')}) differ from those declared in core/tts-engines.js (${declared.join(', ')})`);
  }
  for (const e of Object.values(engines)) assertSpeechEngine(e);

  /** @type {string | null} the engine the last call used */
  let lastId = null;

  /**
   * The engine for THIS call; releases the previous one when the selection
   * changed, so a switch in Settings never leaves two models resident.
   * @param {{ voice?: string, speed?: number }} [opts]
   */
  function use(opts = {}) {
    const s = settings();
    const engine = engines[s.engine];
    if (lastId && lastId !== s.engine && engines[lastId].isReady) {
      engines[lastId].release(`engine switched to ${s.engine}`);
    }
    lastId = s.engine;
    return { engine, voice: opts.voice ?? s.voice, speed: opts.speed ?? s.speed, language: s.language };
  }

  /** A state query must not throw: start() reports an unresolvable setting. */
  function selectedOrNull() {
    try { return engines[settings().engine]; } catch { return null; }
  }

  return {
    get isAllowed() { return isAllowed(); },
    get isReady() { return selectedOrNull()?.isReady ?? false; },
    get currentVoice() {
      try { return settings().voice; } catch { return undefined; }
    },

    /** @param {string} [voice] */
    async start(voice) {
      const r = use({ voice });
      await r.engine.start({ voice: r.voice, language: r.language });
    },

    listVoices() {
      return selectedOrNull()?.listVoices() ?? [];
    },

    /** @param {string} voice */
    voiceGroup(voice) {
      return selectedOrNull()?.voiceGroup(voice) ?? '';
    },

    /**
     * @param {string} text
     * @param {{ voice?: string, speed?: number, priority?: 'live' | 'background', signal?: AbortSignal }} [opts]
     */
    async synthesize(text, { voice, speed, priority, signal } = {}) {
      const r = use({ voice, speed });
      const opts = { voice: r.voice, speed: r.speed, language: r.language };
      if (priority) opts.priority = priority;
      return r.engine.synthesize(text, opts, signal);
    },

    /**
     * @param {string} text
     * @param {{ voice?: string, speed?: number }} [opts]
     */
    async *synthesizeStream(text, { voice, speed } = {}) {
      const r = use({ voice, speed });
      yield* r.engine.stream(text, { voice: r.voice, speed: r.speed, language: r.language });
    },

    /** @param {string} reason */
    release(reason) {
      for (const e of Object.values(engines)) e.release(reason);
    },

    shutdown() {
      for (const e of Object.values(engines)) e.shutdown();
    },

    /**
     * What would speak a call with these options: the parts of a cache key.
     * @param {{ voice?: string, speed?: number }} [opts]
     */
    resolve(opts = {}) {
      const s = settings();
      return { engine: s.engine, voice: opts.voice ?? s.voice, speed: opts.speed ?? s.speed, language: s.language };
    },

    /** Everything the client may know about engines (GET /api/tts/engines). */
    engines() {
      const active = selectedOrNull()?.id;
      return Object.values(engines).map((e) => ({
        id: e.id,
        label: e.capabilities.label,
        capabilities: e.capabilities,
        voices: e.listVoices().map((id) => ({ id, group: e.voiceGroup(id) })),
        active: e.id === active,
      }));
    },
  };
}
