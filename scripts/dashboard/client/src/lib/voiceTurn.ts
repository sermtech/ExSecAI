/**
 * End-of-turn (Smart Turn) verdicts, as they arrive from the server.
 *
 * The server has scored the utterance since Phase 1b (`check_turn` -> `turn` in
 * `server/lib/realtime-av.js`); this is the client's side of that wire. It lives
 * in one module because all three voice sockets -- chat, workspace agent and
 * live assist -- receive the same message, and three copies of "read the verdict
 * off the wire" is exactly how the voice layer grew four settings stores.
 */

export interface TurnVerdict {
  /** Echoes the id the client sent with `check_turn`, so a stale verdict for a
   * pause the user has already spoken past can be discarded. */
  id: number;
  /** The server's answer: has this utterance finished? */
  complete: boolean;
  /** P(turn complete) in [0, 1]. Useful for diagnostics; the decision is `complete`. */
  p: number;
  /** Which voice turn this verdict is about; null when the client sent no id. */
  turnId?: number | null;
  /** Set when the scoring itself failed. The verdict is then "keep going", and
   * the client's max-wait cap is what ends the turn. */
  error?: string;
}

/**
 * A live partial ("peek") as it arrives from the server, WITH the turn it belongs
 * to. The server has attributed partials all along (`realtime-av.js` spreads
 * `turnId` onto every result, partials included); the client used to keep the
 * text alone, so two sessions sharing a socket could briefly show each other's
 * interim captions under the wrong microphone.
 */
export interface VoicePeek {
  text: string;
  /** Which voice turn this partial belongs to; null when the opener sent no id. */
  turnId: number | null;
}

/** Nothing being said, by nobody in particular. The right shape for a socket's
 *  INITIAL state; a clear that ends a real turn must name it -- see clearedPeekFor. */
export const EMPTY_VOICE_PEEK: VoicePeek = { text: '', turnId: null };

/**
 * "This turn has stopped producing captions." The turn id is what makes it safe:
 * an unattributed empty peek is accepted by every session on the socket (a null id
 * reads as "unattributed", which the owner of any open turn will take), so the
 * shared EMPTY_VOICE_PEEK used as a clear blanked the OTHER microphone's live text.
 */
export function clearedPeekFor(turnId: unknown): VoicePeek {
  return { text: '', turnId: typeof turnId === 'number' ? turnId : null };
}

/** Read an `stt_partial` off the wire. Unknown/absent ids read as null, which is
 *  "unattributed" -- accepted by whoever owns the open turn. */
export function parsePeekMessage(msg: unknown): VoicePeek {
  const m = (msg ?? {}) as Record<string, unknown>;
  return {
    text: typeof m.text === 'string' ? m.text : '',
    turnId: typeof m.turnId === 'number' ? m.turnId : null,
  };
}

/**
 * Read a `turn` message off the wire, or null if it cannot be matched to a
 * check. A verdict with no numeric id is unusable -- applying it to whatever
 * turn happens to be open would end the wrong one.
 */
export function parseTurnMessage(msg: unknown): TurnVerdict | null {
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, unknown>;
  if (typeof m.id !== 'number' || !Number.isFinite(m.id)) return null;

  const verdict: TurnVerdict = {
    id: m.id,
    complete: m.complete === true,
    p: typeof m.p === 'number' && Number.isFinite(m.p) ? m.p : 0,
  };
  if (typeof m.turnId === 'number') verdict.turnId = m.turnId;
  if (typeof m.error === 'string' && m.error) verdict.error = m.error;
  return verdict;
}

/**
 * The next voice-turn id for this page. Monotonic and shared by EVERY capture
 * session, which is the point: two sessions on one socket must never mint the
 * same id, or the server's attribution cannot tell them apart. A per-instance
 * counter restarting at 0 in each hook is exactly the collision this avoids.
 */
let turnIdCounter = 0;
export function nextVoiceTurnId(): number {
  turnIdCounter += 1;
  return turnIdCounter;
}
