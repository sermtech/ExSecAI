/**
 * Is a microphone session live in this tab, right now?
 *
 * ONE module-scoped answer, published by the audio-session leaf and read by the
 * SSE stream provider -- and that pairing is the whole reason this exists.
 * Measured 2026-08-27 on the owner's live root: with a wake turn capturing, a
 * remote disarm (`PUT /api/voice {"wake":{"listener":null}}`, 15:21:47Z)
 * reached this tab at 15:29:22Z -- 7.5 minutes later -- because the disarm's
 * ONLY channel is the multiplexed SSE connection and the provider closes it
 * while `document.hidden`. The microphone does not pause on hidden, so the tab
 * kept capturing, ran a second full 5-minute turn on a lease it no longer
 * held, and delivered it. The lease contract says a remote disarm must RELEASE
 * THE MICROPHONE; a channel that sleeps exactly when the microphone is open
 * cannot honour it.
 *
 * Module scope rather than React context, because the two ends never meet in
 * the tree: StreamHubProvider sits ABOVE the router while the audio session is
 * a leaf hook, and threading a context between them would put every consumer
 * of either on a shared re-render path for a value that is not rendered.
 *
 * Counted, not boolean: the wake session and the composer microphone can
 * overlap (two sessions, one socket), and a boolean would go false when the
 * FIRST of them closed.
 */

type MicLivenessListener = (live: boolean) => void;

const holders = new Set<symbol>();
const listeners = new Set<MicLivenessListener>();

function notify(live: boolean): void {
  for (const listener of listeners) listener(live);
}

/**
 * Mark one microphone session live. Returns the release, which is idempotent
 * -- destroySession runs on every teardown path, including ones where the
 * session never finished opening.
 */
export function acquireMicLiveness(): () => void {
  const token = Symbol('mic-session');
  holders.add(token);
  if (holders.size === 1) notify(true);
  return () => {
    if (!holders.delete(token)) return;
    if (holders.size === 0) notify(false);
  };
}

/** True while ANY microphone session is live in this tab. */
export function isMicLive(): boolean {
  return holders.size > 0;
}

/** Change notifications only -- fires on the 0-to-1 and 1-to-0 edges. */
export function subscribeMicLiveness(listener: MicLivenessListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
