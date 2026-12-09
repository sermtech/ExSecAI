// @vitest-environment jsdom
/**
 * The desktop sidebar (mock round 2, approved 2026-10-27): menu rows and the
 * icon grid come from `sidebar_layout` + `hidden_pages`, the Workspaces pane and
 * its divider follow the layout, the divider writes `split` once per drag and
 * per key, the context menu moves pages through the shared Undo path, and the
 * 48px rail opens its flyouts and gives focus back on Escape.
 *
 * Settings come from a stand-in server (GET returns what PUT stored), so a
 * change goes through the real `useSidebarLayout` optimistic write.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OPEN_CHAT_PANEL_EVENT } from '../../lib/chat-open';
import { ApiError } from '../../lib/api/base';

const api = vi.hoisted(() => ({
  fetchWorkspaces: vi.fn(), listThreads: vi.fn(), fetchSettings: vi.fn(), updateSettings: vi.fn(),
}));
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  fetchWorkspaces: api.fetchWorkspaces,
  fetchSettings: api.fetchSettings,
  updateSettings: api.updateSettings,
}));
vi.mock('../../lib/api/threads', async (orig) => ({
  ...(await orig<typeof import('../../lib/api/threads')>()),
  listThreads: api.listThreads,
}));
vi.mock('../../lib/api/chat-projects', async (orig) => ({
  ...(await orig<typeof import('../../lib/api/chat-projects')>()),
  fetchChatProjects: async () => ({ projects: [] }),
}));
vi.mock('../../hooks/useThreads', async (orig) => ({
  ...(await orig<typeof import('../../hooks/useThreads')>()),
  useThreadsAcrossWorkspaces: () => ({ data: [] }),
}));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => toast }));
vi.mock('../../hooks/useTasks', () => ({ useTasks: () => ({ data: [] }) }));
vi.mock('../../hooks/useCaptureDevice', () => ({ useCaptureDevice: () => ({ device: null }) }));

import Sidebar from './Sidebar';

const ws = (id: string, name: string, lastOpenedAt: string) => ({
  id, name, directory: `E:/${id}`, createdAt: '2026-01-01T00:00:00Z', lastOpenedAt,
  model: null, agent: null, color: '#888',
});

/** A stand-in server: GET returns what PUT stored. */
let db: Record<string, unknown> = {};
function serve(initial: Record<string, unknown>) {
  db = JSON.parse(JSON.stringify(initial));
  api.fetchSettings.mockImplementation(async () => JSON.parse(JSON.stringify(db)));
}
const puts = () => api.updateSettings.mock.calls.map(([p]) => p as Record<string, unknown>);
const layoutPut = (i: number) => puts()[i].sidebar_layout as { menu: string[]; workspaces: { show: boolean; max: number; split: number | null } };

function renderSidebar(path = '/', collapsed = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Sidebar collapsed={collapsed} onToggleCollapsed={vi.fn()} onOpenPalette={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The routes rendered as menu rows and as grid tiles, in order. */
async function placed() {
  const menu = await screen.findByTestId('sidebar-menu');
  const grid = screen.queryByTestId('sidebar-grid');
  const routes = (el: HTMLElement | null) => (el ? [...el.querySelectorAll('[data-sidebar-page]')].map((a) => a.getAttribute('data-sidebar-page')) : []);
  return { menu: routes(menu), grid: routes(grid) };
}

/* jsdom has no layout: the panes' measured sizes come from these stubs. */
const MID = 600;
const PIN = 400;
const realClient = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
const realOffset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

const seen: unknown[] = [];
const onOpen = (e: Event) => seen.push((e as CustomEvent).detail);

beforeEach(() => {
  seen.length = 0;
  window.addEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
  api.fetchWorkspaces.mockResolvedValue([]);
  api.listThreads.mockResolvedValue([]);
  api.updateSettings.mockImplementation(async (patch: Record<string, unknown>) => { Object.assign(db, patch); return { ok: true }; });
  serve({ hidden_pages: [] });
  toast.showToast.mockReset();
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true, get() { return (this as HTMLElement).hasAttribute('data-sidebar-mid') ? MID : 0; },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true, get() { return (this as HTMLElement).hasAttribute('data-sidebar-pin') ? PIN : 0; },
  });
  vi.stubGlobal('ResizeObserver', class {
    cb: () => void;
    constructor(cb: () => void) { this.cb = cb; }
    observe() { this.cb(); }
    unobserve() {}
    disconnect() {}
  });
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  window.innerHeight = 900;
});
afterEach(() => {
  window.removeEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (realClient) Object.defineProperty(HTMLElement.prototype, 'clientHeight', realClient);
  if (realOffset) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', realOffset);
});

