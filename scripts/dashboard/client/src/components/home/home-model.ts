import { getDisplayName, getTaskLink } from '../../lib/format';
import type { AutomationSummary, TaskSummary } from '../../lib/types';
import type { Thread, ThreadStatus } from '../../lib/types/thread';

/**
 * Everything Home decides, kept out of the components so it can be tested
 * without a DOM. The components only draw.
 */

/** A workspace thread with the workspace it belongs to (threads are listed per workspace). */
export interface WorkspaceThread {
  workspaceId: string;
  workspaceName: string;
  thread: Thread;
}

export type NeedsYouKind = 'failed-task' | 'thread' | 'automation' | 'paused-automation' | 'high-task';

export interface NeedsYouItem {
  key: string;
  kind: NeedsYouKind;
  title: string;
  /** Said as "Task · GENERAL · High"; the first part is the kind in words. */
  context: string[];
  to: string;
}

/** Thread states that wait on the owner, with the words the row says. */
const THREAD_WAITING: Partial<Record<ThreadStatus, string>> = {
  needs_review: 'Needs review',
  awaiting_approval: 'Plan awaiting approval',
  conflict: 'Merge conflict',
};

/** Thread states that are working right now (the server's "working" set plus the queue). */
const THREAD_RUNNING: ThreadStatus[] = ['queued', 'planning', 'running'];

const taskTitle = (t: TaskSummary) => t.title?.trim() || getDisplayName(t.name);
const isPrompt = (t: TaskSummary) => t.type === 'prompt';

/**
 * "Needs you" -- DEFINITION (binding for Home; nothing here is invented):
 *
 * 1. Failed tasks: `status === 'Failed'`. A failed task stays failed until
 *    someone re-runs or edits it, so it is waiting on the owner.
 * 2. Workspace threads in `needs_review`, `awaiting_approval` or `conflict`:
 *    the thread state machine parks there until a human reviews, approves the
 *    plan or resolves the merge.
 * 3. Automations whose `problem` is set: the server could not load them, so
 *    they will not run until fixed.
 * 4. Paused automation ARMING tasks (`type === 'automation'`,
 *    `status === 'Paused'`, project not disabled): an armed automation runs
 *    only while its task is Pending, and nothing but the owner un-pauses it
 *    (approving its plan, filling its trigger, then `Status: Pending`). The
 *    task list does not say WHY it is paused, so the row says "Paused" and
 *    opens the task; it does not guess a reason.
 * 5. Pending High-priority ONE-OFF tasks: `status === 'Pending'`,
 *    `priority === 'High'`, no `schedule` (a recurring task waiting for its
 *    next tick is not waiting on anyone) and not in a disabled project.
 *
 * Prompt templates (`type: 'prompt'`) are excluded everywhere, as `/api/status`
 * excludes them from its counts. Order: failed, threads, broken automations,
 * paused automations, then High pending -- breakage before backlog. Inside a
 * task group the longest-waiting comes first (`createdAt`, oldest first; a task
 * without one goes last), then by priority: no task field carries a deadline,
 * so how long it has waited is the only urgency the data can state.
 */
