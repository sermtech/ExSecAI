import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useSSESnapshot } from './useSSESnapshot';
import { automationRunTopic } from '../lib/stream-topics';
import { decideFollow, type FollowMode } from '../lib/run-follow';
import { overlayFromSnapshot, type RunOverlay } from '../lib/run-overlay';
import type { AutomationRunSnapshot } from '../lib/types';

/**
 * Follow the newest run of one automation as it happens.
 *
 * Rides the `automation-run:<name>` topic on the app's ONE multiplexed stream --
 * a snapshot topic, so there is no polling and no second EventSource. The rule for
 * WHEN to follow lives in `lib/run-follow.ts`; this hook only holds the two small
 * pieces of state that rule reads (the live run he said yes to, and the run he
 * turned away) and tells the page when a followed run ends.
 *
 * `overlay` is the snapshot as a run overlay, identity-stable while the snapshot
 * is the same object, and is meaningful only when `mode === 'following'`.
 *
 * `chosen` is the run the toolbar explicitly picked. `onEnded` fires ONCE per
 * followed run, when the snapshot leaves `running`; the page answers by choosing
 * that run, which hands the canvas over from the snapshot to the recorded run.
 */
export function useRunFollow(
  name: string | null,
  chosen: string | null,
  onEnded: (runId: string) => void,
): {
  mode: FollowMode;
  snapshot: AutomationRunSnapshot | null;
  overlay: RunOverlay;
  /** Accept the prompt: follow this live run. */
  follow: () => void;
  /** Stop following (or decline the prompt) for the run now on the topic. */
  dismiss: () => void;
} {
  const { data } = useSSESnapshot<AutomationRunSnapshot>(name ? automationRunTopic(name) : null);
  const snapshot = data ?? null;
  const [followed, setFollowed] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  // Date.now() at render is fine here: a stale-run verdict that is one render
  // late costs nothing, and the snapshot changing is what re-renders us.
  // eslint-disable-next-line react-hooks/purity -- see above
  const now = Date.now();
  const mode = decideFollow({ snapshot, followed, dismissed, chosen, now });

  // REMEMBER an automatic follow. A preview is followed with no question asked, but
  // once it settles `decideFollow` no longer sees a running run -- so without this
  // the canvas would drop back to the old recorded run the instant it finished, and
  // `onEnded` would never fire. Adjusting state during render (React's documented
  // pattern for state derived from an input) instead of in an effect.
  if (mode === 'following' && snapshot?.runId && followed !== snapshot.runId) setFollowed(snapshot.runId);

  const overlay = useMemo(() => overlayFromSnapshot(snapshot), [snapshot]);

  const onEndedRef = useRef(onEnded);
  useEffect(() => { onEndedRef.current = onEnded; }, [onEnded]);
  const endedFor = useRef<string | null>(null);
  const endedRunId = mode === 'following' && snapshot && snapshot.status !== 'running' ? snapshot.runId : null;
  useEffect(() => {
    if (endedRunId === null || endedFor.current === endedRunId) return;
    endedFor.current = endedRunId;
    onEndedRef.current(endedRunId);
  }, [endedRunId]);

  const runId = snapshot?.runId ?? null;
  const follow = useCallback(() => setFollowed(runId), [runId]);
  const dismiss = useCallback(() => setDismissed(runId), [runId]);

  return { mode, snapshot, overlay, follow, dismiss };
}
