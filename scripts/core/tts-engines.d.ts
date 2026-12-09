/**
 * Types for `tts-engines.js`, hand-written for the same reason `endword.d.ts`
 * is: the client imports the ONE engine table without widening `allowJs` across
 * the whole client tsconfig.
 */

export interface ServerTtsEngineInfo {
  readonly label: string;
  /** Whether the engine honours a speed other than 1.0. */
  readonly speed: boolean;
  readonly languages: readonly string[];
  readonly cloning: boolean;
  /** The voice.json `output` field that holds this engine's voice. */
  readonly voiceField: 'voice' | 'pocketVoice';
}

export type ServerEngineId = 'kokoro' | 'pocket';

export declare const SERVER_TTS_ENGINES: Readonly<Record<ServerEngineId, ServerTtsEngineInfo>>;
export declare const DEFAULT_SERVER_ENGINE: 'pocket';
export declare const POCKET_VOICES: readonly string[];
export declare const DEFAULT_POCKET_VOICE: 'alba';
export declare const POCKET_MODEL_IDS: readonly string[];

export declare class TtsError extends Error {
  constructor(code: string, message: string);
  code: string;
}

export declare function isServerTts(backend: string): boolean;
export declare function pocketModelFor(language?: string): string;
export declare function resolveServerEngine(
  output: { backend: string; voice?: string; pocketVoice?: string; speed?: number },
  language?: string,
): { engine: ServerEngineId; voice: string; speed: number; language: string };
