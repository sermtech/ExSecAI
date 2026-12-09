import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ChatMessageList from './ChatMessageList';
import type { ChatMessage } from '../../hooks/useChatSocket';
import type { ActivityRecord, CardRef, UiBlock } from '../../lib/agent-activity-types';

// A capability card fetches its record and subscribes to the hub; here only its
// PLACEMENT is under test, so it is a marker naming the card it was given.
vi.mock('./capabilities/CapabilityCard', () => ({
  default: ({ card }: { card: CardRef }) => <div data-capability-card={card.id}>{card.title}</div>,
}));

// show_ui blocks: only their PLACEMENT is under test here (the real renderer is
// components/generative-ui/UiBlockView.test.tsx), so a marker naming each block.
vi.mock('../generative-ui/UiBlocks', () => ({
  default: ({ blocks }: { blocks?: UiBlock[] }) => <>{blocks?.map((b) => <div key={b.id} data-ui-block={b.id}>{b.title}</div>)}</>,
}));

// The idle TTS play button is TtsPlaybackButton in its Volume2 state, which
// renders title="Read aloud" (there is no aria-label). This marker is the
// observable contract for "a play button is present".
const PLAY_BUTTON_MARKER = 'title="Read aloud"';

function renderWithMessages(messages: ChatMessage[], tts: boolean) {
  return renderToStaticMarkup(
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
      // Real callers (ChatPanel, AgentLane) always wire play+stop together,
      // both gated on a single "TTS enabled" flag. Mirror that here.
      onPlayMessage={tts ? vi.fn() : undefined}
      onStopMessage={tts ? vi.fn() : undefined}
    />,
  );
}

describe('ChatMessageList TTS play buttons', () => {
  const messages: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Hello', timestamp: 1 },
    { id: 'a1', role: 'assistant', content: 'Hi there', timestamp: 2 },
    { id: 's1', role: 'system', content: 'System note', timestamp: 3 },
  ];

  // Given a chat that wires TTS (both play and stop, as every real caller does)
  // When the message list renders user, assistant, and system messages
  // Then exactly one play button appears -- on the assistant message only.
  it('renders a play button for assistant messages only when TTS is wired', () => {
    const markup = renderWithMessages(messages, true);

    expect(markup).toContain(PLAY_BUTTON_MARKER);
    expect(markup.match(/title="Read aloud"/g)?.length).toBe(1);
  });

  // Given a chat that does not wire TTS (e.g. AgentDock passes neither handler)
  // When the message list renders the same messages
  // Then no play button appears -- TTS chrome is fully absent.
  it('renders no play button when TTS is not wired', () => {
    const markup = renderWithMessages(messages, false);

    expect(markup).not.toContain(PLAY_BUTTON_MARKER);
  });
});

function renderStreaming(agentPhase: string) {
  return renderToStaticMarkup(
    <ChatMessageList
      messages={[{ id: 'u1', role: 'user', content: 'Hi', timestamp: 1 }]}
      isStreaming={true}
      currentStreamText=""
      liveActivity={null}
      agentPhase={agentPhase as never}
      phaseStartedAt={Date.now()}
      messagesContainerRef={{ current: null }}
      messagesEndRef={{ current: null }}
      onScroll={() => {}}
    />,
  );
}

describe('ChatMessageList thinking indicator', () => {
  it('renders a prominent thinking indicator with animated dots while waiting for the first token', () => {
    const markup = renderStreaming('preparing-response');
    expect(markup).toContain('data-testid="thinking-indicator"');
    expect(markup).toContain('Preparing response');
    // Three staggered typing dots signal the wait is alive.
    expect((markup.match(/animate-bounce/g) || []).length).toBe(3);
  });

  it('does not render the thinking indicator once the agent is idle', () => {
    const markup = renderStreaming('idle');
    expect(markup).not.toContain('data-testid="thinking-indicator"');
  });
});

const RECORD: ActivityRecord = {
  v: 1,
  harness: 'pi',
  reported: { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true },
  items: [{ kind: 'tool', stepId: 't1', tool: 'bash', input: { command: 'ls' }, status: 'running', startedAt: 1 }],
};