export function collectNeedsYou({ tasks, threads, automations }: {
  tasks: TaskSummary[];
  threads: WorkspaceThread[];
  automations: AutomationSummary[];
}): NeedsYouItem[] {
  const failed: NeedsYouItem[] = tasks
    .filter(t => t.status === 'Failed' && !isPrompt(t))
    .sort(byWaitingLongest)
    .map(t => ({
      key: `task:${t.name}`, kind: 'failed-task', title: taskTitle(t),
      context: ['Task', t.project, 'Failed'], to: getTaskLink(t.name),
    }));

  const waitingThreads: NeedsYouItem[] = threads
    .filter(w => THREAD_WAITING[w.thread.status])
    .map(w => ({
      key: `thread:${w.workspaceId}:${w.thread.id}`, kind: 'thread',
      title: w.thread.title?.trim() || 'Untitled thread',
      context: ['Thread', w.workspaceName, THREAD_WAITING[w.thread.status] as string],
      to: `/workspaces/${encodeURIComponent(w.workspaceId)}`,
    }));

  const broken: NeedsYouItem[] = automations
    .filter(a => a.problem)
    .map(a => ({
      key: `automation:${a.name}`, kind: 'automation', title: a.label?.trim() || a.name,
      context: ['Automation', a.problem as string], to: `/automations/${encodeURIComponent(a.name)}`,
    }));

  const paused: NeedsYouItem[] = tasks
    .filter(t => t.type === 'automation' && t.status === 'Paused' && t.projectEnabled !== false)
    .sort(byWaitingLongest)
    .map(t => ({
      key: `task:${t.name}`, kind: 'paused-automation', title: taskTitle(t),
      context: ['Automation', t.project, 'Paused'], to: getTaskLink(t.name),
    }));

  const high: NeedsYouItem[] = tasks
    .filter(t => t.status === 'Pending' && t.priority === 'High' && !t.schedule && !isPrompt(t) && t.projectEnabled !== false)
    .sort(byWaitingLongest)
    .map(t => ({
      key: `task:${t.name}`, kind: 'high-task', title: taskTitle(t),
      context: ['Task', t.project, 'High'], to: getTaskLink(t.name),
    }));

  return [...failed, ...waitingThreads, ...broken, ...paused, ...high];
}

const PRIORITY_RANK: Record<string, number> = { High: 0, Medium: 1, Low: 2 };
const createdMs = (t: TaskSummary) => (t.createdAt ? Date.parse(t.createdAt) : NaN);

/** Oldest `createdAt` first (none = last), then High before Medium before Low, then name. */
function byWaitingLongest(a: TaskSummary, b: TaskSummary): number {
  const ta = createdMs(a);
  const tb = createdMs(b);
  const undatedA = Number.isNaN(ta);
  const undatedB = Number.isNaN(tb);
  if (undatedA !== undatedB) return undatedA ? 1 : -1;
  if (!undatedA && ta !== tb) return ta - tb;
  const pa = PRIORITY_RANK[a.priority] ?? 3;
  const pb = PRIORITY_RANK[b.priority] ?? 3;
  return pa - pb || a.name.localeCompare(b.name);
}

// ---------------------------------------------------------------------------
// Where the data stands. A section states a fact ("Nothing is running") only
// from data it actually has: while a source is loading it draws skeleton rows,
// and when a source failed with nothing loaded it says so instead.
// ---------------------------------------------------------------------------

export interface SourceStatus {
  loaded: boolean;
  /** The last fetch failed AND there is no earlier data to show. */
  failed: boolean;
}

/** A react-query result as a source. An error over older data is still loaded: that is "stale", said once by `homeConnection`. */
export function fromQuery(q: { data: unknown; isError?: boolean }): SourceStatus {
  const loaded = q.data !== undefined;
  return { loaded, failed: Boolean(q.isError) && !loaded };
}

export type SectionState = 'loading' | 'failed' | 'ready';

/** One section's state from every source it reads: any failed source fails it, else any loading one keeps it loading. */
export function sourceState(...sources: SourceStatus[]): SectionState {
  if (sources.some(s => s.failed)) return 'failed';
  if (sources.some(s => !s.loaded)) return 'loading';
  return 'ready';
}

export type HomeConnection =
  | { kind: 'live' }
  /** The server has never answered this page and the last try failed. */
  | { kind: 'down' }
  /** It answered before; the latest status poll failed. `since` = last success (epoch ms). */
  | { kind: 'stale'; since: number }
  /** The server answers, but these sources failed with nothing loaded. */
  | { kind: 'partial'; failed: string[] };

/**
 * Whether Home's data can be trusted, decided from the 5s `/api/status` poll
 * (the one request that always runs) plus each source's own failure. Said ONCE,
 * at the top of the page; sections only stop claiming what they do not know.
 */
