/**
 * Speech engines on the client: RE-EXPORT ONLY of `scripts/core/tts-engines.js`,
 * the one table the server also reads (see `endword.ts` for why a re-export and
 * not a mirror). Facts that need the server -- an engine's voice catalogue and
 * which engine is active -- come from `GET /api/tts/engines` (`getTtsEngines`),
 * never from a copy here.
 */
import { isServerTts } from '../../../../core/tts-engines.js';
import type { ServerEngineId } from '../../../../core/tts-engines.js';

export {
  SERVER_TTS_ENGINES, DEFAULT_SERVER_ENGINE, DEFAULT_POCKET_VOICE, isServerTts,
} from '../../../../core/tts-engines.js';
export type { ServerEngineId, ServerTtsEngineInfo } from '../../../../core/tts-engines.js';

/** Who speaks: this device's own voice, or a server engine. */
export type TtsBackend = 'browser' | ServerEngineId;

/** Narrowing form of isServerTts, for code that then needs the engine id. */
export function isServerEngine(backend: TtsBackend): backend is ServerEngineId {
  return isServerTts(backend);
}
