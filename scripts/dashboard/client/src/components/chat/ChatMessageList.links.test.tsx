// @vitest-environment jsdom
/**
 * A chat address in a reply (Chief's notices, or Chief naming a chat) renders as
 * a chip with the chat's name; a tap opens that chat -- beside this one where the
 * split view is available, else in its place with a way back (ChatPanel).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ChatMessageList from './ChatMessageList';
import { ChatTitles } from '../../contexts/chat-titles';
import { ChatNoticeScope } from '../../contexts/chat-notice-scope';
import { OPEN_CHAT_PANEL_EVENT } from '../../lib/chat-open';
import type { ChatMessage } from '../../hooks/useChatSocket';

vi.mock('./capabilities/CapabilityCard', () => ({ default: () => null }));
vi.mock('../generative-ui/UiBlocks', () => ({ default: () => null }));

afterEach(cleanup);

function renderReply(content: string, titleOf: (key: string) => string | null = () => null, opts: { role?: 'assistant' | 'user'; inPanel?: boolean; pane?: 'focused' | 'passive' } = {}) {
  const messages: ChatMessage[] = [{ id: 'a1', role: opts.role ?? 'assistant', content, timestamp: 1 }];
  const list = (
    <ChatTitles.Provider value={titleOf}>
      <ChatMessageList
        messages={messages}
        isStreaming={false}
        currentStreamText=""
        liveActivity={null}
        agentPhase="idle"
        phaseStartedAt={Date.now()}
        messagesContainerRef={{ current: null }}
        messagesEndRef={{ current: null }}
        onScroll={() => {}}
      />
    </ChatTitles.Provider>
  );
  const inPane = opts.pane ? <div data-split-pane="" data-focused={opts.pane === 'focused' ? 'true' : 'false'}>{list}</div> : list;
  render(<ChatNoticeScope.Provider value={opts.inPanel ?? true}>{inPane}</ChatNoticeScope.Provider>);
}

function captureOpens() {
  const seen: unknown[] = [];
  const on = (e: Event) => seen.push((e as CustomEvent).detail);
  window.addEventListener(OPEN_CHAT_PANEL_EVENT, on);
  return { seen, stop: () => window.removeEventListener(OPEN_CHAT_PANEL_EVENT, on) };
}

describe('ChatMessageList: chat links', () => {
  it('draws a chat address as a link chip named after the chat', () => {
    renderReply('- stopped running and asks the owner: fw-work / "Flake" -- "which branch?" [workspace/fw-work/ac-2]',
      (k) => (k === 'fw-work/ac-2' ? 'Flake' : null));
    expect(screen.getByRole('link', { name: 'Open chat Flake' })).toBeTruthy();
    // The chip replaces the raw address: the owner reads a name, not an id.
    expect(document.body.textContent).not.toContain('[workspace/fw-work/ac-2]');
  });

  it('a chip for a chat the list does not know says "Open chat"', () => {
    renderReply('errored [general/general/gone]');
    expect(screen.getByRole('link', { name: 'Open chat' })).toBeTruthy();
  });

  it('a tap asks the panel to open that chat from a link, beside this one where it can', () => {
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, on);
    try {
      renderReply('done [workspace/fw-work/ac-2]', () => 'Flake');
      fireEvent.click(screen.getByRole('link', { name: 'Open chat Flake' }));
      expect(seen).toEqual([{ chat: 'fw-work/ac-2', toSide: true, fromLink: true }]);
    } finally {
      window.removeEventListener(OPEN_CHAT_PANEL_EVENT, on);
    }
  });

  // Found in review: a batch holding an errored / asks-the-owner / stuck line is a
  // DECISION, delivered to Chief as a USER message (owner-outbox -> deliver ->
  // main-chat-pool#_runNote) -- the notes most worth a tap.
  it('a delivered [Fleet update] (a user message) gets chips too', () => {
    renderReply('[Fleet update]\n- errored: fw-work / "Flake" -- boom [workspace/fw-work/ac-2]', () => 'Flake', { role: 'user' });
    expect(screen.getByRole('link', { name: 'Open chat Flake' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('[workspace/fw-work/ac-2]');
    expect(document.body.textContent).toContain('errored: fw-work / "Flake" -- boom');
  });

  // A tap in the PASSIVE pane of a split (a pinned Chief beside a worker chat)
  // must not replace the pane holding the link: it shows in the focused pane.
  it('a chip in the passive split pane opens in the focused pane (not beside itself)', () => {
    const { seen, stop } = captureOpens();
    try {
      renderReply('done [workspace/fw-work/ac-2]', () => 'Flake', { pane: 'passive' });
      fireEvent.click(screen.getByRole('link', { name: 'Open chat Flake' }));
      expect(seen).toEqual([{ chat: 'fw-work/ac-2', toSide: false, fromLink: true }]);
    } finally { stop(); }
  });

  // Outside the chat panel (AgentLane, AgentDock on the workspace page) there is no
  // chat the link was "in" to go back to: a plain open.
  it('outside the chat panel a chip is a plain open, with no way back', () => {
    const { seen, stop } = captureOpens();
    try {
      renderReply('done [workspace/fw-work/ac-2]', () => null, { inPanel: false });
      fireEvent.click(screen.getByRole('link', { name: 'Open chat' }));
      expect(seen).toEqual([{ chat: 'fw-work/ac-2' }]);
    } finally { stop(); }
  });

  it('an ordinary link in a reply is still a link', () => {
    renderReply('see [docs](https://example.com)');
    expect(document.querySelector('a[href="https://example.com"]')).not.toBeNull();
  });
});
