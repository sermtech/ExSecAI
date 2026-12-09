/**
 * "Hey Phoenix" wake-score telemetry -- pure helpers, no React import, so the
 * rolling-max reducer and the display formatters are unit-testable in
 * isolation (mirrors phoenixMachine.ts / phoenixOrchestrator.ts). Consumed by:
 *   - usePhoenix.ts: updates a WakeTelemetry snapshot from the wake
 *     detector's per-chunk { score, fired } result and publishes it on a
 *     throttled interval (both to its own React state and, so the STT
 *     settings modal -- mounted far from Layout's usePhoenix instance -- can
 *     see it without a context, as a window CustomEvent).
 *   - hooks/useWakeTelemetry.ts: the modal-side subscriber to that event.
 */

// ---------------------------------------------------------------------------
// Rolling max (recent-max-score-over-a-window) reducer
// ---------------------------------------------------------------------------

/** Window over which "recent max score" is tracked, in ms. */
export const WAKE_TELEMETRY_WINDOW_MS = 10000;

export interface RollingMaxState {
  max: number;
  /** The timestamp (same clock as `now`, e.g. performance.now()) the current
   * window started at. */
  windowStart: number;
}

/**
 * Rolling max reducer: keep the highest score seen within the last `windowMs`
 * of `now`. When the window has elapsed since it started, the window resets
 * to start fresh at `score` rather than trying to track a proper sliding
 * window -- deliberately simple (Phase 1 scope is "good enough to tune by",
 * not a precise sliding-window aggregate).
 */
export function updateRollingMax(
  state: RollingMaxState | null,
  score: number,
  now: number,
  windowMs: number = WAKE_TELEMETRY_WINDOW_MS,
): RollingMaxState {
  if (!state || now - state.windowStart > windowMs) {
    return { max: score, windowStart: now };
  }
  return { max: Math.max(state.max, score), windowStart: state.windowStart };
}

// ---------------------------------------------------------------------------
// Telemetry snapshot
// ---------------------------------------------------------------------------

export interface WakeTelemetry {
  /** The most recent non-null wake score. */
  lastScore: number | null;
  /** The highest score seen in the last ~WAKE_TELEMETRY_WINDOW_MS. */
  recentMaxScore: number | null;
  /** The score on the chunk that last fired the wake word. */
  lastFireScore: number | null;
  /** Epoch ms (Date.now()) of the last fire, for a "time ago" display. */
  lastFireAt: number | null;
}

export const EMPTY_WAKE_TELEMETRY: WakeTelemetry = {
  lastScore: null,
  recentMaxScore: null,
  lastFireScore: null,
  lastFireAt: null,
};

/** Shallow-compares two snapshots (used to skip a redundant setState/publish
 * from the throttled publisher when nothing actually changed). */
export function wakeTelemetryEqual(a: WakeTelemetry, b: WakeTelemetry): boolean {
  return (
    a.lastScore === b.lastScore &&
    a.recentMaxScore === b.recentMaxScore &&
    a.lastFireScore === b.lastFireScore &&
    a.lastFireAt === b.lastFireAt
  );
}

// ---------------------------------------------------------------------------
// Display formatting
// ---------------------------------------------------------------------------

/** Formats a wake score in [0,1] for display, e.g. "0.42", or "--" when
 * unknown (never fed / still warming up). */
export function formatWakeScore(score: number | null): string {
  return score === null ? '--' : score.toFixed(2);
}

/** Formats an epoch-ms timestamp as a short "time ago" string relative to
 * `now` (also epoch ms). "--" when `at` is null (never fired). */
export function formatTimeAgo(at: number | null, now: number): string {
  if (at === null) return '--';
  const deltaMs = Math.max(0, now - at);
  const seconds = Math.floor(deltaMs / 1000);
  if (seconds < 1) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

// ---------------------------------------------------------------------------
// Cross-component broadcast (window CustomEvent, matching the tts_started /
// tts_done pattern in useChatSocket.ts / useLiveAssistSocket.ts) -- lets the
// STT settings modal (mounted at several unrelated points: LiveAssistPage,
// VoiceInput) show a live readout of the ONE Layout-mounted usePhoenix
// instance's telemetry without a React context or prop drilling.
// ---------------------------------------------------------------------------

export const PHOENIX_WAKE_TELEMETRY_EVENT = 'phoenix-wake-telemetry';
