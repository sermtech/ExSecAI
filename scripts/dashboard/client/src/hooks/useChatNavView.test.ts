// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';

import { useChatNavView, defaultChatNavState } from './useChatNavView';
import { ACTIVE_GROUP_ID } from '../components/chat/nav/nav-model';

const fetchSettings = vi.fn();
const updateSettings = vi.fn();
vi.mock('../lib/api', () => ({
  fetchSettings: (...args: unknown[]) => fetchSettings(...args),
  updateSettings: (...args: unknown[]) => updateSettings(...args),
  fetchGlobalGuardrails: vi.fn(),
  updateGlobalGuardrails: vi.fn(),
}));

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
  return wrapper;
}

beforeEach(() => {
  fetchSettings.mockReset().mockResolvedValue({});
  updateSettings.mockReset().mockResolvedValue({ ok: true, config: {} });
});

afterEach(() => cleanup());

describe('defaultChatNavState', () => {
  it('docked/floating/phone start compact+focus on; fullscreen starts standard+focus off', () => {
    const state = defaultChatNavState();
    expect(state.modes.docked).toEqual({ detail: 'compact', focus: true, scope: 'chats', filtersOpen: true });
    expect(state.modes.floating).toEqual({ detail: 'compact', focus: true, scope: 'chats', filtersOpen: true });
    expect(state.modes.phone).toEqual({ detail: 'compact', focus: true, scope: 'chats', filtersOpen: false });
    expect(state.modes.fullscreen).toEqual({ detail: 'standard', focus: false, scope: 'chats', filtersOpen: true });
    expect(state.collapsed).toEqual([]);
  });
});