describe('ChatMessageList agent activity', () => {
  // Given a finished reply that carries its run's activity
  // When the list renders
  // Then the activity sits on the reply, COLLAPSED (aria-expanded=false).
  it('renders a saved record collapsed on its assistant message', () => {
    const markup = renderWithMessages([
      { id: 'u1', role: 'user', content: 'list files', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: 'done', timestamp: 2, activity: { ...RECORD, items: [{ ...RECORD.items[0], status: 'done', endedAt: 2 } as ActivityRecord['items'][number]] } },
    ], false);
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('Thought · 1 tool');
    expect(markup, 'collapsed: the tool row is not rendered').not.toContain('>bash<');
  });

  it('renders the live record under the phase indicator, collapsed, and names the running tool', () => {
    const markup = renderToStaticMarkup(
      <ChatMessageList
        messages={[{ id: 'u1', role: 'user', content: 'Hi', timestamp: 1 }]}
        isStreaming={true}
        currentStreamText=""
        liveActivity={RECORD}
        agentPhase="tool-running"
        phaseStartedAt={Date.now()}
        messagesContainerRef={{ current: null }}
        messagesEndRef={{ current: null }}
        onScroll={() => {}}
      />,
    );
    expect(markup).toContain('Running bash...');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('Thinking · 1 tool');
  });
});

describe('ChatMessageList capability cards', () => {
  const CARD: CardRef = { v: 1, id: 'card-1', capability: 'council', kind: 'confirm', title: 'Move to HQ?' };
  const WITH_ITEMS: ActivityRecord = {
    ...RECORD,
    items: [{ ...RECORD.items[0], status: 'done', endedAt: 2 } as ActivityRecord['items'][number]],
    cards: [CARD],
  };

  /** Index of the card marker vs the activity section; -1 means absent. */
  function positions(markup: string) {
    return { card: markup.indexOf('data-capability-card="card-1"'), activity: markup.indexOf('data-testid="agent-activity"') };
  }

  // Given a finished reply whose tools returned a card
  // When it renders (activity collapsed, as always)
  // Then the card is drawn OUTSIDE and ABOVE the collapsed activity section.
  it('renders msg.activity.cards above and outside the collapsed activity', () => {
    const markup = renderWithMessages([
      { id: 'u1', role: 'user', content: 'convene a council', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: 'A confirm card is shown.', timestamp: 2, activity: WITH_ITEMS },
    ], false);
    const { card, activity } = positions(markup);
    expect(card).toBeGreaterThan(-1);
    expect(activity).toBeGreaterThan(-1);
    expect(card, 'card precedes the activity section').toBeLessThan(activity);
    const activitySection = markup.slice(activity);
    expect(activitySection, 'the card is not inside the collapsed section').not.toContain('data-capability-card');
  });

  // Save level "Nothing" keeps cards with no items: AgentActivity draws nothing
  // then, and the card must still be there.
  it('renders the cards of a record with no items (save level none)', () => {
    const markup = renderWithMessages([
      { id: 'a1', role: 'assistant', content: 'done', timestamp: 2, activity: { ...RECORD, items: [], cards: [CARD] } },
    ], false);
    expect(markup).toContain('data-capability-card="card-1"');
    expect(markup).not.toContain('data-testid="agent-activity"');
  });

  it('renders liveActivity.cards in the live region, above the live activity', () => {
    const markup = renderToStaticMarkup(
      <ChatMessageList
        messages={[{ id: 'u1', role: 'user', content: 'Hi', timestamp: 1 }]}
        isStreaming={true}
        currentStreamText=""
        liveActivity={{ ...RECORD, cards: [CARD] }}
        agentPhase="tool-running"
        phaseStartedAt={Date.now()}
        messagesContainerRef={{ current: null }}
        messagesEndRef={{ current: null }}
        onScroll={() => {}}
      />,
    );
    const { card, activity } = positions(markup);
    expect(card).toBeGreaterThan(-1);
    expect(card).toBeLessThan(activity);
  });
});

