/**
 * Keep this browser's voice config current with the server's, pushed.
 *
 * It exists for ONE field. `wake.listener` names the single device that listens
 * for the wake word, so the device that LOSES the lease is by definition not the
 * device that clicked -- it has to be told. Everything else in voice.json is
 * edited by the person looking at the panel and needs no push.
 *
 * It rides the app's ONE multiplexed SSE connection (the `voice` topic on
 * StreamHub), never a second EventSource and never a poll: a browser allows six
 * HTTP/1.1 connections per ORIGIN, shared with every lazy route chunk and API
 * call, and this app has already spent them once and stalled.
 *
 * Mirroring into the ['voice'] query key rather than into state of its own is
 * what makes one subscriber enough: `useVoiceConfig`, `useWakeTuning`, the wake
 * agent and the settings panel all read that one cache entry, so mounting this
 * once in the shell updates every one of them.
 *
 * MUST be mounted under StreamHubProvider (it throws otherwise, by design) and
 * exactly once -- Layout is where it lives.
 */
import { useSSESnapshotToCache } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';
import type { VoiceConfig } from '../lib/api/voice';

export function useVoiceConfigStream(): void {
  useSSESnapshotToCache<VoiceConfig>(['voice'], STREAM_TOPICS.voice);
}
