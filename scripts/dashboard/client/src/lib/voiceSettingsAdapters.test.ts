import { VOICE_CAPTURE_DEFAULTS, VOICE_ROUTING_DEFAULTS } from './voiceDefaults';
import { describe, it, expect } from 'vitest';
import {
  sttFromConfig, sttPatch,
  ttsFromConfig, ttsPatch,
  phoenixFromConfig, phoenixPatch,
} from './voiceSettingsAdapters';
import type { VoiceConfig } from './api/voice';

const CONFIG: VoiceConfig = {
  language: 'es-ES',
  model: 'nemotron-3.5-asr-streaming-0.6b',
  input: {
    defaultMode: 'auto-send', vadMode: 'push-to-talk',
    preRecordingBufferMs: 750, silenceAfterSpeechMs: 900, vadSensitivity: 65,
    noiseSuppression: false, echoCancellation: true, autoGainControl: false,
    sttDevice: 'cpu',
  },
  wake: {
    listener: 'dev-desktop', threshold: 0.72, engine: 'openwakeword', phrases: ['hey jarvis', 'computer'], endpoint: 'vad',
    bargeIn: true, quickRearm: false, words: { hey_jarvis: 'general' },
  },
  endpoint: {
    mode: 'smartturn', threshold: 0.6, maxWaitMs: 6000,
    phrases: ['over to you', 'send it', 'go ahead', 'over'], maxTurnMs: 300000,
  },
  output: { enabled: true, backend: 'kokoro', voice: 'am_puck', pocketVoice: 'alba', speed: 1.25, volume: 40, autoplay: false, autoplayMode: 'final' },
  capture: VOICE_CAPTURE_DEFAULTS,
  routing: VOICE_ROUTING_DEFAULTS,
  terminal: { earlyStop: true, speakCommand: true, readLines: 15, readMaxChars: 1500 },
  desk: {
    enabled: false, hotkey: 'numpad_multiply', cues: 'marimba', prerollMs: 400, maxSeconds: 120,
    stop: 'hold', output: 'paste', headsetEnabled: false, headsetStop: 'toggle', headsetOutput: 'paste', silenceMs: 1500,
    chatEnabled: false, chatHotkey: 'ctrl+numpad_multiply', chatStop: 'hold', chatOutput: 'agent',
    chatTarget: 'general', chatConversation: 'continue',
  },
};

describe('voice settings adapters (server config <-> legacy hook shapes)', () => {
  it('presents STT settings in the shape useSTT/VoiceInput already consume', () => {
    const s = sttFromConfig(CONFIG);
    expect(s.vadMode).toBe('push-to-talk');
    expect(s.defaultMode).toBe('auto-send');
    expect(s.preRecordingBufferMs).toBe(750);
    expect(s.silenceAfterSpeechMs).toBe(900);
    expect(s.vadSensitivity).toBe(65);
    expect(s.noiseSuppression).toBe(false);
    expect(s.echoCancellation).toBe(true);
    expect(s.autoGainControl).toBe(false);
  });

  it('always pins engineId to server-stt, whatever the server says', () => {
    // There is one STT engine. A stale value must never resurrect a removed one.
    expect(sttFromConfig(CONFIG).engineId).toBe('server-stt');
  });

  it('turns an STT partial into an input-only patch', () => {
    expect(sttPatch({ vadMode: 'auto' })).toEqual({ input: { vadMode: 'auto' } });
    expect(sttPatch({ vadSensitivity: 10, noiseSuppression: true }))
      .toEqual({ input: { vadSensitivity: 10, noiseSuppression: true } });
  });

  it('never sends engineId back to the server', () => {
    expect(sttPatch({ engineId: 'server-stt', vadMode: 'auto' }))
      .toEqual({ input: { vadMode: 'auto' } });
  });

  it('presents TTS settings with autoplay renamed back to autoPlay', () => {
    const t = ttsFromConfig(CONFIG);
    expect(t).toEqual({
      enabled: true, backend: 'kokoro', autoPlay: false, autoplayMode: 'final', voice: 'am_puck', speed: 1.25, volume: 40,
    });
  });

  it('carries the backend through, because the surface decides who speaks with it', () => {
    // Phase 5: 'browser' means speechSynthesis on this device, 'kokoro' means the
    // server synthesizes. ChatPanel and AgentLane read it from here.
    expect(ttsFromConfig({ ...CONFIG, output: { ...CONFIG.output, backend: 'browser' } }).backend)
      .toBe('browser');
  });

  it('turns a TTS partial into an output-only patch, renaming autoPlay', () => {
    expect(ttsPatch({ autoPlay: true })).toEqual({ output: { autoplay: true } });
    expect(ttsPatch({ enabled: false, volume: 5 }))
      .toEqual({ output: { enabled: false, volume: 5 } });
    expect(ttsPatch({ autoplayMode: 'final' })).toEqual({ output: { autoplayMode: 'final' } });
    expect(ttsPatch({ backend: 'kokoro' })).toEqual({ output: { backend: 'kokoro' } });
  });

  it('presents Phoenix settings with the names that hook already exposes', () => {
    // No `enabled`: the hands-free switch is a LEASE naming one device
    // (wake.listener), which this boolean-shaped view cannot express and must not
    // pretend to. useWakeAgent writes it through useVoiceConfig instead.
    expect(phoenixFromConfig(CONFIG)).toEqual({
      wakeThreshold: 0.72, bargeInEnabled: true,
      wakeEngine: 'openwakeword', wakePhrases: ['hey jarvis', 'computer'],
      wakeWords: CONFIG.wake.words,
    });
  });

  it('turns a Phoenix partial into a wake-only patch, renaming both fields', () => {
    expect(phoenixPatch({ wakeThreshold: 0.4 })).toEqual({ wake: { threshold: 0.4 } });
    expect(phoenixPatch({ bargeInEnabled: true })).toEqual({ wake: { bargeIn: true } });
    expect(phoenixPatch({ wakeEngine: 'sherpa' })).toEqual({ wake: { engine: 'sherpa' } });
    expect(phoenixPatch({ wakePhrases: ['hey jarvis'] })).toEqual({ wake: { phrases: ['hey jarvis'] } });
    expect(phoenixPatch({ wakeWords: { hey_phoenix: 'general' } })).toEqual({ wake: { words: { hey_phoenix: 'general' } } });
  });

  it('an empty partial produces an empty patch, not a full overwrite', () => {
    // The server MERGES, so an empty section must not be sent as a reset.
    expect(sttPatch({})).toEqual({});
    expect(ttsPatch({})).toEqual({});
    expect(phoenixPatch({})).toEqual({});
  });
});
