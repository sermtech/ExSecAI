import type { SessionEvent } from '../components/logs/parseLogEvents';
import { useSSEStream } from './useSSEStream';

const parseSessionEvent = (data: string): SessionEvent | null => {
  try {
    const parsed = JSON.parse(data);
    if (parsed._type === 'connected') return null;
    return parsed as SessionEvent;
  } catch {
    return null;
  }
};

export function useEventStream(url: string | null) {
  const { items: events, connected, clear } = useSSEStream(url, parseSessionEvent, { maxItems: 2000 });
  return { events, connected, clear };
}
