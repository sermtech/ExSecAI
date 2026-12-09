import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchProjects, createProject, updateProject, deleteProject, pauseProject, resumeProject, runProject } from '../lib/api';
import { ApiError } from '../lib/api/base';
import { useToast } from './useToast';

export function useProjects() {
  return useQuery({ queryKey: ['projects'], queryFn: fetchProjects, refetchInterval: 5000 });
}

/**
 * The server's own sentence for a refused request (`{ error }` in its JSON
 * body), else the raw "status: body" message. Every project mutation used to
 * have no onError at all, so a 400 for a bad name and a 409 for deleting a
 * non-empty project reached the user as nothing (TASKS-05).
 */
export function serverRefusalText(err: Error): string {
  if (err instanceof ApiError && typeof err.body?.error === 'string') return err.body.error;
  return err.message;
}

/**
 * One shape for every project mutation: refresh projects and tasks (plus
 * `alsoInvalidate`), toast a refusal, and toast `success` when it returns text.
 */
function useProjectMutation<V, R>(
  mutationFn: (vars: V) => Promise<R>,
  opts: { success?: (result: R, vars: V) => string | null; alsoInvalidate?: string[] } = {},
) {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn,
    onSuccess: (result: R, vars: V) => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
      for (const key of opts.alsoInvalidate ?? []) qc.invalidateQueries({ queryKey: [key] });
      const text = opts.success?.(result, vars);
      if (text) showToast('success', text);
    },
    onError: (err: Error) => { showToast('error', serverRefusalText(err)); },
  });
}

const tasksWord = (n: number) => `${n} task${n === 1 ? '' : 's'}`;

export function useCreateProject() {
  return useProjectMutation((name: string) => createProject(name));
}

export function useUpdateProject() {
  return useProjectMutation(
    ({ name, data }: { name: string; data: { enabled?: boolean; order?: number } }) => updateProject(name, data),
    // An on/off change is announced (TASKS-39): dimming alone said nothing. A reorder shows itself.
    { success: (_r, { name, data }) => data.enabled === undefined ? null : `Project ${name} turned ${data.enabled ? 'on' : 'off'}` },
  );
}

export function useDeleteProject() {
  return useProjectMutation((name: string) => deleteProject(name));
}

export function usePauseProject() {
  return useProjectMutation((name: string) => pauseProject(name),
    { success: (r, name) => `Paused ${tasksWord(r.paused)} in ${name}` });
}

export function useResumeProject() {
  return useProjectMutation((name: string) => resumeProject(name),
    { success: (r, name) => `Resumed ${tasksWord(r.resumed)} in ${name}` });
}

/** The server sets every task in the project that is not running to Pending. */
export function useRunProject() {
  return useProjectMutation((name: string) => runProject(name),
    { success: (r, name) => `Set ${tasksWord(r.set)} in ${name} to Pending`, alsoInvalidate: ['status'] });
}
