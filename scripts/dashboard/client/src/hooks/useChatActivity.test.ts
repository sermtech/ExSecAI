// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useChatActivity } from './useChatActivity';
import { STREAM_TOPICS } from '../lib/stream-topics';

const snapshot = { data: undefined as unknown, connected: true, lastUpdate: 0 };
const topics: Array<string | null> = [];
vi.mock('./useSSESnapshot', () => ({
  useSSESnapshot: (topic: string | null) => { topics.push(topic); return snapshot; },
}));

beforeEach(() => {
  topics.length = 0;
  snapshot.data = undefined;
});

describe('useChatActivity', () => {
  it('rides the shared stream hub on the chat-activity topic (never its own EventSource)', () => {
    renderHook(() => useChatActivity());
    expect(topics[0]).toBe(STREAM_TOPICS.chatActivity);
  });

  it('is an empty map until the first snapshot -- read as "nothing running"', () => {
    const { result } = renderHook(() => useChatActivity());
    expect(result.current.activity).toEqual({});
  });

  it('unwraps the payload chats map', () => {
    const row = { workspaceId: 'w', chatId: 'a', state: 'running', startedAt: 1, lastAction: null, harness: 'pi', title: null, errorText: null };
    snapshot.data = { chats: { 'w/a': row } };
    const { result } = renderHook(() => useChatActivity());
    expect(result.current.activity['w/a']).toEqual(row);
  });
});
