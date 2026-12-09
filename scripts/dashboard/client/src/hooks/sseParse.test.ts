import { describe, it, expect } from 'vitest';
import { parseSseEvents } from './sseParse';

describe('parseSseEvents', () => {
  it('parses two concatenated complete events', () => {
    const buffer =
      'event: card\ndata: {"id":"1"}\n\n' +
      'event: card\ndata: {"id":"2"}\n\n';
    const { events, rest } = parseSseEvents(buffer);
    expect(events).toEqual([
      { event: 'card', data: '{"id":"1"}' },
      { event: 'card', data: '{"id":"2"}' },
    ]);
    expect(rest).toBe('');
  });

  it('holds back a partial trailing event in rest', () => {
    const buffer =
      'event: card\ndata: {"id":"1"}\n\n' +
      'event: done\ndata: {"add';
    const { events, rest } = parseSseEvents(buffer);
    expect(events).toEqual([{ event: 'card', data: '{"id":"1"}' }]);
    expect(rest).toBe('event: done\ndata: {"add');
  });

  it('defaults event to "message" when no event: line is present', () => {
    const buffer = 'data: {"x":1}\n\n';
    const { events, rest } = parseSseEvents(buffer);
    expect(events).toEqual([{ event: 'message', data: '{"x":1}' }]);
    expect(rest).toBe('');
  });

  it('returns no events and the whole buffer as rest when nothing is complete', () => {
    const { events, rest } = parseSseEvents('event: card\ndata: {"i');
    expect(events).toEqual([]);
    expect(rest).toBe('event: card\ndata: {"i');
  });
});
