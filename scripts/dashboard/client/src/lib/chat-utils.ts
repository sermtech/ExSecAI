/** Format duration between two timestamps */
export function formatToolDuration(startedAt?: number, endedAt?: number): string | null {
  if (!startedAt || !endedAt) return null;
  const ms = endedAt - startedAt;
  if (ms < 1000) return '<1s';
  return `${Math.round(ms / 1000)}s`;
}
