/**
 * A failed "Move to workspace" can still have MOVED the chat (a cross-drive move whose original
 * could not be deleted, or a subscription rewrite that failed): the server marks that answer
 * `moved: true`, and the panel must then drop the old tab and re-read the list.
 */
import { describe, it, expect } from 'vitest';
import { ApiError } from './base';
import { chatDidMove } from './chat-projects';

describe('chatDidMove', () => {
  it('is true only for a server answer that says the chat moved', () => {
    expect(chatDidMove(new ApiError(500, JSON.stringify({ error: 'copied but the original could not be removed', moved: true })))).toBe(true);
    expect(chatDidMove(new ApiError(409, JSON.stringify({ error: 'This chat is answering' })))).toBe(false);
    expect(chatDidMove(new ApiError(500, JSON.stringify({ error: 'x', moved: 'yes' })))).toBe(false);
    expect(chatDidMove(new ApiError(500, 'not json'))).toBe(false);
    expect(chatDidMove(new Error('network'))).toBe(false);
  });
});
