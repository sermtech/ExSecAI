/**
 * The headset's middle button toggles the composer microphone on a BROWSER device
 * (docs/plans/2026-10-21-headset-button.md; the PC path is the desk helper).
 *
 * A web page cannot read a headset button directly. What it CAN do is become the
 * "now playing" media session: once the page is playing audio and has registered
 * Media Session action handlers, the OS routes play / pause / stop to it. So
 * arming plays a looping SILENT `<audio>` (iOS needs a media element to be the
 * session -- inferred, not measured) and every action becomes one press. Desktop
 * browsers may deliver the same button as a `MediaPlayPause` keydown instead, so
 * that is a press too, and the debounce collapses a button that arrives as both.
 *
 * Active only on a device whose capture-device registry entry says
 * `headset.enabled` (useDeviceHeadsetSettings): every other tab of this app leaves
 * the media keys to the music player. Arming needs a user gesture (autoplay), so
 * it is a button in Settings, once per page load.
 *
 * Everything is MODULE state on purpose: the hook is mounted once in Layout, the
 * settings card reads the same armed flag and event log through
 * `useHeadsetStatus` (useSyncExternalStore), and Media Session itself is one per
 * page. The event log exists because whether iOS routes the button to a silent
 * background tab is unproven -- the owner proves it on the phone by watching it.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useDeviceHeadset } from './useDeviceHeadsetSettings';
import { pressHeadsetTarget, type HeadsetOutput } from '../lib/headsetTarget';

export type HeadsetEventKind =
  | 'mediasession:play' | 'mediasession:pause' | 'mediasession:stop'
  | 'keydown' | 'press' | 'no_target' | 'arm_failed';

export interface HeadsetEvent {
  /** Epoch ms. */
  at: number;
  kind: HeadsetEventKind;
  detail?: string;
}

export const HEADSET_EVENT_LIMIT = 30;
/** Presses closer than this to the last accepted one are dropped (raw events are still logged). */
export const HEADSET_DEBOUNCE_MS = 300;

const ACTIONS = ['play', 'pause', 'stop'] as const;
type HeadsetAction = typeof ACTIONS[number];

interface HeadsetStatus { armed: boolean; events: HeadsetEvent[] }

// --- module state -----------------------------------------------------------

let config: { enabled: boolean; output: HeadsetOutput } = { enabled: false, output: 'composer' };
let audio: HTMLAudioElement | null = null;
let installed = false;
let lastPressAt = Number.NEGATIVE_INFINITY;
let status: HeadsetStatus = { armed: false, events: [] };
const listeners = new Set<() => void>();

function setStatus(next: Partial<HeadsetStatus>): void {
  status = { ...status, ...next };
  listeners.forEach(l => l());
}

function record(kind: HeadsetEventKind, detail?: string): void {
  const event: HeadsetEvent = detail === undefined ? { at: Date.now(), kind } : { at: Date.now(), kind, detail };
  setStatus({ events: [...status.events, event].slice(-HEADSET_EVENT_LIMIT) });
}

function mediaSession(): MediaSession | undefined {
  return (navigator as Navigator & { mediaSession?: MediaSession }).mediaSession ?? undefined;
}

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function press(): void {
  const t = Date.now();
  if (t - lastPressAt < HEADSET_DEBOUNCE_MS) return;
  lastPressAt = t;
  const outcome = pressHeadsetTarget(config.output);
  record(outcome === 'pressed' ? 'press' : 'no_target', config.output);
}

/**
 * Keep the session "playing" after every action. The handler replaces the
 * browser's own pause, so the silent loop normally never stops; if the OS paused
 * it anyway (an interruption), resume it, because a paused session is the one
 * iOS stops routing the button to.
 */
function keepPlaying(): void {
  if (audio?.paused) {
    audio.play().catch((err: unknown) => record('arm_failed', `resume refused: ${reason(err)}`));
  }
  const ms = mediaSession();
  if (ms) ms.playbackState = 'playing';
}

function onAction(action: HeadsetAction): void {
  record(`mediasession:${action}`);
  keepPlaying();
  press();
}

