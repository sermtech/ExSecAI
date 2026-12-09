import { BASE, fetchJSON, JSON_HEADERS } from './base';
import type {
  HomeSettings, HomeSnapshot, HomeTask, HomeTaskCreate, HomeTaskPatch, HomeTodoPatch, HomeTodos,
} from '../types/home';

/**
 * Home "Today" (docs/plans/2026-10-28-home-today.md). The snapshot is also
 * pushed whole on the `home` stream topic; these are the REST twins and the
 * writes. Every error is a 4xx/5xx `{error}` body (`serverErrorMessage` reads it).
 */

export const fetchHome = () => fetchJSON<HomeSnapshot>(`${BASE}/home`);

/** Starts a Google read now (202); progress arrives on the topic as `google.refreshing`. */
export const refreshHome = () =>
  fetchJSON<{ refreshing: true }>(`${BASE}/home/refresh`, { method: 'POST' });

export const createHomeTask = (body: HomeTaskCreate) =>
  fetchJSON<{ task: HomeTask }>(`${BASE}/home/tasks`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body),
  });

export const patchHomeTask = (id: string, body: HomeTaskPatch) =>
  fetchJSON<{ task: HomeTask }>(`${BASE}/home/tasks/${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(body),
  });

export const addHomeTodo = (text: string) =>
  fetchJSON<{ todos: HomeTodos }>(`${BASE}/home/todos`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ text }),
  });

export const patchHomeTodo = (body: HomeTodoPatch) =>
  fetchJSON<{ todos: HomeTodos }>(`${BASE}/home/todos`, {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(body),
  });

/** The `home` key through the existing settings route; a bad value is a 400 with a human message. */
export const saveHomeSettings = (home: HomeSettings) =>
  fetchJSON<unknown>(`${BASE}/settings`, {
    method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ home }),
  });
