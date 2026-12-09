// @vitest-environment jsdom
// A wake turn's live words reach the composer on screen only while it captures,
// only when the turn lands there, and clear when it stops
// (docs/plans/2026-10-29-live-preview-everywhere.md).
import { describe, it, expect, afterEach } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { ChatViewProvider } from '../contexts/ChatViewContext';
import { useChatView } from './useChatView';
import { useWakeComposerPreview, type WakeComposerPreviewInput } from './useWakeComposerPreview';
import { MAIN_CHAT_VIEW_KEY } from '../lib/chatViewModel';
import type { VoiceRoutingAgent } from '../lib/voiceDefaults';
import { MAIN_CHAT_WORKSPACE_ID } from '../lib/voiceRouting';

afterEach(cleanup);

const MAIN = MAIN_CHAT_WORKSPACE_ID;
type Props = { wake: WakeComposerPreviewInput; displayed: string; mode: 'single' | 'multi' };
const agents: VoiceRoutingAgent[] = [{ phrase: 'agent church', workspaceId: 'ws-church' }];

function setup(initial: Props) {
  const seen: unknown[] = [];
  function Register() {
    const { registerComposerPreview } = useChatView();
    useEffect(() => registerComposerPreview(MAIN_CHAT_VIEW_KEY, (s, p) => seen.push([s, p])), [registerComposerPreview]);
    return null;
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ChatViewProvider><Register />{children}</ChatViewProvider>
  );
  const view = renderHook((p: Props) => useWakeComposerPreview(
    p.wake, { mode: p.mode, unaddressed: 'current', agents }, p.displayed, MAIN,
  ), { wrapper, initialProps: initial });
  return { seen, rerender: view.rerender };
}

const capturing = (interim: string, addressHeard: string | null = null): WakeComposerPreviewInput =>
  ({ state: 'capturing', interim, addressHeard });

describe('useWakeComposerPreview', () => {
  it('draws the live words while capturing, sent alone, then clears when capture ends', () => {
    const { seen, rerender } = setup({ wake: capturing('what is on'), displayed: MAIN, mode: 'single' });
    expect(seen.at(-1)).toEqual(['wake', { text: 'what is on', sends: true }]);
    rerender({ wake: capturing('what is on my calendar'), displayed: MAIN, mode: 'single' });
    expect(seen.at(-1)).toEqual(['wake', { text: 'what is on my calendar', sends: true }]);
    rerender({ wake: { state: 'armed', interim: '', addressHeard: null }, displayed: MAIN, mode: 'single' });
    expect(seen.at(-1)).toEqual(['wake', null]);
  });

  it('a partial left over after capture is not drawn', () => {
    const { seen } = setup({ wake: { state: 'armed', interim: 'stale', addressHeard: null }, displayed: MAIN, mode: 'single' });
    expect(seen).toEqual([]);
  });

  it('a turn addressed to an agent that is not on screen is not drawn here', () => {
    const { seen, rerender } = setup({ wake: capturing('fix'), displayed: MAIN, mode: 'multi' });
    expect(seen.at(-1)).toEqual(['wake', { text: 'fix', sends: true }]);
    rerender({ wake: capturing('agent church fix the', 'agent church'), displayed: MAIN, mode: 'multi' });
    expect(seen.at(-1)).toEqual(['wake', null]);
  });

  it('a turn addressed to the chat on screen draws its words without the address', () => {
    const { seen } = setup({
      wake: { ...capturing('agent church, fix the', 'agent church'), leadInWords: ['jarvis'] },
      displayed: 'ws-church', mode: 'multi',
    });
    // The harness's provider shows its registered composer; the placement read
    // 'ws-church' as the chat on screen, which is what the address names.
    expect(seen.at(-1)).toEqual(['wake', { text: 'fix the', sends: true }]);
  });
});
