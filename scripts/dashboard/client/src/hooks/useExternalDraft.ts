import { useCallback, useState } from 'react';

export interface ExternalDraft<T = string> {
  /** What the editor shows. */
  value: T;
  setValue: (next: T) => void;
  /** The draft differs from the value it was baselined on. */
  dirty: boolean;
  /** The server's copy moved while you had unsaved edits. */
  remoteChanged: boolean;
  /** The server's current copy, for a "take theirs" action or a diff. */
  remote: T;
  /** Discard the local edits and take the server's copy. */
  acceptRemote: () => void;
  /** Keep the local edits and stop reporting this particular remote change. */
  keepMine: () => void;
  /**
   * Call after a successful save with the value that was ACTUALLY written.
   * Required, not defaulted: when it fell back to the current draft, text
   * typed while the save was in flight was re-baselined as saved without
   * ever being sent, and the editor went clean over the top of it.
   */
  markSaved: (saved: T) => void;
}

/**
 * A local draft over a value that the server keeps re-sending.
 *
 * THE RULE IT ENFORCES: a poll may never discard unsaved work, and it may
 * never silently pick a winner either. With nothing to lose the remote is
 * adopted quietly; with edits in hand the draft is kept and the collision is
 * REPORTED, for the caller to surface.
 *
 * It replaces a derive-state-from-props pattern that reset the draft whenever
 * the server's string changed. On the Workflows page that is a five-second
 * poll, and while a loop runs the agent rewrites `prd.md` and appends to
 * `guardrails.md` every iteration -- so editing either of those meant the file
 * changed underneath you and your draft went with it, with no message.
 *
 * `identity` is what the draft belongs to (a workflow id, a branch id, a file
 * path). Changing it resets everything: a draft and a conflict belong to the
 * thing you left.
 *
 * IT COMPARES WITH `!==`, which for a non-string `T` is IDENTITY. A caller
 * holding an object must therefore pass a `remote` that is stable across
 * renders -- derive it with `useMemo` off the query data, never as a fresh
 * literal -- or every render reads as a remote change. The cost on the other
 * side is that `dirty` then means "has been edited since the last baseline"
 * rather than "differs from it": typing a character and deleting it again
 * leaves the editor dirty and the Save enabled. That is a no-op save, which
 * this endpoint is specified to write as a no-op diff, so it is the cheap half
 * of the trade -- and an equality callback would put a second definition of
 * "changed" beside the one the server already owns.
 */
export function useExternalDraft<T = string>(remote: T, identity = ''): ExternalDraft<T> {
  const [state, setState] = useState(() => ({
    value: remote,
    /** The text the draft was last reconciled against. */
    baseline: remote,
    /** The newest remote seen, so a change is detected once, not forever. */
    seenRemote: remote,
    identity,
  }));

  // Adjusting state during render is the supported way to react to a changed
  // prop; an effect would paint the stale value first.
  let current = state;
  if (identity !== state.identity) {
    current = { value: remote, baseline: remote, seenRemote: remote, identity };
    setState(current);
  } else if (remote !== state.seenRemote) {
    current = state.value === state.baseline
      // Nothing to lose: take theirs.
      ? { ...state, value: remote, baseline: remote, seenRemote: remote }
      // Edits in hand: keep them, and let the caller report the collision.
      : { ...state, seenRemote: remote };
    setState(current);
  }

  const setValue = useCallback((next: T) => {
    setState(s => ({ ...s, value: next }));
  }, []);

  const acceptRemote = useCallback(() => {
    setState(s => ({ ...s, value: s.seenRemote, baseline: s.seenRemote }));
  }, []);

  const keepMine = useCallback(() => {
    // Re-baselining on the remote silences THIS change without touching the
    // draft, so a later one is reported again.
    setState(s => ({ ...s, baseline: s.seenRemote === s.value ? s.baseline : s.seenRemote }));
  }, []);

  const markSaved = useCallback((saved: T) => {
    // The draft itself is NOT reset to `saved`: the user may have typed more
    // while the request was in flight, and that text is still unsaved. Only
    // the baseline moves, so `dirty` correctly stays true for the remainder.
    setState(s => ({ ...s, baseline: saved, seenRemote: saved }));
  }, []);

  const dirty = current.value !== current.baseline;

  return {
    value: current.value,
    setValue,
    dirty,
    // A collision only exists when there is something to collide with.
    remoteChanged: dirty && current.seenRemote !== current.baseline,
    remote: current.seenRemote,
    acceptRemote,
    keepMine,
    markSaved,
  };
}
