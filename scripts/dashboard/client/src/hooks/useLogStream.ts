import { useSSEStream } from './useSSEStream';

const MAX_LINES = 2000;

const parseLogLine = (data: string): string | null => {
  if (data === 'connected' || data === '[waiting for log file]') return null;
  return data;
};

export function useLogStream(url: string | null) {
  const { items: lines, connected, clear } = useSSEStream(url, parseLogLine, { maxItems: MAX_LINES });
  return { lines, connected, clear };
}
