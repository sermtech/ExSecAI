import { useCallback, useRef, useState } from 'react';
import { captureOneFrame, canCaptureScreen } from '../lib/captureOneFrame';
import { useSurfaceNotice } from './useSurfaceNotice';

/** What the composer's attachment lane needs to hold a captured frame. */
type AddImage = (image: { data: string; mimeType: string; name: string }) => void;

/**
 * Take a screenshot and drop it into a composer's attachments.
 *
 * ONE handler for all three composers (ChatPanel, AgentLane, AgentDock), which
 * already share `ChatInputBar` for the button itself. Three copies would be
 * three chances to get the cancelled-picker case wrong -- and that is the
 * COMMON case, since closing the picker is what a person does most often after
 * opening it. It must not look like a failure.
 *
 * @returns the click handler, or `undefined` where the platform has no screen
 *   capture at all (every phone; any insecure origin). ChatInputBar renders the
 *   button only when this exists, so the control is absent rather than broken.
 */
export function useScreenAttach(addImage: AddImage): (() => Promise<void>) | undefined {
  const showNotice = useSurfaceNotice();
  // Read once per mount: a lazy initialiser keeps the capability check out of
  // the render body, which the React compiler treats as impure.
  const [supported] = useState(canCaptureScreen);
  // The picker is modal, but a double click before it paints would otherwise
  // queue two, and the second frame would arrive after the person believed
  // they were finished. A ref, not state: this must not cause a render.
  const busyRef = useRef(false);

  const handler = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const frame = await captureOneFrame();
      // A time, because a person attaching two screenshots in one turn needs to
      // tell them apart in the chips, and there is no filename to inherit.
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '-');
      addImage({ data: frame.data, mimeType: frame.mimeType, name: `Screen ${stamp}.jpg` });
    } catch (err) {
      // Cancelling the picker raises NotAllowedError, and so does a policy
      // block; the browser gives no way to tell them apart. Staying silent is
      // the right trade because the cancel is overwhelmingly the likelier of
      // the two, and a toast on every dismissed picker trains people to ignore
      // toasts. Every other failure is reported by name.
      if (err instanceof Error && err.name === 'NotAllowedError') return;
      showNotice('error', err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
    }
  }, [addImage, showNotice]);

  return supported ? handler : undefined;
}
