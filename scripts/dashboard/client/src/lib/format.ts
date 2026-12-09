/**
 * A date field as a Date, or undefined when it is absent OR unreadable. The
 * example tasks ship `Last Run: null`, which arrives as the STRING "null";
 * `new Date('null')` is Invalid Date and the arithmetic below printed
 * "NaNd ago" (TASKS-29). Every date formatter here reads through this.
 */
export function readDate(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export function timeAgo(iso: string | null | undefined): string {
  const date = readDate(iso);
  if (!date) return 'Never';
  const diff = Date.now() - date.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function timeUntil(iso: string | null | undefined): string {
  const date = readDate(iso);
  if (!date) return '--';
  const diff = date.getTime() - Date.now();
  if (diff < 0) return 'Overdue';
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `In ${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `In ${hours}h ${mins % 60}m`;
  return `In ${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function formatDurationMs(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

export function formatDurationSec(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatDurationClock(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

/** Extract a human-readable task name from a possibly path-qualified .md filename. */
export function getDisplayName(name: string): string {
  const base = name.includes('/') ? name.split('/').pop()! : name;
  return base.replace(/\.md$/i, '');
}

/** Build a react-router link path for a task given its raw name. */
export function getTaskLink(name: string): string {
  return name.includes('/') ? `/tasks/by-name/${name}` : `/tasks/${encodeURIComponent(name)}`;
}

/** Sort task summaries using the same algorithm as TasksPage. Null/empty values sort last. */
export function sortTaskSummaries<T>(
  tasks: T[],
  sortKey: string,
  sortAsc: boolean,
): T[] {
  return [...tasks].sort((a, b) => {
    const av = (a as Record<string, unknown>)[sortKey] ?? '';
    const bv = (b as Record<string, unknown>)[sortKey] ?? '';
    if ((av === '' || av == null) && (bv === '' || bv == null)) return 0;
    if (av === '' || av == null) return 1;
    if (bv === '' || bv == null) return -1;
    const cmp = String(av).localeCompare(String(bv));
    return sortAsc ? cmp : -cmp;
  });
}

export function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/`(.*?)`/g, '$1')
    .replace(/#{1,6}\s/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}
