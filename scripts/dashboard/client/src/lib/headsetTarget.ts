/**
 * Where a headset button press goes in this tab (docs/plans/2026-10-21-headset-button.md).
 *
 * `hooks/useHeadsetButton.ts` hears the button (Media Session play/pause/stop, or a
 * `MediaPlayPause` keydown) and lives in Layout; the microphone it should toggle is
 * a `VoiceInput` deep inside the chat panel. They have no common owner, so the
 * composer REGISTERS itself here and the hook presses whatever is registered --
 * the `ChatViewContext.registerComposer` pattern, as a module because the hook is
 * mounted above every provider that could carry it.
 *
 * The last registration wins. An unregister removes ONLY its own entry: a remount
 * can register the replacement before the old one's cleanup runs, and an
 * unconditional clear would then drop the live composer (registerComposer's reason).
 * Entries are kept as a stack rather than one slot, so when the newest composer
 * unmounts the one under it becomes the target again instead of nothing.
 */

/** The browser outputs a device may choose (`HEADSET_BROWSER_OUTPUTS` on the server). */
export type HeadsetOutput = 'composer' | 'composer_send';

export interface HeadsetTarget {
  /** Toggle the microphone. `composer_send` sends what was dictated on stop. */
  press: (output: HeadsetOutput) => void;
  isListening: () => boolean;
}

const targets: HeadsetTarget[] = [];

export function registerHeadsetTarget(t: HeadsetTarget): () => void {
  targets.push(t);
  return () => {
    const i = targets.lastIndexOf(t);
    if (i !== -1) targets.splice(i, 1);
  };
}

export function pressHeadsetTarget(output: HeadsetOutput): 'pressed' | 'no_target' {
  const t = targets[targets.length - 1];
  if (!t) return 'no_target';
  t.press(output);
  return 'pressed';
}

/** Tests only: module state outlives a test. */
export function resetHeadsetTargetsForTest(): void {
  targets.length = 0;
}
