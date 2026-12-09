// @vitest-environment jsdom
/**
 * The phase 4 items of the "..." menus (docs/plans/2026-11-18-left-panel-tabs-plan.md): the request
 * each one sends (a mocked fetch, so the real api modules and hooks run), what is confirmed first,
 * and when an item is not offered.
 *   Agent:     Run now (confirm; "Running now" while one runs; only with wake-ups), Mark all read, Open memory
 *   Room:      Rename, Archive / Unarchive (closed rooms), Delete (confirm)
 *   Workspace: Pin to top / Unpin, Hide from panel / Show in panel
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useState, type ReactNode } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastContext } from '../../../contexts/toast-context-value';
import { AgentRowMenu, RoomRowMenu, WorkspaceRowMenu } from './ScopeMenus';
import type { NavProject } from './types';
import type { RoomSummary } from '../../../lib/types';

interface Call { method: string; url: string; body: unknown }
const showToast = vi.fn();
let calls: Call[];
let routes: Record<string, (body: unknown) => { status?: number; json: unknown }>;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

beforeEach(() => {
  calls = [];
  routes = {};
  showToast.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const route = routes[`${method} ${url}`];
    if (!route) return json(404, { error: `no route ${method} ${url}` });
    const r = route(body);
    return json(r.status ?? 200, r.json);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Host({ children }: { children: (anchor: HTMLElement, close: () => void) => ReactNode }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(true);
  return (
    <>
      <button ref={setAnchor}>trigger</button>
      {anchor && open && children(anchor, () => setOpen(false))}
    </>
  );
}

function mount(node: (anchor: HTMLElement, close: () => void) => ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastContext.Provider value={{ toasts: [], showToast, hideToast: vi.fn() }}><Host>{node}</Host></ToastContext.Provider>
    </QueryClientProvider>,
  );
}

const item = (name: RegExp | string) => screen.getByRole('menuitem', { name });
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);

const agentGroup: NavProject = { id: 'ministry', name: 'Ministry', kind: 'agent', chats: [] };
const wake = (state: string | null, runNow: object[] = []) => ({
  'GET /api/agents/wake-state': () => ({ json: state ? [{ slug: 'ministry', state, tasks: [] }] : [] }),
  'GET /api/agents/run-now-state': () => ({ json: runNow }),
});
function agentMenu() {
  mount((anchor, close) => (
    <AgentRowMenu project={agentGroup} anchor={anchor} onClose={close} onNewChat={vi.fn()} onEditPersona={vi.fn()} onEditWake={vi.fn()} onNavigate={vi.fn()} />
  ));
}

describe('AgentRowMenu: Run now', () => {
  it('asks to confirm first, then posts wake/run-now -- and works for a PAUSED agent without playing it', async () => {
    routes = { ...wake('paused'), 'POST /api/agents/ministry/wake/run-now': () => ({ status: 202, json: { started: true, task: 'AGENTS/run-now-ministry.md' } }) };
    agentMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Run now/ }));
    // The first click only arms it: a run is a model call.
    expect(sent('POST', '/api/agents/ministry/wake/run-now')).toHaveLength(0);
    fireEvent.click(item(/Confirm: run now/));
    await waitFor(() => expect(sent('POST', '/api/agents/ministry/wake/run-now')).toHaveLength(1));
    expect(sent('POST', '/api/agents/ministry/wake/play')).toHaveLength(0);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('info', expect.stringMatching(/Running now/)));
  });

  it('shows "Running now" (inert) while a run is queued or running', async () => {
    routes = wake('running', [{ slug: 'ministry', status: 'In Progress', active: true }]);
    agentMenu();
    const running = await screen.findByRole('menuitem', { name: /Running now/ });
    expect((running as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('menuitem', { name: /^Run now/ })).toBeNull();
  });

  it('a finished earlier run does not block it; another agent\'s run does not either', async () => {
    routes = wake('running', [{ slug: 'ministry', status: 'Completed', active: false }, { slug: 'money', status: 'In Progress', active: true }]);
    agentMenu();
    expect(await screen.findByRole('menuitem', { name: /^Run now/ })).toBeTruthy();
  });

  it('is not offered to an agent with no wake-ups (the server would refuse: no budget)', async () => {
    routes = wake(null);
    agentMenu();
    await waitFor(() => expect(sent('GET', '/api/agents/wake-state')).toHaveLength(1));
    expect(screen.queryByRole('menuitem', { name: /Run now/ })).toBeNull();
  });

  it('a refusal (409, over budget) is shown as the server worded it', async () => {
    routes = { ...wake('running'), 'POST /api/agents/ministry/wake/run-now': () => ({ status: 409, json: { error: 'Agent "ministry" has used its weekly budget (3/3 runs)' } }) };
    agentMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Run now/ }));
    fireEvent.click(item(/Confirm: run now/));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/weekly budget \(3\/3 runs\)/)));
  });
});

describe('AgentRowMenu: Mark all read and Open memory', () => {
  it('Mark all read posts to the agent\'s read endpoint and says how many were cleared', async () => {
    routes = { ...wake('running'), 'POST /api/chat-projects/ministry/read': () => ({ json: { ok: true, cleared: 2 } }) };
    agentMenu();
    fireEvent.click(item('Mark all read'));
    await waitFor(() => expect(sent('POST', '/api/chat-projects/ministry/read')).toHaveLength(1));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('success', '2 chats marked read'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Open memory shows MEMORY.md read only, its topic files and the Private mark -- one GET, no write', async () => {
    routes = {
      ...wake('running'),
      'GET /api/agents/ministry/memory': () => ({ json: { agent: 'ministry', private: true, memory: '## 1. State\nLecture series planned', topics: ['journal/2026-11.md', 'people.md'] } }),
    };
    agentMenu();
    fireEvent.click(item('Open memory'));
    const drawer = await screen.findByRole('dialog', { name: 'Memory of ministry' });
    await waitFor(() => expect(drawer.textContent).toContain('Lecture series planned'));
    expect(drawer.textContent).toContain('journal/2026-11.md');
    expect(drawer.textContent).toContain('people.md');
    expect(drawer.textContent).toContain('Private');
    expect(drawer.textContent).toContain('Read only');
    expect(drawer.querySelector('textarea, input')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Close memory' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

const room = (over: Partial<RoomSummary> = {}): RoomSummary => ({
  slug: 'budget', title: 'Budget', owner: 'owner', participants: ['money'], mode: 'normal', status: 'open', opened: '2026-11-18', ...over,
});
function roomMenu(r: RoomSummary, onDeleted = vi.fn()) {
  mount((anchor, close) => <RoomRowMenu room={r} anchor={anchor} onClose={close} onOpen={vi.fn()} onDeleted={onDeleted} />);
  return onDeleted;
}

describe('RoomRowMenu: Rename, Archive, Delete', () => {
  it('Rename swaps in a field and PATCHes the new title', async () => {
    routes = { 'PATCH /api/rooms/budget': () => ({ json: { room: room({ title: 'Budget 2027' }) } }) };
    roomMenu(room());
    fireEvent.click(item('Rename'));
    const field = screen.getByLabelText('New room title') as HTMLInputElement;
    expect(field.value).toBe('Budget');
    fireEvent.change(field, { target: { value: '  Budget 2027 ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(sent('PATCH', '/api/rooms/budget')[0]?.body).toEqual({ title: 'Budget 2027' }));
  });

  it('an unchanged or empty name sends nothing', () => {
    roomMenu(room());
    fireEvent.click(item('Rename'));
    fireEvent.keyDown(screen.getByLabelText('New room title'), { key: 'Enter' });
    expect(calls).toEqual([]);
  });

  it('an OPEN room has no Archive item (the server archives closed rooms only)', () => {
    roomMenu(room());
    expect(screen.queryByRole('menuitem', { name: /rchive/ })).toBeNull();
  });

  it('a closed room archives; an archived one offers Unarchive', async () => {
    routes = { 'PATCH /api/rooms/budget': (body) => ({ json: { room: room({ status: 'closed', ...(body as object) }) } }) };
    roomMenu(room({ status: 'closed' }));
    fireEvent.click(item('Archive'));
    await waitFor(() => expect(sent('PATCH', '/api/rooms/budget')[0]?.body).toEqual({ archived: true }));
    cleanup();
    calls = [];
    roomMenu(room({ status: 'closed', archived: true }));
    expect(screen.queryByRole('menuitem', { name: 'Archive' })).toBeNull();
    fireEvent.click(item('Unarchive'));
    await waitFor(() => expect(sent('PATCH', '/api/rooms/budget')[0]?.body).toEqual({ archived: false }));
  });

  it('Delete confirms in place, then DELETEs and tells the host which room went', async () => {
    routes = { 'DELETE /api/rooms/budget': () => ({ json: { ok: true, trashed: 'budget__2026-11-18_093005' } }) };
    const onDeleted = roomMenu(room());
    fireEvent.click(item('Delete'));
    expect(sent('DELETE', '/api/rooms/budget')).toHaveLength(0);
    fireEvent.click(item('Confirm delete'));
    await waitFor(() => expect(sent('DELETE', '/api/rooms/budget')).toHaveLength(1));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('budget'));
  });

  it('a refused delete (agents are answering) is shown and the host is not told', async () => {
    routes = { 'DELETE /api/rooms/budget': () => ({ status: 409, json: { error: 'Agents are answering in this room; try again when they finish' } }) };
    const onDeleted = roomMenu(room());
    fireEvent.click(item('Delete'));
    fireEvent.click(item('Confirm delete'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/Agents are answering/)));
    expect(onDeleted).not.toHaveBeenCalled();
  });
});

const wsGroup: NavProject = { id: 'ws-1', name: 'Alpha', kind: 'workspace', directory: 'E:/alpha', color: '#3b82f6', chats: [] };
const workspace = (over: object = {}) => ({ id: 'ws-1', name: 'Alpha', directory: 'E:/alpha', color: '#3b82f6', ...over });
function wsMenu(record: object) {
  routes = { ...routes, 'GET /api/workspaces': () => ({ json: [record] }), 'PUT /api/workspaces/ws-1': (body) => ({ json: { ...record, ...(body as object) } }) };
  mount((anchor, close) => <WorkspaceRowMenu project={wsGroup} anchor={anchor} onClose={close} onNewChat={vi.fn()} onEditPersona={vi.fn()} onNavigate={vi.fn()} />);
}

describe('WorkspaceRowMenu: Pin to top, Hide from panel', () => {
  it('a workspace with no flags offers Pin to top and Hide from panel; each PUTs its flag', async () => {
    wsMenu(workspace());
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pin to top' }));
    await waitFor(() => expect(sent('PUT', '/api/workspaces/ws-1')[0]?.body).toEqual({ pinned: true }));
    cleanup();
    calls = [];
    wsMenu(workspace());
    fireEvent.click(await screen.findByRole('menuitem', { name: /Hide from panel/ }));
    await waitFor(() => expect(sent('PUT', '/api/workspaces/ws-1')[0]?.body).toEqual({ hidden: true }));
  });

  it('a pinned, hidden workspace offers Unpin and Show in panel, which clear the flags', async () => {
    wsMenu(workspace({ pinned: true, hidden: true }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Unpin' }));
    await waitFor(() => expect(sent('PUT', '/api/workspaces/ws-1')[0]?.body).toEqual({ pinned: false }));
    cleanup();
    calls = [];
    wsMenu(workspace({ pinned: true, hidden: true }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show in panel' }));
    await waitFor(() => expect(sent('PUT', '/api/workspaces/ws-1')[0]?.body).toEqual({ hidden: false }));
  });

  it('Hide says where to find it again', async () => {
    wsMenu(workspace());
    const hide = await screen.findByRole('menuitem', { name: /Hide from panel/ });
    expect(hide.textContent).toContain('Hidden chip');
  });
});