describe('Sidebar: shell', () => {
  it('"New chat" asks the panel for a NEW chat, not the last one (SHELL-04)', async () => {
    renderSidebar();
    fireEvent.click(await screen.findByRole('button', { name: 'New chat' }));
    expect(seen).toEqual([{ intent: 'new' }]);
  });

  it('"General Manager" asks the panel for the manager chat, in the full sidebar and the rail', async () => {
    const full = renderSidebar();
    fireEvent.click(await screen.findByRole('button', { name: 'Chief' }));
    expect(seen).toEqual([{ intent: 'manager' }]);
    full.unmount();
    seen.length = 0;
    renderSidebar('/', true);
    fireEvent.click(await screen.findByRole('button', { name: 'Chief' }));
    expect(seen).toEqual([{ intent: 'manager' }]);
  });

  it('has no "More" expander on desktop (owner, mock round 2)', async () => {
    renderSidebar('/councils');
    await placed();
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
  });

  it('keeps the top block and the footer outside the scrolling panes (SHELL-03)', async () => {
    renderSidebar();
    await placed();
    const scrollers = [...document.querySelectorAll('[data-sidebar-scroll]')] as HTMLElement[];
    expect(scrollers.length).toBe(2);
    for (const s of scrollers) {
      expect(s.className).toContain('overflow-y-auto');
      expect(s.className).toContain('min-h-0');
      expect(s.contains(screen.getByRole('link', { name: 'Settings' }))).toBe(false);
      expect(s.contains(screen.getByRole('button', { name: 'New chat' }))).toBe(false);
    }
  });
});

describe('Sidebar: pages from the layout', () => {
  it('renders the default menu rows, then every other visible page as a grid tile', async () => {
    serve({ hidden_pages: ['/analytics', '/agents', '/skills'] });
    renderSidebar();
    await waitFor(async () => expect((await placed()).grid.length).toBeGreaterThan(0));
    const { menu, grid } = await placed();
    expect(menu).toEqual(['/', '/tasks', '/projects', '/schedule', '/automations', '/ralph-loops']);
    expect(grid).toEqual(['/bench', '/flows', '/councils', '/memory', '/prompts', '/captures', '/youtube', '/ide', '/files', '/live-assist']);
  });

  it('follows a saved menu order', async () => {
    serve({ hidden_pages: [], sidebar_layout: { menu: ['/', '/memory', '/tasks'], workspaces: { show: true, max: 8, split: null } } });
    renderSidebar();
    await waitFor(async () => expect((await placed()).menu).toEqual(['/', '/memory', '/tasks']));
    expect((await placed()).grid).toContain('/projects');
  });

  it('shows a hidden page nowhere in the sidebar', async () => {
    serve({ hidden_pages: ['/tasks', '/memory'] });
    renderSidebar();
    await waitFor(async () => expect((await placed()).menu).not.toContain('/tasks'));
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs).not.toContain('/tasks');
    expect(hrefs).not.toContain('/memory');
  });

  it('moves Customize into the Pages heading when the grid is empty', async () => {
    const all = ['/bench', '/tasks', '/projects', '/schedule', '/automations', '/flows', '/ralph-loops', '/agents', '/skills', '/councils', '/analytics', '/memory', '/prompts', '/captures', '/youtube', '/ide', '/files', '/live-assist'];
    serve({ hidden_pages: [], sidebar_layout: { menu: ['/', ...all], workspaces: { show: true, max: 8, split: null } } });
    renderSidebar();
    await waitFor(() => expect(screen.queryByTestId('sidebar-grid')).toBeNull());
    await waitFor(async () => expect((await placed()).menu.length).toBe(19));
    const customize = screen.getByRole('link', { name: 'Customize' });
    expect(customize.getAttribute('href')).toBe('/settings?section=navigation');
    expect(customize.closest('[data-sidebar-pane-heading]')).toBeTruthy();
  });
});

