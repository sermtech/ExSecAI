import { useCallback, useEffect, useState } from 'react';
import { fetchWakeHeads, type WakeHeadInfo } from '../lib/api/voice';

/**
 * The installed wake-word heads (GET /api/voice/wake-heads): what the Settings
 * role dropdowns list and what the detector can load. `heads` is null until the
 * first fetch resolves; a failed fetch is surfaced as `error`, never replaced by a
 * guessed catalog -- a guess would load or offer a head that may not exist.
 * Spec: docs/plans/2026-10-25-rebindable-wake-words.md.
 */
export function useWakeHeads(): { heads: readonly WakeHeadInfo[] | null; error: string | null; reload: () => void } {
  const [heads, setHeads] = useState<readonly WakeHeadInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let live = true;
    fetchWakeHeads().then(
      (list) => { if (live) { setHeads(list); setError(null); } },
      (err: unknown) => { if (live) setError(err instanceof Error ? err.message : String(err)); },
    );
    return () => { live = false; };
  }, [nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { heads, error, reload };
}
