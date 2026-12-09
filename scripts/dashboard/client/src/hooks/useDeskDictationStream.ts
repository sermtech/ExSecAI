/**
 * Stop every speaking surface the moment desk dictation starts recording.
 *
 * Desk dictation is a hotkey held in some OTHER Windows app (lib/api/voice.ts,
 * `desk`), so the key-down that opens the microphone never passes through this
 * page -- and the page is where the agent's reply is playing. The helper
 * reports `recording` on the key-down; the server pushes its status on the
 * `desk-dictation` topic (server/index.js); this hook turns the transition INTO
 * `recording` into `stopAllSpeech`, the same stop the wake word and the composer
 * mic use. Polling (`DeskDictationSettings`, 3 s, only while open) could not do
 * it in time, and the recording would carry the app's own voice (owner,
 * 2026-10-18).
 *
 * It rides the app's ONE multiplexed SSE connection, like every other topic.
 * Mounted ONCE, in Layout, and under StreamHubProvider (it throws otherwise).
 * Because the push reaches EVERY connected page, this is the one stop that is
 * not page-local: the wake word and the composer mic silence only the page they
 * were used on.
 *
 * It also carries the LIVE WORDS of a capture bound for the composer (the
 * status's `partial`, docs/plans/2026-10-29-live-preview-everywhere.md) to
 * `previewComposer`, in a VISIBLE tab only: a hidden tab is not where the owner
 * is looking, and every tab gets the push. An absent field (an older server)
 * clears, never keeps a stale preview.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useSSESnapshot } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';
import { stopAllSpeech } from '../lib/tts-event-source';
import type { DeskStatus } from '../lib/api/voice';
import type { LivePreview } from '../lib/livePreview';

/** Whether this tab is visible, re-read when the browser says it changed. */
function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}
const tabVisible = () => document.visibilityState === 'visible';

export function useDeskDictationStream(
  previewComposer: (preview: LivePreview | null) => void,
  /** The chat on screen: a change re-publishes, so the words follow the view. */
  displayedViewKey: string,
): void {
  const { data } = useSSESnapshot<DeskStatus>(STREAM_TOPICS.deskDictation);
  const state = data?.state;
  const partialText = data?.partial?.text ?? '';
  const partialSends = data?.partial?.sends ?? false;
  const previewRef = useRef(previewComposer);
  useEffect(() => { previewRef.current = previewComposer; }, [previewComposer]);
  // Subscribed, not read once: a tab brought forward mid-pause shows the words
  // now, not at the next one.
  const visible = useSyncExternalStore(subscribeVisibility, tabVisible);
  useEffect(() => {
    previewRef.current(partialText && visible ? { text: partialText, sends: partialSends } : null);
  }, [partialText, partialSends, visible, displayedViewKey]);
  // Edge only: a reconnect re-sends the same snapshot, and that is not a second
  // key-down. A FIRST snapshot of `recording` does count -- the desk microphone
  // is already open in the room, so whatever this page plays is being captured.
  const previousRef = useRef<DeskStatus['state'] | undefined>(undefined);
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = state;
    if (state === 'recording' && previous !== 'recording') stopAllSpeech('desk dictation');
  }, [state]);
}