// docs/plans/2026-10-08-generative-ui.md 4.4: a show_ui block is part of the answer, so it
// sits after the cards and OUTSIDE the collapsed activity, live and committed, at every
// save level.
describe('ChatMessageList show_ui blocks', () => {
  const CARD: CardRef = { v: 1, id: 'card-1', capability: 'council', kind: 'confirm', title: 'Move to HQ?' };
  const UI: UiBlock = { v: 1, id: 'ui-1', title: 'Inbox', source: 'root = Stack([])' };
  const WITH_ITEMS: ActivityRecord = {
    ...RECORD,
    items: [{ ...RECORD.items[0], status: 'done', endedAt: 2 } as ActivityRecord['items'][number]],
    cards: [CARD],
    ui: [UI],
  };
  const at = (markup: string, s: string) => markup.indexOf(s);

  it('renders msg.activity.ui after the cards and before the collapsed activity', () => {
    const markup = renderWithMessages([
      { id: 'a1', role: 'assistant', content: 'Here is your inbox.', timestamp: 2, activity: WITH_ITEMS },
    ], false);
    const ui = at(markup, 'data-ui-block="ui-1"');
    expect(ui).toBeGreaterThan(at(markup, 'data-capability-card="card-1"'));
    expect(ui).toBeLessThan(at(markup, 'data-testid="agent-activity"'));
  });

  it('renders the blocks of a record with no items (save level none)', () => {
    const markup = renderWithMessages([
      { id: 'a1', role: 'assistant', content: 'done', timestamp: 2, activity: { ...RECORD, items: [], ui: [UI] } },
    ], false);
    expect(markup).toContain('data-ui-block="ui-1"');
  });

  it('renders liveActivity.ui in the live region, before the live activity', () => {
    const markup = renderToStaticMarkup(
      <ChatMessageList
        messages={[{ id: 'u1', role: 'user', content: 'Hi', timestamp: 1 }]}
        isStreaming={true}
        currentStreamText=""
        liveActivity={{ ...RECORD, ui: [UI] }}
        agentPhase="tool-running"
        phaseStartedAt={Date.now()}
        messagesContainerRef={{ current: null }}
        messagesEndRef={{ current: null }}
        onScroll={() => {}}
      />,
    );
    const ui = at(markup, 'data-ui-block="ui-1"');
    expect(ui).toBeGreaterThan(-1);
    expect(ui).toBeLessThan(at(markup, 'data-testid="agent-activity"'));
  });
});

/**
 * The reply being written renders as MARKDOWN with a typing caret (2026-10-07).
 * It used to be a monospace <pre> that jumped to formatted markdown the moment
 * the turn committed -- the formatting arrived all at once, after the fact.
 */
describe('the in-flight reply', () => {
  function renderStreaming(currentStreamText: string, messages: ChatMessage[] = []) {
    return renderToStaticMarkup(
      <ChatMessageList
        messages={messages}
        isStreaming={true}
        currentStreamText={currentStreamText}
        liveActivity={null}
        agentPhase="streaming"
        phaseStartedAt={Date.now()}
        messagesContainerRef={{ current: null }}
        messagesEndRef={{ current: null }}
        onScroll={() => {}}
      />,
    );
  }

  it('renders as markdown, not as monospace raw text', () => {
    const markup = renderStreaming('Here is **bold** text.\n\n- first item\n- second');
    expect(markup).toContain('<strong>bold</strong>');
    expect(markup).toContain('<li>first item</li>');
    expect(markup).not.toContain('font-mono');
  });

  it('carries the typing caret while it is being written', () => {
    expect(renderStreaming('Working on it')).toContain('prose-markdown-caret');
  });

  it('a committed message never carries the caret', () => {
    const markup = renderStreaming('', [{ id: 'a1', role: 'assistant', content: 'Done.', timestamp: 2 }]);
    expect(markup).toContain('Done.');
    expect(markup).not.toContain('prose-markdown-caret');
  });
});

/*
 * Calm redesign (2026-10-27, docs/design/calm-redesign/BRIEF.md): the owner's
 * message is a quiet bubble in the prose font -- no monospace, no accent left
 * border -- and the agent's reply is plain text with no bubble behind it.
 */
describe('calm message look', () => {
  const markup = () => renderWithMessages([
    { id: 'u1', role: 'user', content: 'Find events', timestamp: 1 },
    { id: 'a1', role: 'assistant', content: 'Handed it to a task.', timestamp: 2 },
  ], false);

  it('the user message is a prose-font bubble with no accent left border', () => {
    const html = markup();
    const user = /<div[^>]*data-msg-role="user"[^>]*>/.exec(html)?.[0] ?? '';
    expect(user).not.toBe('');
    expect(user).not.toContain('font-mono');
    expect(user).not.toContain('border-l');
    expect(user).toContain('bg-surface-2');
  });

  it('the assistant reply has no bubble background', () => {
    const html = markup();
    const reply = /<div[^>]*data-msg-role="assistant"[^>]*>/.exec(html)?.[0] ?? '';
    expect(reply).not.toBe('');
    expect(reply).not.toMatch(/\bbg-/);
  });
});