describe('useChatNavView', () => {
  it('reads detail/focus for the given panel mode from `initial`', () => {
    const { result } = renderHook(() => useChatNavView({
      panelMode: 'fullscreen', isMobile: false, projectIds: ['general'], activeProjectId: 'general',
      initial: { modes: { fullscreen: { detail: 'detailed', focus: true } } },
    }), { wrapper: makeWrapper() });
    expect(result.current.detail).toBe('detailed');
    expect(result.current.focus).toBe(true);
  });

  it('a phone uses the "phone" mode entry regardless of the panel mode', () => {
    const { result } = renderHook(() => useChatNavView({
      panelMode: 'fullscreen', isMobile: true, projectIds: ['general'], activeProjectId: 'general',
      initial: { modes: { phone: { detail: 'standard', focus: false }, fullscreen: { detail: 'detailed', focus: true } } },
    }), { wrapper: makeWrapper() });
    expect(result.current.detail).toBe('standard');
    expect(result.current.focus).toBe(false);
  });

  it('setDetail/setFocus persist the whole next state, only this mode changed', () => {
    const persist = vi.fn();
    const { result } = renderHook(() => useChatNavView({
      panelMode: 'docked', isMobile: false, projectIds: ['general'], activeProjectId: 'general', initial: {}, persist,
    }), { wrapper: makeWrapper() });

    act(() => result.current.setDetail('detailed'));
    expect(result.current.detail).toBe('detailed');
    expect(persist).toHaveBeenCalledTimes(1);
    let next = persist.mock.calls[0][0];
    expect(next.modes.docked.detail).toBe('detailed');
    expect(next.modes.fullscreen).toEqual({ detail: 'standard', focus: false, scope: 'chats', filtersOpen: true }); // untouched

    act(() => result.current.setFocus(false));
    expect(result.current.focus).toBe(false);
    next = persist.mock.calls[1][0];
    expect(next.modes.docked).toEqual({ detail: 'detailed', focus: false, scope: 'chats', filtersOpen: true });
  });

  it('defaults persistence to PUT /api/settings { chat_nav } when no persist is injected', () => {
    const { result } = renderHook(() => useChatNavView({
      panelMode: 'docked', isMobile: false, projectIds: ['general'], activeProjectId: 'general', initial: {},
    }), { wrapper: makeWrapper() });
    act(() => result.current.setDetail('standard'));
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(updateSettings.mock.calls[0][0].chat_nav.modes.docked.detail).toBe('standard');
  });

  it('adopts the server-loaded chat_nav once, when no `initial` was supplied', async () => {
    fetchSettings.mockResolvedValue({ chat_nav: { modes: { docked: { detail: 'detailed', focus: false } } } });
    const { result } = renderHook(() => useChatNavView({
      panelMode: 'docked', isMobile: false, projectIds: ['general'], activeProjectId: 'general',
    }), { wrapper: makeWrapper() });
    await waitFor(() => expect(result.current.detail).toBe('detailed'));
    expect(result.current.focus).toBe(false);
  });

  it('writes NOTHING before the settings have loaded, then writes normally once they have (even with no chat_nav saved)', async () => {
    let resolveSettings: (v: unknown) => void = () => {};
    fetchSettings.mockReturnValue(new Promise((r) => { resolveSettings = r; }));
    const persist = vi.fn();
    const { result } = renderHook(() => useChatNavView({
      panelMode: 'docked', isMobile: false, projectIds: ['general'], activeProjectId: 'general', persist,
    }), { wrapper: makeWrapper() });
    act(() => result.current.setDetail('detailed'));
    expect(result.current.detail).toBe('detailed'); // applies locally
    expect(persist).not.toHaveBeenCalled(); // but must not save defaults over the real choice
    await act(async () => { resolveSettings({}); });
    // Adoption lands on the render after the query resolves; retry the action
    // until a write happens, then check what was written.
    await waitFor(() => {
      act(() => result.current.setDetail('standard'));
      expect(persist).toHaveBeenCalled();
    });
    expect(persist.mock.calls[persist.mock.calls.length - 1][0].modes.docked.detail).toBe('standard');
  });

  describe('scope tab and the sliders (left panel tabs, phase 1)', () => {
    const view = (over: Partial<Parameters<typeof useChatNavView>[0]> = {}) => renderHook(() => useChatNavView({
      panelMode: 'docked', isMobile: false, projectIds: ['general'], activeProjectId: 'general', initial: {}, ...over,
    }), { wrapper: makeWrapper() });

    it('starts on Chats; the sliders are open on desktop and closed on a phone', () => {
      expect(view().result.current.scope).toBe('chats');
      expect(view().result.current.filtersOpen).toBe(true);
      expect(view({ isMobile: true }).result.current.filtersOpen).toBe(false);
    });

    it('setScope and toggleFilters persist, for this mode only', () => {
      const persist = vi.fn();
      const { result } = view({ persist });
      act(() => result.current.setScope('rooms'));
      expect(result.current.scope).toBe('rooms');
      expect(persist.mock.calls.at(-1)![0].modes.docked.scope).toBe('rooms');
      expect(persist.mock.calls.at(-1)![0].modes.phone.scope).toBe('chats');
      act(() => result.current.toggleFilters());
      expect(result.current.filtersOpen).toBe(false);
      expect(persist.mock.calls.at(-1)![0].modes.docked).toMatchObject({ scope: 'rooms', filtersOpen: false });
    });

    it('reads both from `initial`, and falls back to the defaults for a bad saved value', () => {
      expect(view({ initial: { modes: { docked: { scope: 'agents', filtersOpen: false } } } }).result.current)
        .toMatchObject({ scope: 'agents', filtersOpen: false });
      expect(view({ initial: { modes: { docked: { scope: 'bogus' as never, filtersOpen: 'yes' as never } } } }).result.current)
        .toMatchObject({ scope: 'chats', filtersOpen: true });
    });

    it('adopts the saved scope from the server', async () => {
      fetchSettings.mockResolvedValue({ chat_nav: { modes: { docked: { scope: 'workspaces', filtersOpen: false } } } });
      const { result } = view({ initial: undefined });
      await waitFor(() => expect(result.current.scope).toBe('workspaces'));
      expect(result.current.filtersOpen).toBe(false);
    });
  });

  describe('expandedProjectIds', () => {
    it('focus ON: only the active project', () => {
      const { result } = renderHook(() => useChatNavView({
        panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1', 'p2'], activeProjectId: 'general',
        initial: { modes: { docked: { focus: true } } },
      }), { wrapper: makeWrapper() });
      expect(result.current.expandedProjectIds).toEqual(new Set(['general']));
    });

    it('focus ON, searching: matching projects expand too', () => {
      const { result, rerender } = renderHook(
        ({ matchingProjectIds }) => useChatNavView({
          panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1', 'p2'], activeProjectId: 'general',
          matchingProjectIds, initial: { modes: { docked: { focus: true } } },
        }),
        { wrapper: makeWrapper(), initialProps: { matchingProjectIds: new Set<string>() } },
      );
      expect(result.current.expandedProjectIds).toEqual(new Set(['general']));
      rerender({ matchingProjectIds: new Set(['p2']) });
      expect(result.current.expandedProjectIds).toEqual(new Set(['general', 'p2']));
    });

    it('focus OFF: every project except the persisted collapsed set', () => {
      const { result } = renderHook(() => useChatNavView({
        panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1', 'p2'], activeProjectId: 'general',
        initial: { modes: { docked: { focus: false } }, collapsed: ['p1'] },
      }), { wrapper: makeWrapper() });
      expect(result.current.expandedProjectIds).toEqual(new Set(['general', 'p2']));
    });
  });

  describe('toggleProject', () => {
    it('focus OFF: toggles the project into/out of the persisted collapsed set', () => {
      const persist = vi.fn();
      const { result } = renderHook(() => useChatNavView({
        panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1'], activeProjectId: 'general',
        initial: { modes: { docked: { focus: false } } }, persist,
      }), { wrapper: makeWrapper() });

      act(() => result.current.toggleProject('p1'));
      expect(result.current.expandedProjectIds.has('p1')).toBe(false);
      expect(persist.mock.calls.at(-1)![0].collapsed).toEqual(['p1']);

      act(() => result.current.toggleProject('p1'));
      expect(result.current.expandedProjectIds.has('p1')).toBe(true);
      expect(persist.mock.calls.at(-1)![0].collapsed).toEqual([]);
    });

    it('focus ON: manually opens another project WITHOUT writing to the server (transient)', () => {
      const persist = vi.fn();
      const { result } = renderHook(() => useChatNavView({
        panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1'], activeProjectId: 'general',
        initial: { modes: { docked: { focus: true } } }, persist,
      }), { wrapper: makeWrapper() });

      act(() => result.current.toggleProject('p1'));
      expect(result.current.expandedProjectIds).toEqual(new Set(['general', 'p1']));
      expect(persist).not.toHaveBeenCalled();
    });

    it('focus ON: a manually-opened project closes again once the active project changes', () => {
      const { result, rerender } = renderHook(
        ({ activeProjectId }) => useChatNavView({
          panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1', 'p2'], activeProjectId,
          initial: { modes: { docked: { focus: true } } },
        }),
        { wrapper: makeWrapper(), initialProps: { activeProjectId: 'general' } },
      );
      act(() => result.current.toggleProject('p1'));
      expect(result.current.expandedProjectIds).toEqual(new Set(['general', 'p1']));

      rerender({ activeProjectId: 'p2' });
      expect(result.current.expandedProjectIds).toEqual(new Set(['p2']));
    });
  });

  describe('ensureExpanded', () => {
    it('focus OFF: removes the project from collapsed if present, else does nothing', () => {
      const persist = vi.fn();
      const { result } = renderHook(() => useChatNavView({
        panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1'], activeProjectId: 'general',
        initial: { modes: { docked: { focus: false } }, collapsed: ['p1'] }, persist,
      }), { wrapper: makeWrapper() });

      act(() => result.current.ensureExpanded('p1'));
      expect(result.current.expandedProjectIds.has('p1')).toBe(true);
      expect(persist).toHaveBeenCalledTimes(1);

      act(() => result.current.ensureExpanded('general')); // already open -- no-op, no extra write
      expect(persist).toHaveBeenCalledTimes(1);
    });

    it('focus ON: opens it transiently, like toggleProject', () => {
      const persist = vi.fn();
      const { result } = renderHook(() => useChatNavView({
        panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1'], activeProjectId: 'general',
        initial: { modes: { docked: { focus: true } } }, persist,
      }), { wrapper: makeWrapper() });
      act(() => result.current.ensureExpanded('p1'));
      expect(result.current.expandedProjectIds.has('p1')).toBe(true);
      expect(persist).not.toHaveBeenCalled();
    });
  });

  describe('collapseAll / expandAll', () => {
    it('collapseAll: every project collapsed, focus turned off', () => {
      const persist = vi.fn();
      const { result } = renderHook(() => useChatNavView({
        panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1', 'p2'], activeProjectId: 'general',
        initial: { modes: { docked: { focus: true } } }, persist,
      }), { wrapper: makeWrapper() });

      act(() => result.current.collapseAll());
      expect(result.current.focus).toBe(false);
      expect(result.current.expandedProjectIds).toEqual(new Set());
      const written = persist.mock.calls.at(-1)![0];
      expect(written.modes.docked.focus).toBe(false);
      // The Active group collapses with everything else.
      expect(written.collapsed.sort()).toEqual([ACTIVE_GROUP_ID, 'general', 'p1', 'p2'].sort());
      expect(result.current.activeGroupExpanded).toBe(false);
    });

    it('expandAll: every project expanded, focus turned off', () => {
      const persist = vi.fn();
      const { result } = renderHook(() => useChatNavView({
        panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1', 'p2'], activeProjectId: 'general',
        initial: { modes: { docked: { focus: true } }, collapsed: ['p1'] }, persist,
      }), { wrapper: makeWrapper() });

      act(() => result.current.expandAll());
      expect(result.current.focus).toBe(false);
      expect(result.current.expandedProjectIds).toEqual(new Set(['general', 'p1', 'p2']));
      expect(persist.mock.calls.at(-1)![0].collapsed).toEqual([]);
    });
  });

  describe('the Active group', () => {
    it('is expanded by default and its toggle persists in `collapsed`, with focus ON or OFF', () => {
      for (const focus of [true, false]) {
        const persist = vi.fn();
        const { result, unmount } = renderHook(() => useChatNavView({
          panelMode: 'docked', isMobile: false, projectIds: ['general', 'p1'], activeProjectId: 'general',
          initial: { modes: { docked: { focus } } }, persist,
        }), { wrapper: makeWrapper() });
        expect(result.current.activeGroupExpanded).toBe(true);
        act(() => result.current.toggleActiveGroup());
        expect(result.current.activeGroupExpanded).toBe(false);
        expect(persist.mock.calls.at(-1)![0].collapsed).toEqual([ACTIVE_GROUP_ID]);
        // Focus never decides it, and it never leaks into the project set.
        expect(result.current.expandedProjectIds.has(ACTIVE_GROUP_ID)).toBe(false);
        act(() => result.current.toggleActiveGroup());
        expect(result.current.activeGroupExpanded).toBe(true);
        expect(persist.mock.calls.at(-1)![0].collapsed).toEqual([]);
        unmount();
      }
    });

    it('expandAll re-opens it', () => {
      const { result } = renderHook(() => useChatNavView({
        panelMode: 'docked', isMobile: false, projectIds: ['general'], activeProjectId: 'general',
        initial: { collapsed: [ACTIVE_GROUP_ID] }, persist: vi.fn(),
      }), { wrapper: makeWrapper() });
      expect(result.current.activeGroupExpanded).toBe(false);
      act(() => result.current.expandAll());
      expect(result.current.activeGroupExpanded).toBe(true);
    });
  });
});

