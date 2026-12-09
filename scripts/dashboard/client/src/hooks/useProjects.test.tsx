// @vitest-environment jsdom
/**
 * TASKS-05: every project mutation reached the user as NOTHING when the server
 * refused it -- a 400 for a bad name left the field open with no word, a 409
 * for deleting a non-empty project did nothing visible. Each mutation now
 * toasts the server's own sentence (the `error` field of its JSON body).
 * TASKS-39: enabling or disabling a project says so.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ApiError } from '../lib/api/base';

const api = vi.hoisted(() => ({
  fetchProjects: vi.fn(() => Promise.resolve([])),
  createProject: vi.fn(),
  updateProject: vi.fn(),
  deleteProject: vi.fn(),
  pauseProject: vi.fn(),
  resumeProject: vi.fn(),
  runProject: vi.fn(),
}));
vi.mock('../lib/api', () => api);

const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast, toasts: [], hideToast: vi.fn() }) }));

import {
  useCreateProject, useUpdateProject, useDeleteProject, usePauseProject, useResumeProject, useRunProject,
} from './useProjects';

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

const refuse = (status: number, error: string) => () => Promise.reject(new ApiError(status, JSON.stringify({ error })));

beforeEach(() => {
  showToast.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
});

describe('a refused project mutation is shown to the user', () => {
  const cases = [
    ['create', useCreateProject, api.createProject, 400, 'Project name can only contain letters, numbers, hyphens, and underscores', 'tasks-bad/../name'],
    ['delete', useDeleteProject, api.deleteProject, 409, 'Project "Work" still has 2 tasks. Move or delete them first.', 'Work'],
    ['pause', usePauseProject, api.pauseProject, 404, 'Project not found: Gone', 'Gone'],
    ['resume', useResumeProject, api.resumeProject, 404, 'Project not found: Gone', 'Gone'],
    ['run', useRunProject, api.runProject, 500, 'disk full', 'Work'],
  ] as const;

  it.each(cases)('%s toasts the server message', async (_label, hook, fn, status, message, arg) => {
    fn.mockImplementation(refuse(status, message));
    const { result } = renderHook(() => hook(), { wrapper });
    act(() => { result.current.mutate(arg); });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', message));
  });

  it('update (enable/disable) toasts the server message', async () => {
    api.updateProject.mockImplementation(refuse(400, 'enabled must be a boolean'));
    const { result } = renderHook(() => useUpdateProject(), { wrapper });
    act(() => { result.current.mutate({ name: 'Work', data: { enabled: false } }); });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', 'enabled must be a boolean'));
  });

  it('a non-JSON failure still says something', async () => {
    api.deleteProject.mockImplementation(() => Promise.reject(new ApiError(502, 'Bad Gateway')));
    const { result } = renderHook(() => useDeleteProject(), { wrapper });
    act(() => { result.current.mutate('Work'); });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', '502: Bad Gateway'));
  });
});

describe('turning a project on or off says so (TASKS-39)', () => {
  it.each([
    [false, 'Project Work turned off'],
    [true, 'Project Work turned on'],
  ])('enabled=%s', async (enabled, text) => {
    api.updateProject.mockImplementation(() => Promise.resolve({ ok: true, project: { name: 'Work', enabled } }));
    const { result } = renderHook(() => useUpdateProject(), { wrapper });
    act(() => { result.current.mutate({ name: 'Work', data: { enabled } }); });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('success', text));
  });
});