/** 0.5 s of 8 kHz 8-bit mono silence, built here so no asset file ships. */
let silentWavUri: string | null = null;
function silentWav(): string {
  if (silentWavUri) return silentWavUri;
  const rate = 8000;
  const samples = 4000;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[offset + i] = s.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);    // fmt chunk size
  view.setUint16(20, 1, true);     // PCM
  view.setUint16(22, 1, true);     // mono
  view.setUint32(24, rate, true);  // sample rate
  view.setUint32(28, rate, true);  // byte rate
  view.setUint16(32, 1, true);     // block align
  view.setUint16(34, 8, true);     // bits per sample
  ascii(36, 'data');
  view.setUint32(40, samples, true);
  bytes.fill(128, 44);             // 8-bit PCM silence is the midpoint
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  silentWavUri = `data:audio/wav;base64,${btoa(bin)}`;
  return silentWavUri;
}

/**
 * Start the silent loop and take the media session. MUST run inside a user
 * gesture: `play()` is the first thing it does, before any await. Every refusal
 * is logged as `arm_failed` with its reason -- on a phone that log is the only
 * console there is.
 */
export async function armHeadset(): Promise<void> {
  if (!config.enabled) {
    record('arm_failed', 'the headset button is off on this device');
    return;
  }
  const ms = mediaSession();
  if (!ms) {
    record('arm_failed', 'this browser has no Media Session API');
    return;
  }
  if (!audio) {
    audio = document.createElement('audio');
    audio.loop = true;
    audio.src = silentWav();
    // The OS may pause the element itself; mirror it so the state stays honest.
    audio.addEventListener('pause', () => { const s = mediaSession(); if (s && installed) s.playbackState = 'paused'; });
    audio.addEventListener('playing', () => { const s = mediaSession(); if (s && installed) s.playbackState = 'playing'; });
  }
  try {
    await audio.play();
  } catch (err) {
    record('arm_failed', `silent audio refused: ${reason(err)}`);
    return;
  }
  // Switched off while play() was pending.
  if (!config.enabled) { disarm(); return; }

  if (typeof MediaMetadata === 'function') {
    ms.metadata = new MediaMetadata({ title: 'ExSecAI dictation', artist: 'ExSecAI' });
  }
  for (const action of ACTIONS) {
    try {
      ms.setActionHandler(action, () => onAction(action));
    } catch (err) {
      record('arm_failed', `${action} handler refused: ${reason(err)}`);
    }
  }
  ms.playbackState = 'playing';
  installed = true;
  setStatus({ armed: true });
}

/** Give the media keys back: handlers off, loop stopped. Safe to call twice. */
function disarm(): void {
  const ms = mediaSession();
  if (installed && ms) {
    for (const action of ACTIONS) {
      try { ms.setActionHandler(action, null); } catch { /* unsupported action: was never set */ }
    }
    ms.playbackState = 'none';
    ms.metadata = null;
  }
  installed = false;
  if (audio) {
    audio.pause();
    audio.removeAttribute('src');
    audio = null;
  }
  if (status.armed) setStatus({ armed: false });
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'MediaPlayPause') return;
  record('keydown');
  press();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot(): HeadsetStatus {
  return status;
}

/** The armed flag and the last events, for the settings card. Installs nothing. */
export function useHeadsetStatus(): HeadsetStatus {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface UseHeadsetButton {
  enabled: boolean;
  armed: boolean;
  events: HeadsetEvent[];
  /** Call from a click: it starts audio. */
  arm: () => Promise<void>;
}

/**
 * Mounted ONCE, in Layout. Takes no arguments: the setting comes from this
 * device's registry entry. Installs the key listener only while enabled, and
 * disarms on disable or unmount.
 */
export function useHeadsetButton(): UseHeadsetButton {
  const { enabled, output } = useDeviceHeadset();
  const { armed, events } = useHeadsetStatus();

  useEffect(() => {
    config = { enabled, output };
  }, [enabled, output]);

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      config = { ...config, enabled: false };
      disarm();
    };
  }, [enabled]);

  const arm = useCallback(() => armHeadset(), []);
  return { enabled, armed, events, arm };
}

/** Tests only: module state outlives a test. */
export function resetHeadsetButtonForTest(): void {
  disarm();
  config = { enabled: false, output: 'composer' };
  lastPressAt = Number.NEGATIVE_INFINITY;
  status = { armed: false, events: [] };
}