describe('Sidebar: the Workspaces pane', () => {
  it('is absent, with its divider, when workspaces are turned off', async () => {
    serve({ hidden_pages: [], sidebar_layout: { menu: ['/'], workspaces: { show: false, max: 8, split: 0.4 } } });
    api.fetchWorkspaces.mockResolvedValue([ws('a', 'Alpha', '2026-10-01T00:00:00Z')]);
    renderSidebar();
    await waitFor(async () => expect((await placed()).menu).toEqual(['/']));
    expect(screen.queryByRole('region', { name: 'Workspaces' })).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('lists the most recently opened workspaces first, up to the layout max (SHELL-14)', async () => {
    serve({ hidden_pages: [], sidebar_layout: { menu: ['/'], workspaces: { show: true, max: 3, split: null } } });
    api.fetchWorkspaces.mockResolvedValue([
      ws('a', 'Alpha', '2026-10-01T00:00:00Z'),
      ws('b', 'Bravo', '2026-10-20T00:00:00Z'),
      ws('c', 'Charlie', '2026-10-10T00:00:00Z'),
      ws('d', 'Delta', '2026-09-01T00:00:00Z'),
      ws('e', 'Echo', '2026-08-01T00:00:00Z'),
    ]);
    renderSidebar();
    const pane = await screen.findByRole('region', { name: 'Workspaces' });
    await waitFor(() => expect(within(pane).queryByText('Bravo')).toBeTruthy());
    const names = within(pane).getAllByRole('link').map((a) => a.textContent).filter((t) => ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].includes(t ?? ''));
    expect(names).toEqual(['Bravo', 'Charlie', 'Alpha']);
    expect(within(pane).getByRole('link', { name: /All 5 workspaces/ }).getAttribute('href')).toBe('/workspaces');
  });

  it('stops polling a workspace whose threads answer 404 and refreshes the list (CHAT-29)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let list = [ws('gone', 'Gone', '2026-10-20T00:00:00Z'), ws('kept', 'Kept', '2026-10-01T00:00:00Z')];
    api.fetchWorkspaces.mockImplementation(async () => list);
    api.listThreads.mockImplementation(async (id: string) => {
      if (id === 'gone') throw new ApiError(404, '{"error":"Workspace not found"}');
      return [];
    });
    renderSidebar();
    await waitFor(() => expect(api.listThreads).toHaveBeenCalledWith('gone'));
    list = [ws('kept', 'Kept', '2026-10-01T00:00:00Z')];
    await waitFor(() => expect(api.fetchWorkspaces).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('Gone')).toBeNull());
    const callsForGone = () => api.listThreads.mock.calls.filter(([id]) => id === 'gone').length;
    const before = callsForGone();
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    expect(callsForGone()).toBe(before);
  });
});