// Findability (docs/plans/2026-11-06-chat-nav-findability.md AC9, AC10, AC13): three
// more shared view facts, persisted beside `collapsed` -- and never dropped by a write
// that changes something else.
describe('useChatNavView: show all, the quiet fold and the project order', () => {
  const base = { panelMode: 'fullscreen' as const, isMobile: false, projectIds: ['general', 'a', 'b'], activeProjectId: 'general' };

  it('reads expandedAll / quietOpen / order from `initial`', () => {
    const { result } = renderHook(() => useChatNavView({
      ...base, initial: { expandedAll: ['a'], quietOpen: true, order: ['b', 'general'] },
    }), { wrapper: makeWrapper() });
    expect([...result.current.showAllProjectIds]).toEqual(['a']);
    expect(result.current.quietOpen).toBe(true);
    expect(result.current.projectOrder).toEqual(['b', 'general']);
  });

  it('defaults: nothing shown in full, the fold closed, no saved order', () => {
    const { result } = renderHook(() => useChatNavView({ ...base, initial: {} }), { wrapper: makeWrapper() });
    expect(result.current.showAllProjectIds.size).toBe(0);
    expect(result.current.quietOpen).toBe(false);
    expect(result.current.projectOrder).toEqual([]);
  });

  it('each toggle persists the WHOLE state, keeping the other keys', () => {
    const persist = vi.fn();
    const { result } = renderHook(() => useChatNavView({
      ...base, persist, initial: { collapsed: ['x'], order: ['b'], expandedAll: [], quietOpen: false },
    }), { wrapper: makeWrapper() });
    act(() => result.current.toggleShowAll('a'));
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ expandedAll: ['a'], order: ['b'], collapsed: ['x'], quietOpen: false }));
    act(() => result.current.toggleQuietOpen());
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ quietOpen: true, expandedAll: ['a'], order: ['b'] }));
    act(() => result.current.setProjectOrder(['a', 'general', 'b']));
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ order: ['a', 'general', 'b'], quietOpen: true }));
    act(() => result.current.toggleShowAll('a'));
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ expandedAll: [] }));
    // A collapse written afterwards keeps all three.
    act(() => result.current.toggleActiveGroup());
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ order: ['a', 'general', 'b'], quietOpen: true, expandedAll: [] }));
  });

  it('a saved state with garbage in the new keys falls back to the defaults (sanitized like detail/focus)', () => {
    const { result } = renderHook(() => useChatNavView({
      ...base, initial: { expandedAll: 'a' as never, quietOpen: 'yes' as never, order: [1, 'b'] as never },
    }), { wrapper: makeWrapper() });
    expect(result.current.showAllProjectIds.size).toBe(0);
    expect(result.current.quietOpen).toBe(false);
    expect(result.current.projectOrder).toEqual(['b']);
  });
});
