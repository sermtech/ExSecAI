// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useRooms, useRoom } from './useRooms';
import { STREAM_TOPICS, roomTopic } from '../lib/stream-topics';

const calls: Array<{ topic: string | null; enabled?: boolean }> = [];
vi.mock('./useSSESnapshot', () => ({
  useSSEBackedQuery: (opts: { topic: string | null; enabled?: boolean }) => { calls.push({ topic: opts.topic, enabled: opts.enabled }); return { data: undefined }; },
}));

beforeEach(() => { calls.length = 0; });

describe('rooms stream topics', () => {
  it('the list rides the shared stream hub on the rooms topic (never its own EventSource)', () => {
    renderHook(() => useRooms());
    expect(calls[0].topic).toBe(STREAM_TOPICS.rooms);
    expect(STREAM_TOPICS.rooms).toBe('rooms');
  });

  it('one room rides room:<slug>, split on the first colon by the server', () => {
    renderHook(() => useRoom('budget'));
    expect(calls[0].topic).toBe('room:budget');
    expect(roomTopic('budget')).toBe(`${STREAM_TOPICS.room}:budget`);
    expect(calls[0].enabled).toBe(true);
  });

  it('no room open: no topic and the query is off', () => {
    renderHook(() => useRoom(null));
    expect(calls[0]).toEqual({ topic: null, enabled: false });
  });
});
