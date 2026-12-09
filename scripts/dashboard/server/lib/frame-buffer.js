/**
 * frame-buffer.js -- the last few screen frames of ONE Live Assist connection.
 *
 * In memory, dropped on disconnect. THIS APPLICATION WRITES NO FRAME TO DISK:
 * persisting a remote person's screen is a materially different consent story,
 * and keeping frames in memory also means no new data directory, so nothing to
 * declare in workspace-context.js / ensure-workspace.js and no retention rule
 * to get wrong. (The claude vision harness needs `stateless: true` to keep that
 * promise on its side -- the CLI otherwise writes its own transcript, images
 * included, under ~/.claude/projects/.)
 *
 * EVERY METHOD IS SYNCHRONOUS, and that is a requirement rather than a
 * description. `ws.on('message')` does not await its handler -- see the comment
 * at realtime-av.js:115 -- so two frames arriving back to back run
 * concurrently. An await between reading and writing the ring would let them
 * interleave, dropping or duplicating a frame with no error anywhere.
 *
 * Refusals return a reason instead of throwing, because a bad frame should cost
 * that frame and be reportable to the person sharing, not the connection.
 */

/**
 * Base64 is 4 chars per 3 bytes, so this is ~1 MB of image. Measured on a real
 * 1920x1200 screen at the shipped defaults (1280px long edge, JPEG q70) a frame
 * is 90-190 KB, so this leaves an order of magnitude of headroom while still
 * refusing something that is not a screenshot at all.
 */
export const MAX_FRAME_BYTES = 1_400_000;

/** What a frame may claim to be. */
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** @typedef {{ok: true} | {ok: false, error: string}} PushResult */

/**
 * @param {{size?: number}} [opts] how many frames to keep (default 3: the one at
 *   the moment of the utterance and two before it, which is what lets a reader
 *   say what CHANGED rather than only what is there).
 */
export function createFrameBuffer({ size = 3 } = {}) {
  /** @type {Array<{data: string, mimeType: string, source?: string, capturedAt?: number}>} */
  let frames = [];

  return {
    /**
     * @param {any} frame
     * @returns {PushResult}
     */
    push(frame) {
      if (!frame || typeof frame.data !== 'string' || frame.data === '') {
        return { ok: false, error: 'frame has no image data' };
      }
      if (!ALLOWED_MIME.has(frame.mimeType)) {
        return { ok: false, error: `unsupported frame mime type "${frame.mimeType}"` };
      }
      if (frame.data.length > MAX_FRAME_BYTES) {
        return { ok: false, error: `frame too large (${frame.data.length} > ${MAX_FRAME_BYTES} base64 chars)` };
      }
      // Replace rather than mutate: nothing else holds a reference, and a
      // reader that already called take() must keep the array it was given.
      frames = [...frames, {
        data: frame.data,
        mimeType: frame.mimeType,
        source: frame.source,
        capturedAt: frame.capturedAt,
      }].slice(-size);
      return { ok: true };
    },

    /**
     * The buffered frames as Pi `ImageContent` blocks, oldest first -- the exact
     * shape both `PromptOptions.images` and the claude backend expect.
     *
     * Does NOT drain. A follow-up question about the same screen deserves the
     * same frames, and the sharer may have stopped sending by then.
     */
    take() {
      return frames.map((f) => ({ type: 'image', data: f.data, mimeType: f.mimeType }));
    },

    /** Metadata for logging and for telling the agent how fresh the view is. */
    describe() {
      return frames.map((f) => ({ source: f.source, capturedAt: f.capturedAt, bytes: f.data.length }));
    },

    clear() {
      frames = [];
    },
  };
}
