// @vitest-environment jsdom
// Touch targets on the chat surfaces (DESIGN-SYSTEM.md Rules H2-H4). jsdom has no
// layout and no `pointer: coarse`, so these pin the CLASS CONTRACT the phone gate
// (test/manual/touch-target-gate.mjs --chat) measures in WebKit: every control is
// 44px on a finger with a square hit layer, and nothing is hidden at rest except
// for a fine pointer.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ChatMessageList from './ChatMessageList';
import ChatInputBar, { type ChatInputBarProps } from './ChatInputBar';
import AgentActivity from './AgentActivity';
import ChatTabs from './ChatTabs';
import AttachViewChip from './AttachViewChip';
import type { ActivityRecord } from '../../lib/agent-activity-types';

vi.mock('../VoiceInput', () => ({ default: () => <button type="button" title="mic">mic</button> }));
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};

afterEach(() => cleanup());

const tokens = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
/** 44x44 on a finger, with the square border-box hit layer WebKit needs. */
function expectTouchHit(el: Element) {
  const t = tokens(el);
  expect(t, el.outerHTML).toContain('coarse:min-h-11');
  expect(t, el.outerHTML).toContain('coarse:min-w-11');
  expect(t, el.outerHTML).toContain('before:-inset-px');
}
/** Never hidden at rest for a finger: any opacity-0 is fine:-scoped. */
function expectNotHoverOnly(el: Element) {
  const t = tokens(el);
  expect(t, el.outerHTML).not.toContain('opacity-0');
  expect(t, el.outerHTML).not.toContain('group-hover:opacity-100');
}

const RECORD: ActivityRecord = {
  v: 1,
  harness: 'pi',
  reported: { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true },
  items: [{ kind: 'tool', stepId: 't1', tool: 'bash', input: { command: 'ls' }, status: 'done', startedAt: 1, endedAt: 2, output: 'x' }],
};

function list(over: Partial<Parameters<typeof ChatMessageList>[0]> = {}) {
  return render(
    <ChatMessageList
      messages={[
        { id: 'u1', role: 'user', content: 'Hello', timestamp: 1 },
        { id: 'a1', role: 'assistant', content: 'Hi', timestamp: 2, activity: RECORD },
      ]}
      isStreaming={false}
      currentStreamText=""
      liveActivity={null}
      agentPhase="idle"
      phaseStartedAt={1}
      messagesContainerRef={{ current: null }}
      messagesEndRef={{ current: null }}
      onScroll={() => {}}
      onPlayMessage={vi.fn()}
      onStopMessage={vi.fn()}
      onRewindToMessage={vi.fn()}
      onForkFromMessage={vi.fn()}
      {...over}
    />,
  );
}

describe('message actions on touch', () => {
  it('Rewind is always visible on touch (hover reveal only for a fine pointer) and 44px', () => {
    list();
    const rewind = screen.getByRole('button', { name: 'Rewind to this message' });
    expectNotHoverOnly(rewind);
    expect(tokens(rewind)).toContain('fine:opacity-0');
    expectTouchHit(rewind);
  });

  it('Branch is always visible on touch (hover reveal only for a fine pointer) and 44px', () => {
    list();
    const branch = screen.getByRole('button', { name: 'Branch from this message' });
    expectNotHoverOnly(branch);
    expect(tokens(branch)).toContain('fine:opacity-0');
    expectTouchHit(branch);
  });

  it('Read aloud is 44px on touch and has an accessible name', () => {
    list();
    expectTouchHit(screen.getByRole('button', { name: 'Read aloud' }));
  });

  // The empty-state chips are saved prompts now (SavedPromptSuggestions,
  // 2026-10-29); their 44px touch height is pinned in SavedPromptSuggestions.test.tsx.
});

describe('the "Thought, N tools" activity rows on touch', () => {
  it('the summary and each tool row are 44px tall on a finger', () => {
    render(<AgentActivity record={RECORD} live={false} />);
    const summary = screen.getByRole('button', { name: /thought/i });
    expect(tokens(summary)).toContain('coarse:min-h-11');
    fireEvent.click(summary);
    expect(tokens(screen.getByRole('button', { name: /bash/ }))).toContain('coarse:min-h-11');
  });
});

function barProps(over: Partial<ChatInputBarProps> = {}): ChatInputBarProps {
  return {
    input: 'x', isConnected: true, isStreaming: false, isMobile: true,
    hasAttachments: true, attachments: [{ id: 'f1', name: 'a.txt', status: 'ready' } as ChatInputBarProps['attachments'][number]],
    isDragOver: false,
    textareaRef: { current: null }, fileInputRef: { current: null },
    onInputChange: vi.fn(), onKeyDown: vi.fn(), onPaste: vi.fn(), onSend: vi.fn(),
    onAbort: vi.fn(), onFilePick: vi.fn(), onFileInputChange: vi.fn(),
    onRemoveAttachment: vi.fn(), onDragOver: vi.fn(), onDragLeave: vi.fn(), onDrop: vi.fn(),
    onVoiceTextUpdate: vi.fn(), onVoiceAutoSend: vi.fn(), onOpenVoiceSettings: vi.fn(),
    ...over,
  };
}

describe('the composer on touch', () => {
  it('attach, send, stop and remove-attachment are 44px with a square hit layer', () => {
    const { rerender } = render(<ChatInputBar {...barProps()} />);
    expectTouchHit(screen.getByTitle(/^Attach files/));
    expectTouchHit(screen.getByTitle('Send (Enter)'));
    expectTouchHit(screen.getByTitle('Remove'));
    rerender(<ChatInputBar {...barProps({ isStreaming: true })} />);
    expectTouchHit(screen.getByTitle('Stop (Ctrl+C)'));
  });

  it('the textarea is 16px and 44px tall on a finger, at any width', () => {
    render(<ChatInputBar {...barProps()} />);
    const t = tokens(screen.getByRole('textbox'));
    expect(t).toContain('coarse:text-base');
    expect(t).toContain('coarse:min-h-11');
  });

  it('the microphone sizes itself (VoiceInput.test.tsx): no wrapper restyles its buttons', () => {
    const { container } = render(<ChatInputBar {...barProps()} />);
    expect(container.innerHTML).not.toContain('[&amp;_button]');
  });

  it('"Speak up unprompted" is a 44px touch checkbox, not a 13px native one', () => {
    const onProactiveChange = vi.fn();
    const { container } = render(
      <ChatInputBar {...barProps({ screenShare: { active: true, onToggle: vi.fn(), proactive: false, onProactiveChange } })} />,
    );
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    const box = screen.getByRole('checkbox', { name: /speak up unprompted/i });
    expect(tokens(box)).toContain('coarse:h-11');
    fireEvent.click(box);
    expect(onProactiveChange).toHaveBeenCalledWith(true);
  });
});

describe('the tab strip on touch', () => {
  // A phone draws no strip (its tabs are ChatTabsSheet), but a touch screen
  // at desktop width still does.
  it("a tab's Close is 44px on a finger", () => {
    render(
      <ChatTabs
        tabs={[{ key: 'agent:w/c', title: 'T', project: 'P', projectId: 'w', harness: 'pi', state: 'idle', closable: true }]}
        activeKey="agent:w/c"
        onActivate={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expectTouchHit(screen.getByRole('button', { name: 'Close P / T' }));
  });
});

describe('Attach current view on touch', () => {
  it('is 44px tall on a finger', () => {
    render(<AttachViewChip onStage={vi.fn()} />);
    expect(tokens(screen.getByRole('button', { name: /Attach current view/ }))).toContain('coarse:min-h-11');
  });
});
