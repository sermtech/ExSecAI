import type { TaskSummary } from './types';

/**
 * The Expert Page filters, kept out of the component so they can be tested
 * without rendering. Both key on ONE field: the task's `Agent:` frontmatter,
 * which `TaskSummary` already carries -- there is no expert-specific query.
 */

/** Tasks assigned to this expert. `undefined` is the tasks query before data. */
export function assignmentsFor(tasks: TaskSummary[] | undefined, name: string): TaskSummary[] {
  if (!tasks || !name) return [];
  return tasks.filter(t => t.agent === name);
}

/** This expert's assignments that carry a `Schedule:`. A blank one is not a schedule. */
export function cronsFor(tasks: TaskSummary[] | undefined, name: string): TaskSummary[] {
  return assignmentsFor(tasks, name).filter(t => !!t.schedule);
}

/**
 * The one-line description under the expert's name.
 *
 * Derived from the profile BODY, not from the agent's `role` field. `role` is
 * empty whenever the file has no `## Role` heading at all (rich.md), and was
 * empty for the 8 CRLF files before the parser fix in cdbab936. Reading the body
 * keeps this panel correct in both cases and needs no server round-trip.
 */
export function roleLineOf(body: string | undefined, fallback: string | undefined): string {
  for (const raw of (body ?? '').split('\n')) {
    const line = raw.replace(/\r$/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith('---')) continue;
    return line;
  }
  return (fallback ?? '').split('\n')[0].replace(/\r$/, '').trim();
}

/**
 * The honesty line under the Learned list.
 *
 * On the live root today every one of the 334 insights predates the `Agent:`
 * line, so an attributed list is empty for every expert. Without this sentence
 * that empty panel claims the expert has learned nothing, which is false.
 */
export function unattributedNote(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? '1 insight predates attribution' : `${count} insights predate attribution`;
}
