export interface DecodedTtsChunk {
  ttsSessionId: string;
  chunkId: string;
  sequence: number;
  sampleRate: number;
  samples: Float32Array;
  durationMs: number;
}

/**
 * Chunk acceptance uses the DENYLIST invariant (OpenAI WavStreamPlayer
 * pattern): a chunk is accepted UNLESS its session id was explicitly
 * stopped/preempted. Session ids are never reused, so a fresh turn's chunks
 * can never be dropped by a stale/null "current id" -- the accept-only-if-match
 * form regressed live playback (legitimate chunks were dropped after Stop or
 * mid-stream when the current id was stale, killing long answers after 1-2
 * phrases).
 */
const MAX_STOPPED_SESSION_IDS = 16;

export function createTtsPlaybackController() {
  let currentSessionId: string | null = null;
  let bufferedMs = 0;
  const queue: DecodedTtsChunk[] = [];
  const stoppedSessionIds = new Set<string>();

  function markStopped(ttsSessionId: string) {
    stoppedSessionIds.add(ttsSessionId);
    // Bounded memory: ids are one-shot, only recent ones can still have
    // chunks in flight. Set iterates in insertion order -> drop the oldest.
    while (stoppedSessionIds.size > MAX_STOPPED_SESSION_IDS) {
      const oldest = stoppedSessionIds.values().next().value as string;
      stoppedSessionIds.delete(oldest);
    }
  }

  function resetQueue() {
    queue.length = 0;
    bufferedMs = 0;
  }

  return {
    startSession(ttsSessionId: string) {
      if (currentSessionId && currentSessionId !== ttsSessionId) {
        // Barge-in / new turn: the old utterance is cancelled, its late
        // in-flight chunks must never play.
        markStopped(currentSessionId);
      }
      currentSessionId = ttsSessionId;
      resetQueue();
    },
    handleDecodedChunk(chunk: DecodedTtsChunk) {
      if (stoppedSessionIds.has(chunk.ttsSessionId)) return false;
      if (currentSessionId === null) {
        // Adopt: chunks can beat (or outlive) the session-start signal on
        // this surface. A never-stopped id is always legitimate.
        currentSessionId = chunk.ttsSessionId;
      } else if (chunk.ttsSessionId !== currentSessionId) {
        // The socket is FIFO, so a mismatched non-stopped id means a NEWER
        // turn whose start signal this surface missed. Switch to it -- never
        // drop legitimate audio.
        markStopped(currentSessionId);
        resetQueue();
        currentSessionId = chunk.ttsSessionId;
      }
      queue.push(chunk);
      bufferedMs += chunk.durationMs;
      return true;
    },
    shiftChunk() {
      const next = queue.shift() ?? null;
      if (next) bufferedMs = Math.max(0, bufferedMs - next.durationMs);
      return next;
    },
    flush() {
      resetQueue();
    },
    /**
     * Hard stop: denylist the current session (so any late-arriving chunks of
     * the stopped utterance are rejected) and clear the queue. A NEW session
     * id remains playable immediately -- with or without startSession.
     */
    endSession() {
      if (currentSessionId) markStopped(currentSessionId);
      currentSessionId = null;
      resetQueue();
    },
    isSessionStopped(ttsSessionId: string) {
      return stoppedSessionIds.has(ttsSessionId);
    },
    getSnapshot() {
      return {
        currentSessionId,
        bufferedMs,
        queuedChunkIds: queue.map((item) => item.chunkId),
      };
    },
  };
}
