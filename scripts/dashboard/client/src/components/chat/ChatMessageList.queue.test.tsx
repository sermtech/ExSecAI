// @vitest-environment jsdom
/**
 * A queued message in the transcript (chat UX plan L, 2026-10-29; finding P-1). A
 * prompt the server holds behind the running turn is drawn AFTER that turn's
 * activity and reply -- it used to draw above the reply while it streamed -- with a
 * quiet "Queued" chip (glyph + word, position when more than one waits) and two
 * actions, Edit and Remove. It has no Rewind or Branch: it is not saved yet.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import ChatMessageList from './ChatMessageList';
import type { ChatMessage } from '../../hooks/useChatSocket';

vi.mock('./capabilities/CapabilityCard', () => ({ default: () => null }));
vi.mock('../generative-ui/UiBlocks', () => ({ default: () => null }));

afterEach(cleanup);

const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', content: 'first question', timestamp: 1 },
  { id: 'q1', role: 'user', content: 'second question', timestamp: 2 },
  { id: 'q2', role: 'user', content: 'third question', timestamp: 3 },
];

function renderList(over: Partial<React.ComponentProps<typeof ChatMessageList>> = {}) {
  return render(
    <ChatMessageList
      messages={messages}
      isStreaming
      currentStreamText="the reply so far"
      liveActivity={null}
      agentPhase="streaming"
      phaseStartedAt={Date.now()}
      messagesContainerRef={{ current: null }}
      messagesEndRef={{ current: null }}
      onScroll={() => {}}
      onRewindToMessage={() => {}}
      onForkFromMessage={() => {}}
      queuedIds={['q1', 'q2']}
      onRemoveQueued={() => {}}
      onEditQueued={() => {}}
      {...over}
    />,
  );
}

const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe('a queued message', () => {
  it('is drawn after the running reply, in queue order', () => {
    renderList({ queuedIds: ['q2', 'q1'] });
    const reply = screen.getByText('the reply so far');
    const second = screen.getByText('second question');
    const third = screen.getByText('third question');
    expect(follows(screen.getByText('first question'), reply)).toBe(true);
    expect(follows(reply, third)).toBe(true);
    expect(follows(third, second)).toBe(true);
  });

  it('carries a Queued chip with its position when more than one waits, and a glyph beside the word', () => {
    renderList();
    const rows = screen.getAllByTestId('queued-message');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('Queued 1 of 2')).toBeTruthy();
    expect(within(rows[1]).getByText('Queued 2 of 2')).toBeTruthy();
    expect(rows[0].querySelector('svg')).not.toBeNull();
  });

  it('a single queued message says just "Queued"', () => {
    renderList({ queuedIds: ['q1'] });
    expect(within(screen.getByTestId('queued-message')).getByText('Queued')).toBeTruthy();
  });

  it('Remove and Edit name the message they act on', () => {
    const onRemoveQueued = vi.fn();
    const onEditQueued = vi.fn();
    renderList({ queuedIds: ['q1'], onRemoveQueued, onEditQueued });
    fireEvent.click(screen.getByRole('button', { name: 'Remove queued message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit queued message' }));
    expect(onRemoveQueued).toHaveBeenCalledWith('q1');
    expect(onEditQueued).toHaveBeenCalledWith('q1');
  });

  it('offers no Rewind or Branch (it is not saved yet); a sent message still does', () => {
    renderList({ queuedIds: ['q1'] });
    const row = screen.getByTestId('queued-message');
    expect(within(row).queryByRole('button', { name: 'Rewind to this message' })).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Branch from this message' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Rewind to this message' }).length).toBeGreaterThan(0);
  });

  it('with nothing queued the list is unchanged: no chip, transcript order kept', () => {
    renderList({ queuedIds: [], currentStreamText: '', agentPhase: 'idle', isStreaming: false });
    expect(screen.queryByTestId('queued-message')).toBeNull();
    expect(follows(screen.getByText('first question'), screen.getByText('third question'))).toBe(true);
  });
});
