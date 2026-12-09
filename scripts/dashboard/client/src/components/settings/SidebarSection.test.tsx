// @vitest-environment jsdom
/**
 * Settings > Sidebar (section id `navigation`; plan
 * docs/plans/2026-10-27-sidebar-chat-revision-plan.md, "Settings > Sidebar UX").
 *
 * Every change applies at once through useSidebarLayout (one optimistic PUT),
 * with an Undo toast; reorders announce the new position instead. The stand-in
 * server below answers GET with what PUT stored, so a refetch after a write sees
 * it, as the real one does.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SidebarSection } from './SidebarSection';
import { fetchSettings, updateSettings } from '../../lib/api';
import { HIDEABLE_PAGES } from '../../lib/nav-groups';
import { DEFAULT_HIDDEN_PAGES, DEFAULT_SIDEBAR_LAYOUT } from '../../lib/sidebar-layout';

vi.mock('../../lib/api', () => ({ fetchSettings: vi.fn(), updateSettings: vi.fn() }));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => toast }));

let db: Record<string, unknown> = {};
function serve(initial: Record<string, unknown>) {
  db = structuredClone(initial);
  vi.mocked(fetchSettings).mockImplementation(async () => structuredClone(db) as never);
}

function setViewport(compact: boolean, height = 900) {
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({
    matches: compact, media: q, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}

async function renderSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><SidebarSection /></QueryClientProvider>);
  await screen.findByRole('heading', { name: 'Sidebar' });
  await waitFor(() => expect(document.querySelector('[data-setting]')).not.toBeNull());
}

const names = (list: HTMLElement) =>
  within(list).queryAllByRole('listitem').map((li) => li.querySelector('[data-name]')?.textContent);
const menuList = () => screen.getByRole('list', { name: 'In the menu' });
const gridList = () => screen.getByRole('list', { name: 'In the grid' });
const lastPut = () => vi.mocked(updateSettings).mock.calls.at(-1)![0] as Record<string, unknown>;
const lastToast = () => toast.showToast.mock.calls.at(-1)!;
const live = () => screen.getByRole('status');

const DEFAULTS = { hidden_pages: [...DEFAULT_HIDDEN_PAGES], sidebar_layout: structuredClone(DEFAULT_SIDEBAR_LAYOUT) };

beforeEach(() => {
  setViewport(false);
  vi.mocked(updateSettings).mockReset().mockImplementation(async (patch) => { Object.assign(db, structuredClone(patch)); return { ok: true } as never; });
  toast.showToast.mockReset();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('SidebarSection -- desktop', () => {
  it('lists the menu in order, the grid, and keeps hidden pages behind a closed disclosure', async () => {
    serve({ hidden_pages: ['/analytics', '/agents', '/skills'], sidebar_layout: { menu: ['/', '/tasks', '/memory'], workspaces: { show: true, max: 8, split: null } } });
    await renderSection();
    await waitFor(() => expect(names(menuList())).toEqual(['Home', 'Tasks', 'Memory']));
    const grid = names(gridList());
    expect(grid).toContain('Projects');
    for (const absent of ['Agents', 'Tasks', 'Workflows', 'Workspaces', 'Settings', 'Voice diagnostics']) expect(grid).not.toContain(absent);

    const disc = screen.getByRole('button', { name: /Hidden pages \(3\)/ });
    expect(disc.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Show Agents' })).toBeNull();
    fireEvent.click(disc);
    expect(disc.getAttribute('aria-expanded')).toBe('true');
    for (const p of ['Agents', 'Skills', 'Analytics']) expect(screen.getByRole('button', { name: `Show ${p}` })).toBeTruthy();
    expect(screen.getByText(/don't appear in the sidebar, the More page or search, on any device/)).toBeTruthy();
    // More-only pages are listed, labelled, and still hideable.
    expect(screen.getAllByText('Only in More')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Hide Workflows' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide Voice diagnostics' })).toBeTruthy();
  });

  it('Home is the locked first row; the ends of the list are aria-disabled and keep focus', async () => {
    serve(DEFAULTS);
    await renderSection();
    const home = within(menuList()).getAllByRole('listitem')[0];
    expect(home.textContent).toContain('Home is always first in the menu.');
    expect(within(home).queryAllByRole('button')).toHaveLength(0);

    const up = screen.getByRole('button', { name: 'Move Tasks up' });
    expect(up.getAttribute('aria-disabled')).toBe('true');
    expect(up.hasAttribute('disabled')).toBe(false);
    const down = screen.getByRole('button', { name: 'Move Ralph loops down' });
    expect(down.getAttribute('aria-disabled')).toBe('true');
    down.focus();
    fireEvent.click(down);
    expect(document.activeElement).toBe(down);
    await waitFor(() => expect(live().textContent).toBe('Ralph loops is already last.'));
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('Move to grid applies at once with an Undo toast; Undo restores it and returns focus', async () => {
    serve(DEFAULTS);
    await renderSection();
    const btn = screen.getByRole('button', { name: 'Move to grid: Tasks' });
    btn.focus();
    fireEvent.click(btn);
    await waitFor(() => expect(names(menuList())).not.toContain('Tasks'));
    expect(names(gridList())).toContain('Tasks');
    expect((lastPut().sidebar_layout as { menu: string[] }).menu).not.toContain('/tasks');
    // Focus moves to the same control on the next row, never to the page.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move to grid: Projects' }));

    const [type, message, duration, action] = lastToast();
    expect([type, message, action.label]).toEqual(['info', 'Tasks moved to the grid.', 'Undo']);
    expect(duration).toBeGreaterThanOrEqual(6000);
    act(() => { action.onClick(); });
    await waitFor(() => expect(names(menuList())).toContain('Tasks'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move to grid: Tasks' })));
  });

  it('Move to menu, Hide and Show call through and the lists follow', async () => {
    serve(DEFAULTS);
    await renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Move to menu: Memory' }));
    await waitFor(() => expect(names(menuList()).at(-1)).toBe('Memory'));
    expect(lastToast()[1]).toBe('Memory moved to the menu.');

    fireEvent.click(screen.getByRole('button', { name: 'Hide Councils' }));
    await waitFor(() => expect(names(gridList())).not.toContain('Councils'));
    expect(lastPut().hidden_pages).toContain('/councils');
    expect(lastToast()[1]).toBe('Councils hidden.');

    fireEvent.click(screen.getByRole('button', { name: /Hidden pages \(4\)/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Show Agents' }));
    await waitFor(() => expect(names(gridList())).toContain('Agents'));
    expect(lastPut().hidden_pages).not.toContain('/agents');
    expect(lastToast()[1]).toBe('Agents is back, in the grid.');
  });

  it('reorders by button and by Alt+arrow, keeping focus and announcing the position', async () => {
    serve(DEFAULTS);
    await renderSection();
    const down = screen.getByRole('button', { name: 'Move Tasks down' });
    down.focus();
    fireEvent.click(down);
    await waitFor(() => expect(names(menuList()).slice(0, 3)).toEqual(['Home', 'Projects', 'Tasks']));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move Tasks down' }));
    await waitFor(() => expect(live().textContent).toBe('Tasks, position 3 of 6.'));

    const toGrid = screen.getByRole('button', { name: 'Move to grid: Tasks' });
    toGrid.focus();
    fireEvent.keyDown(toGrid, { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(names(menuList()).slice(0, 3)).toEqual(['Home', 'Tasks', 'Projects']));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move to grid: Tasks' }));
    await waitFor(() => expect(live().textContent).toBe('Tasks, position 2 of 6.'));
    expect(updateSettings).toHaveBeenCalledTimes(2);
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it('Move to menu is aria-disabled when the menu fills the window height', async () => {
    setViewport(false, 650);
    serve(DEFAULTS);
    await renderSection();
    expect(screen.getByText(/at this window height with workspaces shown/).textContent).toContain('Room for 6');
    const add = screen.getByRole('button', { name: 'Move to menu: Councils' });
    expect(add.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(add);
    await waitFor(() => expect(live().textContent).toBe('The menu is full at this window height. Move a page to the grid first.'));
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('Workspaces: the switch keeps the divider, the stepper writes max, Reset divider clears split', async () => {
    serve({ hidden_pages: [], sidebar_layout: { menu: ['/'], workspaces: { show: true, max: 8, split: 0.4 } } });
    await renderSection();
    const val = screen.getByRole('spinbutton', { name: 'Show up to' });
    expect(val.getAttribute('aria-valuenow')).toBe('8');
    fireEvent.click(screen.getByRole('button', { name: 'More workspaces' }));
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Show up to' }).getAttribute('aria-valuenow')).toBe('9'));
    expect((lastPut().sidebar_layout as { workspaces: { max: number } }).workspaces.max).toBe(9);
    fireEvent.keyDown(screen.getByRole('spinbutton', { name: 'Show up to' }), { key: 'End' });
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Show up to' }).getAttribute('aria-valuenow')).toBe('15'));
    expect(screen.getByRole('button', { name: 'More workspaces' }).getAttribute('aria-disabled')).toBe('true');

    expect(screen.getByText(/Drag the line between Pages and Workspaces in the sidebar to resize\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset divider' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reset divider' }).getAttribute('aria-disabled')).toBe('true'));
    expect((lastPut().sidebar_layout as { workspaces: { split: number | null } }).workspaces.split).toBeNull();
    expect(lastToast()[1]).toBe('Divider reset.');
    act(() => { lastToast()[3].onClick(); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reset divider' }).getAttribute('aria-disabled')).toBeNull());

    const sw = screen.getByRole('switch', { name: 'Show workspaces' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Show workspaces' }).getAttribute('aria-checked')).toBe('false'));
    const ws = (lastPut().sidebar_layout as { workspaces: { show: boolean; split: number | null } }).workspaces;
    expect(ws).toMatchObject({ show: false, split: 0.4 });
    expect(screen.queryByRole('spinbutton', { name: 'Show up to' })).toBeNull();
    expect(screen.getByText(/The divider position is kept/)).toBeTruthy();
  });

  it('Reset to default layout writes the defaults at once and offers Undo, with no confirm', async () => {
    serve({ hidden_pages: ['/memory'], sidebar_layout: { menu: ['/', '/memory'], workspaces: { show: false, max: 4, split: 0.3 } } });
    await renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default layout' }));
    await waitFor(() => expect(names(menuList())).toEqual(['Home', 'Tasks', 'Projects', 'Schedule', 'Automations', 'Ralph loops']));
    expect(lastPut()).toEqual({ sidebar_layout: DEFAULT_SIDEBAR_LAYOUT, hidden_pages: DEFAULT_HIDDEN_PAGES });
    const [, message, , action] = lastToast();
    expect([message, action.label]).toEqual(['Sidebar reset to the default layout.', 'Undo']);
    act(() => { action.onClick(); });
    await waitFor(() => expect(names(menuList())).toEqual(['Home']));
  });
});

describe('SidebarSection -- phone', () => {
  it('shows only the hidden-page switches and the arranged-on-a-computer counts', async () => {
    setViewport(true);
    serve(DEFAULTS);
    await renderSection();
    expect(screen.queryByRole('list', { name: 'In the menu' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Move to|Reset/ })).toBeNull();
    expect(screen.getAllByRole('switch')).toHaveLength(HIDEABLE_PAGES.length);

    const where = (label: string) => {
      const sw = screen.getByRole('switch', { name: label });
      return document.getElementById(sw.getAttribute('aria-describedby')!)!.textContent;
    };
    expect(screen.getByRole('switch', { name: 'Agents' }).getAttribute('aria-checked')).toBe('false');
    expect(where('Agents')).toBe('Hidden on every device');
    expect(where('Tasks')).toBe('On a computer: in the menu');
    expect(where('Councils')).toBe('On a computer: in the grid');
    expect(where('Workflows')).toBe('On a computer: only in More');
    expect(where('Workspaces')).toBe('On a computer: its own pane');
    expect(screen.getByText(/Menu and grid are arranged on a computer/).textContent)
      .toBe('Menu and grid are arranged on a computer: 6 in the menu, 10 in the grid.');

    const councils = screen.getByRole('switch', { name: 'Councils' });
    councils.focus();
    fireEvent.click(councils);
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Councils' }).getAttribute('aria-checked')).toBe('false'));
    expect(lastPut().hidden_pages).toContain('/councils');
    expect(document.activeElement).toBe(screen.getByRole('switch', { name: 'Councils' }));
    expect(screen.getByText(/Menu and grid are arranged/).textContent).toContain('9 in the grid');
  });
});
