/**
 * capture-marker-tap.js -- the one place the LIVE voice path touches a CAPTURE.
 *
 * A capture records the room. When the user talks to Phoenix in that room, the
 * mic lane hears the exchange as far-field audio and produces a muddy version of
 * a question the live path already transcribed cleanly AT the microphone. So the
 * duplication is turned into an opportunity rather than fought: the live path
 * leaves a marker, the merged transcript labels both, and the organizer is told
 * to prefer the marker's text.
 *
 * THREE PROPERTIES ARE LOAD-BEARING.
 *
 * ONE-WAY AND LOSSY. The capture is the passenger. Nothing here may throw into
 * the voice path, and nothing here may make a Phoenix turn wait: every call is
 * best-effort, and a capture that is not there simply does not hear about it.
 * The failure this prevents is real -- an exception on this seam would cost the
 * user their answer in order to annotate a recording, which is backwards.
 *
 * ROUTED BY DECLARED DEVICE, never inferred. The socket says which device it is
 * (`?device=` on the chat WS) and that is the only routing signal accepted. A
 * socket that declared none contributes NOTHING: guessing would attribute one
 * room's conversation to a different room's recording, and the whole per-device
 * model exists because no automatic signal can tell them apart.
 *
 * IT DOES NOT COUPLE THE STACKS. The capture never reaches back: this module
 * reads the capture record and appends a line, and holds no reference to the
 * session, the stream or the recorder.
 */
import { getLiveCaptureForDevice, appendCaptureEvent } from './capture-store.js';

/**
 * @param {{capturesDir: string, deviceId: string|null, log?: object}} deps
 * @returns {{onSttResult: (result: object) => void, onOutgoing: (msg: object) => void}}
 */
export function createCaptureMarkerTap({ capturesDir, deviceId, log = console }) {
  /** Said once per connection, not once per turn. */
  let warnedNoDevice = false;

  function write(type, text) {
    if (!deviceId) {
      if (!warnedNoDevice) {
        warnedNoDevice = true;
        log.log?.('[Captures] chat socket has no ?device= -- Phoenix turns will not be ' +
          'marked in any capture on this connection');
      }
      return;
    }
    try {
      const capture = getLiveCaptureForDevice(capturesDir, deviceId);
      // No live capture is the ORDINARY case -- most turns happen when nothing
      // is recording -- so it is silent, not warned.
      if (!capture) return;
      appendCaptureEvent(capturesDir, capture.id, { type, text });
      // One line per Phoenix turn during a capture. Low volume, and it is the
      // only evidence that the live path and the recording found each other.
      log.log?.(`[captures] marked ${type} on ${capture.id}: ` +
        `"${text.slice(0, 60)}${text.length > 60 ? '...' : ''}"`);
    } catch (err) {
      // Reported, never swallowed, and never rethrown: see the header.
      log.error?.(`[Captures] marker (${type}) failed: ${err.message}`);
    }
  }

  return {
    /**
     * An STT result from this connection. Only a settled turn with words becomes
     * a marker: a PARTIAL is revised as the model hears more, and an empty FINAL
     * is the turn's end rather than its content (it is emitted even when nothing
     * was said, which is what releases the microphone claim).
     */
    onSttResult(result) {
      if (!result || result.type !== 'stt_final') return;
      const text = (result.text || '').trim();
      if (!text) return;
      write('phoenix_user_turn', text);
    },

    /**
     * A message this connection is handling. Only a speak request counts, and
     * that is what makes the reply marker DEVICE-ATTRIBUTED for free: the text
     * this socket is reading aloud is what this device's speaker plays, and
     * therefore what this device's capture microphone is about to hear. The
     * assistant's reply itself is broadcast to every client, so taking it from
     * there would mean guessing which one it belonged to.
     *
     * A reply spoken AS IT IS WRITTEN (`tts_stream`, 2026-10-07) arrives as one
     * push per sentence, and each push is marked: it is what the speaker plays
     * at that moment. `open` and `end` carry no words.
     */
    onOutgoing(msg) {
      if (!msg) return;
      const speaks = msg.type === 'tts_speak' || (msg.type === 'tts_stream' && msg.op === 'push');
      if (!speaks) return;
      const text = (msg.text || '').trim();
      if (!text) return;
      write('phoenix_reply', text);
    },
  };
}
