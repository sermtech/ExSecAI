/**
 * THE LIVE WORDS OF A WAKE TURN, drawn in the chat on screen when the turn will
 * land there (docs/plans/2026-10-29-live-preview-everywhere.md).
 *
 * The header pill is unchanged; on a phone, where the pill is hidden, this is
 * the only place the words show. Re-published when the view moves, so a preview
 * never stays in a chat the turn is no longer going to. WHERE to draw comes from
 * `wakePreviewPlacement`, the one rule; this hook only feeds it and publishes.
 * Mounted once, in Layout, under ChatViewProvider.
 */
import { useEffect } from 'react';
import { useChatView } from './useChatView';
import { wakePreviewPlacement, wakePreviewText, type WakePreviewContext } from '../lib/livePreview';
import type { VoiceState } from '../lib/voiceSessionMachine';

export interface WakeComposerPreviewInput {
  state: VoiceState;
  interim: string;
  addressHeard: string | null;
  /** The session's lead-in words, so the address is stripped as the final strips it. */
  leadInWords?: readonly string[];
}

export function useWakeComposerPreview(
  wake: WakeComposerPreviewInput,
  routing: Pick<WakePreviewContext, 'mode' | 'unaddressed' | 'agents'>,
  displayedWorkspaceId: string,
  mainChatWorkspaceId: string,
): void {
  const { previewDisplayedComposer } = useChatView();
  const { addressHeard } = wake;
  const text = wake.state === 'capturing'
    ? wakePreviewText(wake.interim, { mode: routing.mode, agents: routing.agents, addressHeard }, wake.leadInWords)
    : '';
  const placement = text
    ? wakePreviewPlacement({
      mode: routing.mode, unaddressed: routing.unaddressed, agents: routing.agents,
      addressHeard, displayedWorkspaceId, mainChatWorkspaceId,
    })
    : null;
  const sends = placement?.sends;
  useEffect(() => {
    previewDisplayedComposer('wake', sends === undefined ? null : { text, sends });
  }, [previewDisplayedComposer, text, sends, displayedWorkspaceId]);
}
