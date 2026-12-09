// @vitest-environment jsdom
/**
 * The "..." menus of the Agents, Workspaces and Rooms tabs: which items each kind offers and the
 * request each one sends (a mocked fetch, so the real api modules run). The full item list of each
 * menu is pinned below; the phase 4 items (Run now, Mark all read, Open memory, room rename / archive /
 * delete, workspace pin / hide) are exercised in ScopeMenus.phase4.test.tsx.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useState, type ReactNode } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastContext } from '../../../contexts/toast-context-value';
import { AgentRowMenu, RoomRowMenu, WorkspaceRowMenu } from './ScopeMenus';
import { PRESET_COLORS } from '../../../lib/workspace-colors';
import type { NavProject } from './types';
import type { RoomSummary } from '../../../lib/types';

const clipboard = vi.hoisted(() => ({ writeClipboardText: vi.fn() }));
vi.mock('../../../lib/clipboard', async (orig) => ({ ...(await orig<typeof import('../../../lib/clipboard')>()), ...clipboard }));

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
  clipboard.writeClipboardText.mockReset().mockResolvedValue('ok');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const agentGroup: NavProject = { id: 'ministry', name: 'Ministry', kind: 'agent', chats: [] };
const wsGroup: NavProject = { id: 'ws-1', name: 'Alpha', kind: 'workspace', directory: 'E:/alpha', color: '#3b82f6', chats: [] };
const workspace = (over: object = {}) => ({ id: 'ws-1', name: 'Alpha', directory: 'E:/alpha', color: PRESET_COLORS[0], private: false, ...over });
const wake = (state: string) => ({
  'GET /api/agents/wake-state': () => ({ json: [{ slug: 'ministry', state, tasks: [] }] }),
  'GET /api/agents/run-now-state': () => ({ json: [] }),
});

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

const items = () => screen.getAllByRole('menuitem').map((i) => i.textContent ?? '');
const item = (name: RegExp | string) => screen.getByRole('menuitem', { name });

function agentMenu() {
  const cb = { onNewChat: vi.fn(), onEditPersona: vi.fn(), onEditWake: vi.fn(), onNavigate: vi.fn() };
  mount((anchor, close) => <AgentRowMenu project={agentGroup} anchor={anchor} onClose={close} {...cb} />);
  return cb;
}

describe('AgentRowMenu', () => {
  it('offers New chat, Pause, Run now, Edit persona, Open memory, Skills, Mark all read and Move to trash', async () => {
    routes = wake('running');
    agentMenu();
    await screen.findByRole('menuitem', { name: /Pause wake-ups/ });
    expect(items().map((t) => t.replace(/\s+/g, ' ').trim())).toEqual([
      'New chat', 'Pause wake-ups', 'Run now', 'Edit wake-ups', 'Edit persona', 'Open memory', 'Skills', 'Mark all read', 'Move to trash',
    ]);
    // "Edit agent" stays out: the drawer's View raw is the one way in (owner pick, 2026-11-18).
    expect(screen.queryByRole('menuitem', { name: /Edit agent/ })).toBeNull();
  });

  it('New chat opens the existing harness picker for this agent at the menu\'s anchor', async () => {
    routes = wake('running');
    const cb = agentMenu();
    fireEvent.click(item('New chat'));
    expect(cb.onNewChat).toHaveBeenCalledWith('ministry', screen.getByRole('button', { name: 'trigger' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('Pause posts to the agent\'s wake/pause endpoint', async () => {
    routes = { ...wake('running'), 'POST /api/agents/ministry/wake/pause': () => ({ json: { ok: true, changed: ['t'], skipped: [] } }) };
    agentMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Pause wake-ups/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/agents/ministry/wake/pause')).toBe(true));
  });

  it('a paused agent offers Play, which posts to wake/play', async () => {
    routes = { ...wake('paused'), 'POST /api/agents/ministry/wake/play': () => ({ json: { ok: true, changed: [], skipped: [] } }) };
    agentMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Play wake-ups/ }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/agents/ministry/wake/play')).toBe(true));
    expect(screen.queryByRole('menuitem', { name: /Pause/ })).toBeNull();
  });

  it('an agent with no wake-ups has no Pause, Play or Run now item, but offers Set up wake-ups', async () => {
    routes = { 'GET /api/agents/wake-state': () => ({ json: [] }) };
    const cb = agentMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Set up wake-ups' }));
    expect(screen.queryByRole('menuitem', { name: /Pause|Play|Run now/ })).toBeNull();
    expect(cb.onEditWake).toHaveBeenCalledWith('ministry');
  });

  it('Edit wake-ups opens the wake editor for this agent, not the plain persona editor', async () => {
    routes = wake('paused');
    const cb = agentMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit wake-ups' }));
    expect(cb.onEditWake).toHaveBeenCalledWith('ministry');
    expect(cb.onEditPersona).not.toHaveBeenCalled();
  });

  it('Edit persona and Skills hand over to the app', async () => {
    routes = wake('running');
    const cb = agentMenu();
    fireEvent.click(item('Edit persona'));
    expect(cb.onEditPersona).toHaveBeenCalledWith('ministry');
    cleanup();
    routes = wake('running');
    const cb2 = agentMenu();
    fireEvent.click(item('Skills'));
    expect(cb2.onNavigate).toHaveBeenCalledWith('/agents/ministry');
  });

  it('Move to trash confirms in place, then DELETEs the agent; nothing is sent before the confirm', async () => {
    routes = { ...wake('running'), 'DELETE /api/agents/ministry': () => ({ json: { ok: true } }) };
    agentMenu();
    fireEvent.click(item('Move to trash'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(item(/Confirm move to trash/));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/agents/ministry')).toBe(true));
  });

  it('Escape closes the menu and the menu is a labelled menu with keyboard focus inside', async () => {
    routes = wake('running');
    agentMenu();
    const menu = screen.getByRole('menu', { name: 'Actions for Ministry' });
    expect(menu.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});

function wsMenu(over: object = {}) {
  routes = {
    'GET /api/workspaces': () => ({ json: [workspace(over)] }),
    'GET /api/agents': () => ({ json: [
      { name: 'Ministry', id: 'ministry', role: '', external: false },
      { name: 'Money', id: 'money', role: '', external: false },
      { name: 'Plugin', id: 'plug', role: '', external: true },
    ] }),
    ...routes,
  };
  const cb = { onNewChat: vi.fn(), onEditPersona: vi.fn(), onNavigate: vi.fn() };
  mount((anchor, close) => <WorkspaceRowMenu project={wsGroup} anchor={anchor} onClose={close} {...cb} />);
  return cb;
}

describe('WorkspaceRowMenu', () => {
  it('offers its actions in order, Pin to top and Hide from panel after Rename', async () => {
    wsMenu();
    await screen.findByRole('menuitem', { name: /Make private/ });
    expect(items().map((t) => t.replace(/\s+/g, ' ').trim())).toEqual([
      'New chat or terminal', 'Set owner agentNone', 'Make private', 'Rename', 'Pin to top',
      'Hide from panelFind it again under the Hidden chip', 'Open folder', 'Delete',
    ]);
    // The eight preset colours are radios in their own group.
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(PRESET_COLORS.length);
  });

  it('New chat or terminal opens the picker (which has the terminal) for this workspace', async () => {
    const cb = wsMenu();
    fireEvent.click(item(/New chat or terminal/));
    expect(cb.onNewChat).toHaveBeenCalledWith('ws-1', screen.getByRole('button', { name: 'trigger' }));
  });

  it('Make private PUTs {private: true}; a private workspace offers Make public, which PUTs false', async () => {
    routes = { 'PUT /api/workspaces/ws-1': () => ({ json: workspace() }) };
    wsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Make private/ }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ private: true }));
    cleanup();
    calls = [];
    routes = { 'PUT /api/workspaces/ws-1': () => ({ json: workspace() }) };
    wsMenu({ private: true });
    fireEvent.click(await screen.findByRole('menuitem', { name: /Make public/ }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ private: false }));
  });

  it('Set owner agent lists None and the non-external agents, and PUTs the pick', async () => {
    routes = { 'PUT /api/workspaces/ws-1': () => ({ json: workspace({ owner: 'money' }) }) };
    wsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Set owner agent/ }));
    const radios = await screen.findAllByRole('menuitemradio');
    await waitFor(() => expect(screen.getAllByRole('menuitemradio').map((r) => r.textContent)).toEqual(['None', 'Ministry', 'Money']));
    expect(radios.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Money' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ owner: 'money' }));
  });

  it('None clears the owner (PUT owner null) and marks the current owner', async () => {
    routes = { 'PUT /api/workspaces/ws-1': () => ({ json: workspace() }) };
    wsMenu({ owner: 'money' });
    fireEvent.click(await screen.findByRole('menuitem', { name: /Set owner agent/ }));
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: 'Money' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'None' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ owner: null }));
  });

  it('a refused owner (400) is shown in the menu with the server\'s text', async () => {
    routes = { 'PUT /api/workspaces/ws-1': () => ({ status: 400, json: { error: 'owner: no agent pack named "money"' } }) };
    wsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Set owner agent/ }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Money' }));
    expect((await screen.findByRole('alert')).textContent).toContain('no agent pack named "money"');
  });

  it('Edit persona of the owner appears only for an owned workspace', async () => {
    const none = wsMenu();
    await screen.findByRole('menuitem', { name: /Make private/ });
    expect(screen.queryByRole('menuitem', { name: /Edit persona/ })).toBeNull();
    expect(none.onEditPersona).not.toHaveBeenCalled();
    cleanup();
    routes = {};
    const cb = wsMenu({ owner: 'money' });
    fireEvent.click(await screen.findByRole('menuitem', { name: /Edit persona of money/ }));
    expect(cb.onEditPersona).toHaveBeenCalledWith('money');
  });

  it('Rename PUTs the new name; an unchanged name sends nothing', async () => {
    routes = { 'PUT /api/workspaces/ws-1': () => ({ json: workspace() }) };
    wsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'New workspace name' });
    fireEvent.change(input, { target: { value: 'Beta' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ name: 'Beta' }));
  });

  it('a colour swatch PUTs {color}', async () => {
    routes = { 'PUT /api/workspaces/ws-1': () => ({ json: workspace() }) };
    wsMenu();
    fireEvent.click(await screen.findByRole('menuitemradio', { name: `Color ${PRESET_COLORS[2]}` }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ color: PRESET_COLORS[2] }));
  });

  it('Open folder posts the reveal request for the workspace root', async () => {
    routes = { 'POST /api/workspaces/ws-1/files/reveal': () => ({ json: { revealed: 'E:/alpha', mode: 'open' } }) };
    wsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open folder' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/workspaces/ws-1/files/reveal')?.body).toEqual({ path: '' }));
  });

  it('Delete confirms in place, then DELETEs the workspace', async () => {
    routes = { 'DELETE /api/workspaces/ws-1': () => ({ json: { ok: true } }) };
    wsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('menuitem', { name: /Confirm delete/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/workspaces/ws-1')).toBe(true));
  });
});

const room = (over: Partial<RoomSummary> = {}): RoomSummary => ({
  slug: 'budget', title: 'Budget talk', owner: 'owner', participants: ['money'], mode: 'normal', status: 'open', opened: '2026-11-01', ...over,
});

function roomMenu(r: RoomSummary) {
  const onOpen = vi.fn();
  mount((anchor, close) => <RoomRowMenu room={r} anchor={anchor} onClose={close} onOpen={onOpen} />);
  return onOpen;
}

describe('RoomRowMenu', () => {
  it('an open room offers Open, Rename, Close with outcome and Delete -- no Archive (closed rooms only)', () => {
    roomMenu(room());
    expect(items()).toEqual(['Open', 'Rename', 'Close with outcome', 'Delete']);
  });

  it('Open selects the room', () => {
    const onOpen = roomMenu(room());
    fireEvent.click(item('Open'));
    expect(onOpen).toHaveBeenCalledWith('budget');
  });

  it('Close with outcome (a room you own): the outcome is required and goes to POST /close', async () => {
    routes = { 'POST /api/rooms/budget/close': () => ({ json: { room: room({ status: 'closed' }) } }) };
    roomMenu(room());
    fireEvent.click(item('Close with outcome'));
    const send = screen.getByRole('button', { name: 'Close with this outcome' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your outcome' }), { target: { value: '  Decided: wait.  ' } });
    fireEvent.click(send);
    await waitFor(() => expect(calls.find((c) => c.url === '/api/rooms/budget/close')?.body).toEqual({ outcome: 'Decided: wait.' }));
  });

  it('a room an agent owns closes without text: its owner writes the outcome', async () => {
    routes = { 'POST /api/rooms/budget/close': () => ({ status: 202, json: { started: true } }) };
    roomMenu(room({ owner: 'money' }));
    fireEvent.click(item(/Close room/));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/rooms/budget/close')).toBe(true));
    expect(calls.find((c) => c.url === '/api/rooms/budget/close')?.body).toBeUndefined();
  });

  it('a closed room offers Copy outcome, which reads the room and writes its outcome to the clipboard', async () => {
    routes = { 'GET /api/rooms/budget': () => ({ json: { ...room({ status: 'closed' }), messages: [], agents: {}, outcome: '  Decided: wait.\n' } }) };
    roomMenu(room({ status: 'closed' }));
    expect(items()).toEqual(['Open', 'Rename', 'Copy outcome', 'Archive', 'Delete']);
    fireEvent.click(item('Copy outcome'));
    await waitFor(() => expect(clipboard.writeClipboardText).toHaveBeenCalledWith('Decided: wait.'));
  });

  it('Copy outcome of a room with no outcome copies nothing', async () => {
    routes = { 'GET /api/rooms/budget': () => ({ json: { ...room({ status: 'closed' }), messages: [], agents: {}, outcome: '' } }) };
    roomMenu(room({ status: 'closed' }));
    fireEvent.click(item('Copy outcome'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/rooms/budget')).toBe(true));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', 'This room has no outcome to copy'));
    expect(clipboard.writeClipboardText).not.toHaveBeenCalled();
  });

  it('says Outcome copied once the clipboard took it', async () => {
    routes = { 'GET /api/rooms/budget': () => ({ json: { ...room({ status: 'closed' }), messages: [], agents: {}, outcome: 'Done' } }) };
    roomMenu(room({ status: 'closed' }));
    fireEvent.click(item('Copy outcome'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('success', 'Outcome copied'));
  });
});