describe('Sidebar: the divider', () => {
  it('is a separator with a value, and the arrow keys write split', async () => {
    renderSidebar();
    const sep = await screen.findByRole('separator', { name: 'Resize Pages and Workspaces' });
    await waitFor(() => expect(sep.getAttribute('aria-valuenow')).not.toBeNull());
    expect(sep.getAttribute('aria-valuetext')).toMatch(/^Pages \d+ percent, default$/);
    expect(Number(sep.getAttribute('aria-valuemin'))).toBeLessThan(Number(sep.getAttribute('aria-valuemax')));
    fireEvent.keyDown(sep, { key: 'ArrowUp' });
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    const split = layoutPut(0).workspaces.split;
    expect(typeof split).toBe('number');
    expect(split!).toBeGreaterThan(0.05);
    expect(split!).toBeLessThan(0.95);
    await waitFor(() => expect(sep.getAttribute('aria-valuetext')).not.toMatch(/default/));
  });

  it('Enter and a double-click reset it, offering Undo', async () => {
    serve({ hidden_pages: [], sidebar_layout: { menu: ['/'], workspaces: { show: true, max: 8, split: 0.3 } } });
    renderSidebar();
    const sep = await screen.findByRole('separator');
    await waitFor(() => expect(sep.getAttribute('aria-valuetext')).toMatch(/^Pages \d+ percent$/));
    fireEvent.keyDown(sep, { key: 'Enter' });
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(layoutPut(0).workspaces.split).toBeNull();
    expect(toast.showToast.mock.calls[0][1]).toBe('Divider reset.');
    expect(toast.showToast.mock.calls[0][3].label).toBe('Undo');

    serve({ hidden_pages: [], sidebar_layout: { menu: ['/'], workspaces: { show: true, max: 8, split: 0.3 } } });
    cleanup();
    api.updateSettings.mockClear();
    renderSidebar();
    const sep2 = await screen.findByRole('separator');
    await waitFor(() => expect(sep2.getAttribute('aria-valuetext')).toMatch(/^Pages \d+ percent$/));
    fireEvent.doubleClick(sep2);
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(layoutPut(0).workspaces.split).toBeNull();
  });

  it('a drag writes split ONCE, on drag end, never while moving', async () => {
    renderSidebar();
    const sep = await screen.findByRole('separator');
    await waitFor(() => expect(sep.getAttribute('aria-valuenow')).not.toBeNull());
    const before = sep.getAttribute('aria-valuenow');
    fireEvent.pointerDown(sep, { button: 0, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(sep, { clientY: 280, pointerId: 1 });
    fireEvent.pointerMove(sep, { clientY: 260, pointerId: 1 });
    fireEvent.pointerMove(sep, { clientY: 240, pointerId: 1 });
    expect(sep.getAttribute('aria-valuenow')).not.toBe(before);
    expect(api.updateSettings).not.toHaveBeenCalled();
    fireEvent.pointerUp(sep, { clientY: 240, pointerId: 1 });
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(typeof layoutPut(0).workspaces.split).toBe('number');
    await new Promise((r) => setTimeout(r, 20));
    expect(api.updateSettings).toHaveBeenCalledTimes(1);
  });

  it('a click without a move writes nothing', async () => {
    renderSidebar();
    const sep = await screen.findByRole('separator');
    await waitFor(() => expect(sep.getAttribute('aria-valuenow')).not.toBeNull());
    fireEvent.pointerDown(sep, { button: 0, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(sep, { clientY: 300, pointerId: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(api.updateSettings).not.toHaveBeenCalled();
  });
});

describe('Sidebar: the context menu', () => {
  async function openMenuOn(to: string) {
    await waitFor(async () => expect((await placed()).menu).toContain('/'));
    const el = document.querySelector(`[data-sidebar-page="${to}"]`) as HTMLElement;
    fireEvent.contextMenu(el, { clientX: 40, clientY: 200 });
    return screen.findByRole('menu');
  }

  it('Move to grid applies at once with an Undo toast that puts it back', async () => {
    renderSidebar();
    const menu = await openMenuOn('/tasks');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move to grid' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(layoutPut(0).menu).not.toContain('/tasks');
    await waitFor(async () => expect((await placed()).grid).toContain('/tasks'));
    expect(screen.queryByRole('menu')).toBeNull();
    const [type, message, , action] = toast.showToast.mock.calls[0];
    expect([type, message, action.label]).toEqual(['info', 'Tasks moved to the grid.', 'Undo']);
    act(() => { action.onClick(); });
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(2));
    expect(layoutPut(1).menu).toContain('/tasks');
    await waitFor(async () => expect((await placed()).menu).toContain('/tasks'));
  });

  it('Move to menu from a tile; disabled when the menu is full at this height', async () => {
    renderSidebar();
    let menu = await openMenuOn('/memory');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move to menu' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(layoutPut(0).menu.at(-1)).toBe('/memory');
    expect(toast.showToast.mock.calls[0][1]).toBe('Memory moved to the menu.');

    window.innerHeight = 560;
    menu = await openMenuOn('/prompts');
    const item = within(menu).getByRole('menuitem', { name: /Move to menu/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.textContent).toContain('Menu is full');
    fireEvent.click(item);
    await new Promise((r) => setTimeout(r, 20));
    expect(api.updateSettings).toHaveBeenCalledTimes(1);
  });

  it('hiding the page you are on says it is still open here', async () => {
    renderSidebar('/tasks');
    const menu = await openMenuOn('/tasks');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Hide page' }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    expect(puts()[0].hidden_pages).toEqual(['/tasks']);
    expect(toast.showToast.mock.calls[0][1]).toBe('Tasks is hidden. Still open here.');
  });

  it('Home offers no Move or Hide, only Customize', async () => {
    renderSidebar();
    const menu = await openMenuOn('/');
    expect(within(menu).queryByRole('menuitem', { name: /Move|Hide/ })).toBeNull();
    expect(within(menu).getByText('Home is always first in the menu.')).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Customize sidebar...' })).toBeTruthy();
  });

  it('Shift+F10 opens it from the keyboard and Escape returns focus to the row', async () => {
    renderSidebar();
    await waitFor(async () => expect((await placed()).menu).toContain('/tasks'));
    const row = document.querySelector('[data-sidebar-page="/tasks"]') as HTMLElement;
    row.focus();
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    const menu = await screen.findByRole('menu', { name: 'Tasks options' });
    expect(document.activeElement).toBe(within(menu).getAllByRole('menuitem')[0]);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(row);
  });
});

describe('Sidebar: the 48px rail', () => {
  it('opens All pages as a flyout of the grid, and Escape closes it and returns focus', async () => {
    renderSidebar('/', true);
    const btn = await screen.findByRole('button', { name: 'All pages' });
    fireEvent.click(btn);
    const fly = await screen.findByRole('dialog', { name: 'All pages' });
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(within(fly).getByRole('link', { name: 'Memory' })).toBeTruthy();
    expect(within(fly).getByRole('link', { name: 'Customize' })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? fly, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(btn);
  });

  it('opens Workspaces as a flyout with real names; an outside click closes it', async () => {
    api.fetchWorkspaces.mockResolvedValue([ws('a', 'Alpha', '2026-10-01T00:00:00Z')]);
    renderSidebar('/', true);
    fireEvent.click(await screen.findByRole('button', { name: /^Workspaces/ }));
    const fly = await screen.findByRole('dialog', { name: 'Workspaces' });
    await waitFor(() => expect(within(fly).getByRole('link', { name: 'Alpha' })).toBeTruthy());
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('has no Workspaces button when workspaces are off', async () => {
    serve({ hidden_pages: [], sidebar_layout: { menu: ['/', '/tasks'], workspaces: { show: false, max: 8, split: null } } });
    renderSidebar('/', true);
    // Projects is a default menu page: gone from the rail once the served layout is in.
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Projects' })).toBeNull());
    expect(screen.getByRole('link', { name: 'Tasks' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Workspaces/ })).toBeNull();
  });

  it('shows the menu pages as icons and a monogram instead of a cut wordmark', async () => {
    renderSidebar('/tasks', true);
    const tasks = await screen.findByRole('link', { name: 'Tasks' });
    expect(tasks.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'ExSecAI, go to Home' }).textContent).toBe('E');
    expect(screen.queryByText('EAI')).toBeNull();
  });
});