// Owner, 2026-10-27: the chip under a sent message is an icon, not a sentence.
describe('the location chip is icon only', () => {
  const chip = (location: ChatMessage['location']) => {
    const html = renderWithMessages([{ id: 'u1', role: 'user', content: 'Where am I', timestamp: 1, location }], false);
    const visible = html.replace(/<[^>]*>/g, '');
    const span = /<div class="flex mt-1 ([^"]*)"><span role="img"[^>]*>/.exec(html);
    return { visible, cls: span?.[1] ?? '', tag: span?.[0] ?? '' };
  };

  it('a turn that carried a position shows a muted pin, its words only in the tooltip', () => {
    const { visible, cls, tag } = chip({ accuracyM: 14 });
    expect(visible).toBe('Where am I');
    expect(cls).toBe('text-fg-muted');
    expect(tag).toContain('aria-label="location sent, within 14 m"');
    expect(tag).toContain('title="location sent, within 14 m"');
  });

  it('a turn that did not shows an orange pin, its reason only in the tooltip', () => {
    const { visible, cls, tag } = chip({ failure: 'timeout' });
    expect(visible).toBe('Where am I');
    expect(cls).toBe('text-warn');
    expect(tag).toContain('title="location NOT sent -- the fix timed out"');
  });
});

// Calm fixes, 2026-10-27.
describe('ChatMessageList: empty replies, copy, and quiet notices', () => {
  // CHAT-17: four empty assistant messages drew four lone speaker icons.
  it('draws nothing for an assistant message with no words and no activity', () => {
    const markup = renderWithMessages([
      { id: 'a1', role: 'assistant', content: '', timestamp: 1 },
      { id: 'a2', role: 'assistant', content: '   \n', timestamp: 2 },
    ], true);
    expect(markup).not.toContain('data-msg-role="assistant"');
    expect(markup).not.toContain(PLAY_BUTTON_MARKER);
  });

  it('keeps the activity of a reply that only used tools, without a Read aloud for no words', () => {
    const record: ActivityRecord = { v: 1, startedAt: 1, endedAt: 2, items: [] } as unknown as ActivityRecord;
    const markup = renderWithMessages([{ id: 'a1', role: 'assistant', content: '', timestamp: 1, activity: record }], true);
    expect(markup).toContain('data-msg-role="assistant"');
    expect(markup).not.toContain(PLAY_BUTTON_MARKER);
  });

  // CHAT-21: no way to copy a reply.
  it('offers Copy on a reply with words, beside Read aloud', () => {
    const markup = renderWithMessages([{ id: 'a1', role: 'assistant', content: 'Hi there', timestamp: 1 }], false);
    expect(markup).toContain('aria-label="Copy reply"');
  });

  // CHAT-22: a deliberate Stop read as a red error line.
  it('draws a notice muted and an error in the error colour', () => {
    const markup = renderWithMessages([
      { id: 's1', role: 'system', content: 'Stopped', tone: 'muted', timestamp: 1 },
      { id: 's2', role: 'system', content: '[API error] overloaded', timestamp: 2 },
    ], false);
    expect(markup).toMatch(/class="[^"]*text-fg-muted[^"]*">Stopped</);
    expect(markup).toMatch(/class="[^"]*text-err[^"]*">\[API error\] overloaded</);
  });
});

// The empty state's suggestions are a SLOT (2026-10-29): the list renders what the
// caller passes and owns no suggestion content, so the three generic chips are gone.
describe('ChatMessageList empty-state suggestions', () => {
  const empty = (extra: Record<string, unknown> = {}) => renderToStaticMarkup(
    <ChatMessageList
      messages={[]}
      isStreaming={false}
      currentStreamText=""
      liveActivity={null}
      agentPhase="idle"
      phaseStartedAt={1}
      messagesContainerRef={{ current: null }}
      messagesEndRef={{ current: null }}
      onScroll={() => {}}
      {...extra}
    />,
  );

  it('renders the emptySuggestions slot in an empty chat', () => {
    expect(empty({ emptySuggestions: <span data-slot="s">mine</span> })).toContain('data-slot="s"');
  });

  it('without the slot renders no suggestion chips, and none of the old static ones', () => {
    const markup = empty();
    for (const old of ['Check system status', 'Summarize today', 'Create a task']) expect(markup).not.toContain(old);
    expect(markup).toContain('Send a message to start chatting with the agent.');
    expect(markup).toContain('Hold the mic button for voice input.');
  });
});
