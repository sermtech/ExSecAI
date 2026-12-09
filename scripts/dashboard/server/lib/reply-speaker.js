/**
 * The per-socket REPLY SPEAKER: reads a reply aloud while it is written, cutting
 * the sentences on the SERVER from the reply events the socket is already being
 * sent (2026-10-08, plan docs/plans/2026-10-08-voice-smoothness-and-stalls.md,
 * Track V). Until then the browser cut them (client lib/speechFeeder.ts) and sent
 * each sentence back as a tts_stream push -- a round trip per sentence, through a
 * main thread that could freeze for seconds.
 *
 * It owns NO synthesis. On the kokoro backend it produces exactly the
 * tts_stream open / push / end messages the client used to send and hands them
 * to `dispatch` -- the same entry an incoming client message takes -- so the
 * one chunker (segmentForSpeech), the one synthesis loop, tts_idle and the
 * Phoenix marker tap all behave as before. On the browser backend each piece is
 * sent to the device as `speech_piece { text, run }` and spoken there.
 *
 * A RUN starts at the first text_delta and ends at agent_end OR error (an error
 * ends a run with no agent_end) -- the client's deltaRunRef rule. turn_end
 * and tool_start flush a note's last sentence, so notes between tool calls are read too. The
 * kokoro session is opened LAZILY at the run's first complete piece, as the
 * client's openStream did: a run with no speakable text never preempts a replay.
 *
 * Run tracking happens whether or not the socket opted in (it is a few string
 * operations per delta), so a socket that opts in mid-run, or attaches to a chat
 * mid-run (join), starts at the next complete sentence instead of a fragment.
 */
import { createSpeechFeeder } from './speech-feeder.js';

/**
 * @param {object} io
 * @param {(msg: object) => void} io.dispatch - run a message through the socket's
 *   incoming tts path (realtime-av handleMessage, which taps the marker first).
 * @param {(msg: object) => void} io.send - safeSend to this socket.
 * @param {() => number} [io.now] - clock, injectable for tests.
 */
export function createReplySpeaker({ dispatch, send, now = Date.now }) {
  let live = false;
  /** @type {'kokoro' | 'browser'} */
  let backend = 'kokoro';
  let run = 0;
  let inRun = false;
  let silencedRun = -1;
  /** The open kokoro tts_stream session id, or null (none opened this run yet). */
  let sessionId = null;
  let firstDeltaAt = 0;
  const feeder = createSpeechFeeder();

  function startRun() {
    inRun = true;
    run += 1;
    sessionId = null;
    firstDeltaAt = now();
    feeder.reset();
  }

  /** Close the open kokoro session: what is queued still plays, then tts_done. */
  function endSession() {
    if (sessionId) dispatch({ type: 'tts_stream', op: 'end', ttsSessionId: sessionId });
    sessionId = null;
  }

  function endRun() {
    endSession();
    inRun = false;
  }

  function speak(pieces) {
    if (!live || run === silencedRun) return;
    for (const text of pieces) {
      if (backend === 'browser') {
        send({ type: 'speech_piece', text, run });
        continue;
      }
      if (!sessionId) {
        sessionId = `live-${now()}-${run}`;
        // messageId mirrors the session: the client's own stream passed one,
        // and every tts_* reply echoes it.
        dispatch({ type: 'tts_stream', op: 'open', ttsSessionId: sessionId, messageId: sessionId, firstDeltaAt });
      }
      dispatch({ type: 'tts_stream', op: 'push', ttsSessionId: sessionId, text });
    }
  }

  return {
    /**
     * tts_auto { live, backend }. Turning live off, or switching backend, ends
     * the open kokoro session (queued audio finishes); the run keeps being
     * tracked, so turning it back on resumes at the next complete piece.
     */
    configure({ live: nextLive, backend: nextBackend }) {
      const b = nextBackend === 'browser' ? 'browser' : 'kokoro';
      if (!nextLive || b !== backend) endSession();
      live = !!nextLive;
      backend = b;
    },

    /** Called with every reply event sent to this socket, after it is sent. */
    observe(event) {
      if (!event) return;
      switch (event.type) {
        case 'text_delta':
          if (!inRun) startRun();
          speak(feeder.push(typeof event.delta === 'string' ? event.delta : ''));
          return;
        case 'turn_end':
          if (inRun) speak(feeder.flush());
          return;
        case 'tool_start':
          // The note an agent writes before a tool call ends where the tool begins.
          // The Claude backend emits turn_end once per RUN, so without this flush a
          // note's last sentence (no whitespace after it) is held until the run ends
          // and is glued to the final answer. flush() resets the feeder, so what
          // follows the tool starts a new piece.
          if (inRun) speak(feeder.flush());
          return;
        case 'agent_end':
        case 'error':
          if (!inRun) return;
          speak(feeder.flush());
          endRun();
          return;
        default:
          return;
      }
    },

    /**
     * The socket now shows a chat whose run has streamed `streamText` so far
     * ('' when idle): connect, reconnect, open_chat. The text is REPLAYED to the
     * client, not spoken -- a reconnecting device already heard its complete
     * sentences -- but it primes the feeder, so the half sentence it ends on is
     * spoken whole once it completes. Any run in progress on the previous chat
     * ends here; its unfinished tail is dropped.
     */
    join(streamText) {
      if (inRun) endRun();
      feeder.reset();
      if (streamText) {
        startRun();
        feeder.push(streamText);
      }
    },

    /** The owner pressed stop (tts_stop): the rest of THIS run is silent. */
    silence() {
      if (inRun) silencedRun = run;
      // tts_stop already aborted the session on the handler side.
      sessionId = null;
    },
  };
}