export function homeConnection(
  status: { hasData: boolean; isError: boolean; updatedAt: number },
  sources: (SourceStatus & { name: string })[],
): HomeConnection {
  if (status.isError && !status.hasData) return { kind: 'down' };
  if (status.isError) return { kind: 'stale', since: status.updatedAt };
  const failed = sources.filter(s => s.failed).map(s => s.name);
  return failed.length > 0 ? { kind: 'partial', failed } : { kind: 'live' };
}

/** "Updated 40s ago" -- seconds matter here, because the poll runs every five. */
export function updatedAgo(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 5) return 'Updated just now';
  if (s < 60) return `Updated ${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `Updated ${m}m ago`;
  return `Updated ${Math.floor(m / 60)}h ago`;
}

/** Task file name -> its title, for rows whose source (schedule, activity) carries only the file name. */
export function taskTitles(tasks: TaskSummary[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of tasks) if (t.title?.trim()) out.set(t.name, t.title.trim());
  return out;
}

export function titleFor(name: string, titles: Map<string, string>): string {
  return titles.get(name) ?? getDisplayName(name);
}

/** Tasks running now. Prompt templates are excluded, as /api/status excludes them from its counts. */
export function runningTasks(tasks: TaskSummary[]): TaskSummary[] {
  return tasks.filter(t => t.status === 'In Progress' && !isPrompt(t));
}

export function runningThreads(threads: WorkspaceThread[]): WorkspaceThread[] {
  return threads.filter(w => THREAD_RUNNING.includes(w.thread.status));
}

// ---------------------------------------------------------------------------
// Time words. 24-hour clock, as the approved prototype writes them.
// ---------------------------------------------------------------------------

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const clock = (d: Date) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
const dayIndex = (d: Date) => Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86_400_000);
/** Whole calendar days from `now` to `d` (negative in the past). */
const daysFrom = (d: Date, now: Date) => Math.round(dayIndex(d) - dayIndex(now));

export function greeting(now: Date): string {
  const h = now.getHours();
  if (h >= 5 && h < 12) return 'Good morning';
  if (h >= 12 && h < 17) return 'Good afternoon';
  return 'Good evening';
}

/** "Today 7:04", "Tue 7:00" (within six days either way), else "Nov 9 9:00". */
export function dayTime(iso: string, now: Date): string {
  const d = new Date(iso);
  const days = daysFrom(d, now);
  if (days === 0) return `Today ${clock(d)}`;
  if (Math.abs(days) <= 6) return `${WEEKDAY[d.getDay()]} ${clock(d)}`;
  return `${MONTH[d.getMonth()]} ${d.getDate()} ${clock(d)}`;
}

/** "today at 21:00", "tomorrow at 7:00", "Thu at 9:00", "Nov 9 at 9:00". */
export function whenPhrase(iso: string, now: Date): string {
  const d = new Date(iso);
  const days = daysFrom(d, now);
  const at = `at ${clock(d)}`;
  if (days === 0) return `today ${at}`;
  if (days === 1) return `tomorrow ${at}`;
  if (days > 1 && days <= 6) return `${WEEKDAY[d.getDay()]} ${at}`;
  return `${MONTH[d.getMonth()]} ${d.getDate()} ${at}`;
}

const things = (n: number) => (n === 1 ? '1 thing' : `${n} things`);

/** The one line under the greeting: what needs you, what is running, what is next. */
export function summarySentence({ needs, running, next, now }: {
  needs: number;
  running: number;
  next: { name: string; at: string } | null;
  now: Date;
}): { lead: string; rest: string } {
  const lead = needs === 0 ? 'Nothing needs you.' : `${things(needs)} ${needs === 1 ? 'needs' : 'need'} you.`;
  const run = running === 0 ? 'Nothing is running.' : `${things(running)} ${running === 1 ? 'is' : 'are'} running.`;
  const nxt = next ? `Next: ${next.name} ${whenPhrase(next.at, now)}.` : 'Nothing is scheduled.';
  return { lead, rest: `${run} ${nxt}` };
}
