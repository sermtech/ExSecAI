import { StatusMark } from './tasks/TaskStatus';

/**
 * A status as a small icon plus the word in its status colour (calm redesign,
 * 2026-10-27). It used to be an uppercase tinted pill; the props and the text
 * are unchanged, so every caller (tasks, schedule, expert, workflows) keeps
 * working. Unknown states (workflow "idle") render neutral, as before.
 */
export default function StatusBadge({ status }: { status: string }) {
  return <StatusMark status={status} />;
}
