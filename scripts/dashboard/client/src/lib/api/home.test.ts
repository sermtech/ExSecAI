import { describe, it, expect, vi, afterEach } from 'vitest';
import { addHomeTodo, createHomeTask, fetchHome, patchHomeTask, patchHomeTodo, refreshHome, saveHomeSettings } from './home';
import type { HomeSettings } from '../types/home';

/** The Home wire calls (spec docs/plans/2026-10-28-home-today.md, section 7): method, URL and body. */
const fetchMock = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
vi.stubGlobal('fetch', fetchMock);
afterEach(() => fetchMock.mockClear());

const call = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit | undefined];
  return { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
};

describe('lib/api/home', () => {
  it('reads and refreshes', async () => {
    await fetchHome();
    expect(call()).toEqual({ url: '/api/home', method: 'GET', body: undefined });
    await refreshHome();
    expect(call()).toEqual({ url: '/api/home/refresh', method: 'POST', body: undefined });
  });

  it('writes tasks: create, and patch by id (encoded)', async () => {
    await createHomeTask({ account: 'a@x.com', listId: 'L', title: 'T', due: null });
    expect(call()).toEqual({ url: '/api/home/tasks', method: 'POST', body: { account: 'a@x.com', listId: 'L', title: 'T', due: null } });
    await patchHomeTask('id/1', { account: 'a@x.com', listId: 'L', status: 'completed' });
    expect(call()).toEqual({ url: '/api/home/tasks/id%2F1', method: 'PATCH', body: { account: 'a@x.com', listId: 'L', status: 'completed' } });
  });

  it('writes todos: add text, patch by the exact raw line', async () => {
    await addHomeTodo('Buy milk');
    expect(call()).toEqual({ url: '/api/home/todos', method: 'POST', body: { text: 'Buy milk' } });
    await patchHomeTodo({ raw: '- [ ] Buy milk', action: 'done' });
    expect(call()).toEqual({ url: '/api/home/todos', method: 'PATCH', body: { raw: '- [ ] Buy milk', action: 'done' } });
  });

  it('saves settings as the home key of PUT /api/settings', async () => {
    const home = { googleRefreshAt: '05:30' } as HomeSettings;
    await saveHomeSettings(home);
    expect(call()).toEqual({ url: '/api/settings', method: 'PUT', body: { home } });
  });
});
