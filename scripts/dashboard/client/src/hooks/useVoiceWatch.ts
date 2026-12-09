import { useEffect, useRef } from 'react';
import { WATCHED_TOPICS, diffFinished, summarize } from '../lib/voice-watch';

/** The slice of StreamHubClient this needs -- passed in, so the hook is testable
 *  without mounting the provider. */
export interface VoiceWatchHub {
  subscribe(topic: string, handler: (data: unknown) => void): () => void;
}

export interface VoiceWatchOptions {
  /** Speak only when the app is already reading replies aloud. */
  enabled: boolean;
  speak: (text: string) => void;
}

/**
 * Say so when something the user started finishes.
 *
 * It rides the multiplexed `/api/stream` hub that is already open -- `councils` and
 * `ralph-loops` are registered topics -- so this costs no new connection, no server
 * code and, crucially, NO AGENT TURN: a turn on this app was measured at 72-300
 * seconds, which is why "ask the agent to check" was never going to work for a spoken
 * conversation.
 *
 * Snapshot streams re-send the WHOLE payload on any watched-file change, so the same
 * finished run arrives repeatedly; the previous snapshot is kept per topic and only a
 * transition speaks. `enabled: false` subscribes to nothing at all rather than
 * subscribing and staying quiet -- a user with speech off should not be paying for a
 * subscription whose only purpose is to talk.
 *
 * A HIDDEN TAB DEFERS, it does not lose. `StreamHubProvider` closes the connection on
 * `document.hidden` to protect the six-per-origin connection budget. This effect is
 * keyed `[hub, enabled]`, neither of which changes on a visibility flip, so the closure
 * and its baselines SURVIVE the pause and the handlers stay subscribed; on reconnect
 * every topic re-sends a full snapshot, which diffs against the pre-pause baseline and
 * announces once, on return. Traced, not assumed -- and deliberate: see the reasons in
 * StreamHubProvider for why un-pausing would cost a connection per tab and make every
 * open tab speak in unison.
 */
export function useVoiceWatch(hub: VoiceWatchHub | null, { enabled, speak }: VoiceWatchOptions): void {
  // Read `speak` through a ref so a re-render with a new function identity does not
  // tear down and rebuild the subscriptions -- which would reset every baseline and
  // re-announce whatever had just finished. Assigned in an effect, not during render:
  // a render-phase ref write is what react-hooks/refs forbids.
  const speakRef = useRef(speak);
  useEffect(() => { speakRef.current = speak; }, [speak]);

  useEffect(() => {
    if (!enabled || !hub) return;
    // Baselines are OWNED by this subscription, so they live here rather than in a ref
    // that outlives it: keeping them across a disable/enable cycle would let a run that
    // finished while muted be announced on re-enable.
    const previous = new Map<string, unknown>();
    const unsubs = WATCHED_TOPICS.map((topic) => hub.subscribe(topic, (snapshot) => {
      const before = previous.has(topic) ? previous.get(topic) : null;
      previous.set(topic, snapshot);
      for (const run of diffFinished(topic, before, snapshot)) {
        speakRef.current(summarize(run));
      }
    }));
    return () => { for (const off of unsubs) off(); };
  }, [hub, enabled]);
}
