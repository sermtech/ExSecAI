import { describe, it, expect } from 'vitest';
import {
  parsePromptQueued, parsePromptDequeued, parseQueuedSnapshot,
  splitQueued, moveToEnd, withQueuedBubbles, queuedChipText,
} from './prompt-queue';

const msg = (id: string, role: 'user' | 'assistant' = 'user') => ({ id, role, content: id, timestamp: 1 });

describe('prompt-queue wire parsing', () => {
  it('reads prompt_queued, refusing a frame with no id', () => {
    expect(parsePromptQueued({ type: 'prompt_queued', messageId: 'm1', text: 'hi', position: 2 })).toEqual({ messageId: 'm1', text: 'hi' });
    expect(parsePromptQueued({ type: 'prompt_queued', text: 'hi' })).toBeNull();
    expect(parsePromptQueued({ type: 'prompt_queued', messageId: 'm1' })).toEqual({ messageId: 'm1', text: '' });
  });

  it('reads the three prompt_dequeued shapes: started, taken back, not held', () => {
    expect(parsePromptDequeued({ messageId: 'm1' })).toEqual({ messageId: 'm1', outcome: 'started', text: null });
    expect(parsePromptDequeued({ messageId: 'm1', cancelled: true, text: 'words' })).toEqual({ messageId: 'm1', outcome: 'cancelled', text: 'words' });
    expect(parsePromptDequeued({ messageId: 'm1', cancelled: false })).toEqual({ messageId: 'm1', outcome: 'not_held', text: null });
    expect(parsePromptDequeued({ cancelled: true })).toBeNull();
  });

  it('reads a snapshot list in order; absent or malformed items are dropped', () => {
    expect(parseQueuedSnapshot([{ messageId: 'a', text: 'x', position: 1 }, { text: 'no id' }, null, { messageId: 'b', text: 'y' }]))
      .toEqual([{ messageId: 'a', text: 'x' }, { messageId: 'b', text: 'y' }]);
    expect(parseQueuedSnapshot(undefined)).toEqual([]);
  });
});

describe('prompt-queue transcript helpers', () => {
  it('splitQueued keeps the transcript order and lists queued messages in QUEUE order', () => {
    const messages = [msg('u1'), msg('q2'), msg('q1'), msg('a1', 'assistant')];
    const { settled, queued } = splitQueued(messages, ['q1', 'q2']);
    expect(settled.map((m) => m.id)).toEqual(['u1', 'a1']);
    expect(queued.map((m) => m.id)).toEqual(['q1', 'q2']);
  });

  it('splitQueued skips a queued id with no message', () => {
    expect(splitQueued([msg('u1')], ['ghost']).queued).toEqual([]);
  });

  it('moveToEnd puts a just-started message after the reply it waited behind', () => {
    expect(moveToEnd([msg('u1'), msg('q1'), msg('a1', 'assistant')], 'q1').map((m) => m.id)).toEqual(['u1', 'a1', 'q1']);
    const same = [msg('u1')];
    expect(moveToEnd(same, 'nope')).toBe(same);
  });

  it('withQueuedBubbles adds a user bubble for each held prompt not already shown', () => {
    const out = withQueuedBubbles([msg('u1'), msg('q1')], [{ messageId: 'q1', text: 'q1' }, { messageId: 'q2', text: 'later' }], 5);
    expect(out.map((m) => [m.id, m.role, m.content])).toEqual([['u1', 'user', 'u1'], ['q1', 'user', 'q1'], ['q2', 'user', 'later']]);
    expect(out[2].timestamp).toBe(5);
  });

  it('the chip names the position only when more than one prompt waits', () => {
    expect(queuedChipText(0, 1)).toBe('Queued');
    expect(queuedChipText(1, 3)).toBe('Queued 2 of 3');
  });
});
