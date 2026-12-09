import { useState, useCallback, useEffect } from 'react';
import type { TraceEvent } from '../lib/types';
import { useWebSocketBase } from './useWebSocketBase';

/**
 * Hook for streaming live trace events from a running task via WebSocket.
 * Connects to /ws/task-stream and subscribes to the specified task name.
 * Pass null/undefined to disconnect.
 */
export function useTaskStream(taskName: string | null | undefined) {
  const [events, setEvents] = useState<TraceEvent[]>([]);

  const handleMessage = useCallback((msg: Record<string, unknown>) => {
    if (msg.type === 'trace_event' && msg.event) {
      setEvents(prev => [...prev, msg.event as TraceEvent]);
    }
  }, []);

  const handleOpen = useCallback((ws: WebSocket) => {
    if (taskName) {
      ws.send(JSON.stringify({ type: 'subscribe', taskName }));
    }
  }, [taskName]);

  const { isConnected } = useWebSocketBase({
    path: '/ws/task-stream',
    onMessage: handleMessage,
    onOpen: handleOpen,
    enabled: !!taskName,
    label: 'TaskStream',
  });

  // Reset events when taskName changes
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setEvents([]);
  }, [taskName]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const latestEvent = events.length > 0 ? events[events.length - 1] : null;

  return { events, isConnected, latestEvent };
}
