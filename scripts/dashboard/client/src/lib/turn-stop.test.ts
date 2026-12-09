import { describe, it, expect } from 'vitest';
import { parseTurnStopped, restoredDraftText, appendRestoredDraft, cancelledNoticeText } from './turn-stop';

describe('turn-stop helpers', () => {
  it('parses a well-formed frame and drops malformed restored items', () => {
    const t = parseTurnStopped({
      type: 'turn_stopped', chatId: 'c1', cancelled: 2,
      restored: [{ messageId: 'm1', text: 'a' }, { messageId: 5, text: 'b' }, { text: '' }, null, 'x'],
    });
    expect(t).toEqual({
      chatId: 'c1', cancelled: 2,
      restored: [{ messageId: 'm1', text: 'a' }, { messageId: null, text: 'b' }],
    });
  });

  it('treats a missing or odd payload as nothing restored', () => {
    expect(parseTurnStopped({ type: 'turn_stopped' })).toEqual({ chatId: null, restored: [], cancelled: 0 });
    expect(parseTurnStopped({ restored: 'no', cancelled: -3 }).cancelled).toBe(0);
  });

  it('joins restored items with a blank line, or reports none', () => {
    expect(restoredDraftText([])).toBeNull();
    expect(restoredDraftText([{ messageId: null, text: 'a' }, { messageId: null, text: 'b' }])).toBe('a\n\nb');
  });

  it('appends after a newline when the composer already has text', () => {
    expect(appendRestoredDraft('', 'x')).toBe('x');
    expect(appendRestoredDraft('typed', 'x')).toBe('typed\nx');
  });

  it('pluralises the cancelled notice', () => {
    expect(cancelledNoticeText(1)).toContain('1 queued message was');
    expect(cancelledNoticeText(3)).toContain('3 queued messages were');
  });
});
