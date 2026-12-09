/**
 * How a project NAME reads in the task UI (TASKS-17, TASKS-18).
 *
 * The server lists two different things that both read "general": the TASKS/
 * root itself, which it names `General` (`isDefault`, routes/system/projects.js),
 * and any real folder that happens to be called `GENERAL`. They are different
 * places on disk, so they are not merged; the root is labelled "No project",
 * which is what it is. The value sent to the server stays `General`.
 *
 * `PROMPTS` is the prompt library's folder (core/prompt-catalog.js). A task moved
 * there stops being a task, so it is never offered as a move target, and /tasks
 * (which lists no prompts) does not offer it as a filter either.
 */
export const ROOT_PROJECT = 'General';
export const PROMPTS_PROJECT = 'PROMPTS';

export function projectLabel(name: string | undefined): string {
  if (!name || name === ROOT_PROJECT) return 'No project';
  return name;
}

/** Projects a task list can filter by: every project but the prompt folder. */
export function taskProjects(projects: ReadonlyArray<{ name: string }>): string[] {
  return projects.map(p => p.name).filter(n => n !== PROMPTS_PROJECT);
}

/** Where a task can move: every task project except the one it is in. */
export function moveTargets(projects: ReadonlyArray<{ name: string }>, current: string | undefined): string[] {
  const here = current || ROOT_PROJECT;
  return taskProjects(projects).filter(n => n !== here);
}
