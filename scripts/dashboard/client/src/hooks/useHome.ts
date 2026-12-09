import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSSEBackedQuery } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';
import {
  addHomeTodo, createHomeTask, fetchHome, patchHomeTask, patchHomeTodo, refreshHome, saveHomeSettings,
} from '../lib/api/home';
import type {
  HomeSettings, HomeSnapshot, HomeTask, HomeTaskCreate, HomeTaskPatch, HomeTodoPatch, HomeTodos,
} from '../lib/types/home';

/**
 * Home "Today" (docs/plans/2026-10-28-home-today.md). ONE cache entry,
 * `['home']`, fed by `GET /api/home` and by the `home` stream topic, which
 * pushes the whole snapshot on every change (a Google read, the weather,
 * TODO.md). The writes put what the server returns straight into that entry,
 * so an edit never waits for a re-read (D4).
 *
 * Writes are `mutateAsync`, never per-call `mutate` callbacks: TanStack fires
 * those only for the LATEST call, and two rows ticked in a row each need their
 * own rollback and their own error.
 */
export const HOME_KEY = ['home'] as const;

/** The live snapshot, for the Home page (needs the StreamHubProvider). */
export function useHome() {
  return useSSEBackedQuery<HomeSnapshot>({
    queryKey: [...HOME_KEY],
    queryFn: fetchHome,
    topic: STREAM_TOPICS.home,
  });
}

/**
 * The same cache entry without the stream subscription: Settings > Home only
 * needs `settings` and `google.taskLists` to seed its form, and when it is open
 * beside Home the two share one entry.
 */
export function useHomeSnapshot() {
  return useQuery<HomeSnapshot>({ queryKey: [...HOME_KEY], queryFn: fetchHome });
}

function useHomeCache() {
  const qc = useQueryClient();
  const update = (fn: (s: HomeSnapshot) => HomeSnapshot) =>
    qc.setQueryData<HomeSnapshot>(HOME_KEY, (s) => (s ? fn(s) : s));
  const tasks = (fn: (tasks: HomeTask[]) => HomeTask[]) =>
    update((s) => ({ ...s, google: { ...s.google, tasks: fn(s.google.tasks) } }));
  const todos = (next: HomeTodos) => update((s) => ({ ...s, todos: next }));
  const current = () => qc.getQueryData<HomeSnapshot>(HOME_KEY);
  return { qc, update, tasks, todos, current };
}

/** Refresh: reads Google now. Marks the cache refreshing at once; the topic says when it ends. */
export function useHomeRefresh() {
  const cache = useHomeCache();
  return useMutation({
    mutationFn: refreshHome,
    onSuccess: () => cache.update((s) => ({ ...s, google: { ...s.google, refreshing: true } })),
  });
}

/** The fields of a task patch, applied to a row (what the optimistic row shows). */
export function applyTaskPatch(t: HomeTask, p: HomeTaskPatch): HomeTask {
  return {
    ...t,
    ...(p.status !== undefined ? { status: p.status } : {}),
    ...(p.title !== undefined ? { title: p.title } : {}),
    ...(p.due !== undefined ? { due: p.due } : {}),
  };
}

let tempSeq = 0;

/**
 * Google Tasks writes. Optimistic at the ROW: the row changes at once, the
 * server's returned task replaces it, and a failure restores that one row (not
 * the whole snapshot, which a stream push may have replaced meanwhile).
 */
export function useHomeTaskCommands() {
  const cache = useHomeCache();

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: HomeTaskPatch }) => patchHomeTask(id, patch),
    onMutate: async ({ id, patch }) => {
      await cache.qc.cancelQueries({ queryKey: HOME_KEY });
      const before = cache.current()?.google.tasks.find((t) => t.id === id);
      cache.tasks((ts) => ts.map((t) => (t.id === id ? applyTaskPatch(t, patch) : t)));
      return { before };
    },
    onError: (_e, { id }, ctx) => {
      const before = ctx?.before;
      if (before) cache.tasks((ts) => ts.map((t) => (t.id === id ? before : t)));
    },
    onSuccess: ({ task }) => cache.tasks((ts) => ts.map((t) => (t.id === task.id ? task : t))),
  });

  const create = useMutation({
    mutationFn: (body: HomeTaskCreate) => createHomeTask(body),
    onMutate: async (body) => {
      await cache.qc.cancelQueries({ queryKey: HOME_KEY });
      const tempId = `pending-${++tempSeq}`;
      const listTitle = cache.current()?.google.taskLists.find((l) => l.account === body.account && l.id === body.listId)?.title ?? '';
      const temp: HomeTask = {
        id: tempId, account: body.account, listId: body.listId, listTitle, title: body.title,
        notes: null, due: body.due ?? null, status: 'needsAction', webViewLink: null,
      };
      cache.tasks((ts) => [temp, ...ts]);
      return { tempId };
    },
    onError: (_e, _b, ctx) => {
      if (ctx) cache.tasks((ts) => ts.filter((t) => t.id !== ctx.tempId));
    },
    onSuccess: ({ task }, _b, ctx) => cache.tasks((ts) => ts.map((t) => (t.id === ctx.tempId ? task : t))),
  });

  return {
    /** Tick, Undo, a new title or due date. Rejects with the server's error after rolling the row back. */
    patch: (id: string, patch: HomeTaskPatch) => update.mutateAsync({ id, patch }),
    create: (body: HomeTaskCreate) => create.mutateAsync(body),
    isPendingTemp: (id: string) => id.startsWith('pending-'),
  };
}

/**
 * TODO.md writes, through the manager CLI on the server. Each answer is the
 * whole re-read todo list, which replaces the cache's. The optimistic part
 * (a ticked row, a new line, an edited text) lives in the panel, because a
 * ticked line LEAVES the open list and its Reopen must outlive that.
 */
export function useHomeTodoCommands() {
  const cache = useHomeCache();
  const add = useMutation({ mutationFn: (text: string) => addHomeTodo(text), onSuccess: ({ todos }) => cache.todos(todos) });
  const patch = useMutation({ mutationFn: (body: HomeTodoPatch) => patchHomeTodo(body), onSuccess: ({ todos }) => cache.todos(todos) });
  return {
    add: (text: string) => add.mutateAsync(text),
    patch: (body: HomeTodoPatch) => patch.mutateAsync(body),
  };
}

/** Saves the `home` settings key. The server's 400 message is the rejection (`serverErrorMessage`). */
export function useSaveHomeSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (home: HomeSettings) => saveHomeSettings(home),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: HOME_KEY });
      qc.invalidateQueries({ queryKey: ['settings'] });
    },
  });
}
