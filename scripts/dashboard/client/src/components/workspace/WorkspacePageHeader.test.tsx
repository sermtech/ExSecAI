// @vitest-environment jsdom
/**
 * The workspace page's slim header (P5). Before it, the row was one nowrap flex
 * line inside an overflow-hidden page: at 430px its content measured 564px in a
 * 438px box, so Draw was half cut and the Automations, Ralph, Councils and Chat
 * buttons sat past the right edge where no finger could reach them. On a compact
 * width the surface tabs go icon-only and the four workspace-wide actions move
 * into ONE overflow menu; with a mouse at desktop width they stay inline.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import WorkspacePageHeader, { type WorkspacePageHeaderProps } from './WorkspacePageHeader';

afterEach(cleanup);

// jsdom has no matchMedia; DropdownMenu's open animation asks for reduced motion.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

function mount(over: Partial<WorkspacePageHeaderProps> = {}) {
  const props: WorkspacePageHeaderProps = {
    name: 'Proj',
    color: '#3b82f6',
    directory: 'E:/x/proj',
    surface: 'agent',
    onSurfaceChange: vi.fn(),
    rightDrawer: null,
    onToggleDrawer: vi.fn(),
    ralphCount: 2,
    onBack: vi.fn(),
    onOpenChat: vi.fn(),
    compact: false,
    ...over,
  };
  render(<WorkspacePageHeader {...props} />);
  return props;
}

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('WorkspacePageHeader', () => {
  it('names every surface tab even when the tabs are icon-only', () => {
    const p = mount({ compact: true, surface: 'lessons' });
    for (const name of ['Agent', 'Terminal', 'Lessons', 'Draw']) {
      expect(screen.getByRole('tab', { name })).toBeTruthy();
    }
    expect(screen.getByRole('tab', { name: 'Lessons' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Draw' }));
    expect(p.onSurfaceChange).toHaveBeenCalledWith('draw');
  });

  it('on a compact width puts the workspace-wide actions in one overflow menu', () => {
    const p = mount({ compact: true });
    expect(screen.queryByRole('button', { name: 'Toggle automations' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Proj' }));
    for (const item of ['Automations', 'Ralph loops (2)', 'Councils', 'Open chat']) {
      expect(screen.getByRole('menuitem', { name: item })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('menuitem', { name: 'Councils' }));
    expect(p.onToggleDrawer).toHaveBeenCalledWith('councils');
  });

  it('keeps the actions inline with a pressed state at desktop width', () => {
    const p = mount({ rightDrawer: 'ralph' });
    expect(screen.getByRole('button', { name: 'Toggle Ralph loops' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Toggle automations' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(p.onOpenChat).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to workspaces' }));
    expect(p.onBack).toHaveBeenCalled();
  });

  it('gives every control a 44px box on a finger', () => {
    mount({ compact: true });
    const controls = [...screen.getAllByRole('tab'), screen.getByRole('button', { name: 'Back to workspaces' }),
      screen.getByRole('button', { name: 'More actions for Proj' })];
    for (const el of controls) expect(cls(el).some((c) => c === 'coarse:min-h-11')).toBe(true);
  });

  it('puts the full workspace name on the truncated label', () => {
    mount({ compact: true });
    expect(screen.getByText('Proj').getAttribute('title')).toBe('Proj');
  });

  it('is calm: the active segment is surface-2 (never an accent fill) and the Ralph count is plain text', () => {
    mount({ surface: 'terminal' });
    const active = screen.getByRole('tab', { name: /Terminal/ });
    expect(cls(active)).toContain('bg-surface-2');
    expect(cls(active)).toContain('text-fg');
    expect(cls(active).some((c) => c.startsWith('bg-accent') || c.startsWith('shadow'))).toBe(false);
    const count = screen.getByText('2');
    expect(cls(count).some((c) => c.startsWith('bg-accent'))).toBe(false);
  });
});
