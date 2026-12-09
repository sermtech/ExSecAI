// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';
import ActiveGroup from './ActiveGroup';
import type { NavChat } from './types';

afterEach(() => cleanup());

function chat(overrides: Partial<NavChat> & Pick<NavChat, 'key' | 'chatId'>): NavChat {
  return { projectId: 'p1', title: `Chat ${overrides.key}`, harness: 'pi', state: 'idle', ...overrides };
}

const run = (k: string) => chat({ key: k, chatId: k, state: 'running', startedAt: 0 });
const idle = (k: string) => chat({ key: k, chatId: k });

function props(chats: NavChat[], over: Partial<React.ComponentProps<typeof ActiveGroup>> = {}) {
  return {
    chats,
    expanded: true,
    onToggle: vi.fn(),
    openChatKeys: new Set<string>(),
    projectNames: new Map([['p1', 'proj']]),
    now: 0,
    onSelectChat: vi.fn(),
    onNewChat: vi.fn(),
    detail: 'standard' as const,
    ...over,
  };
}

describe('ActiveGroup: header', () => {
  it('has no "Ask manager" button any more (the navigator General Manager row replaced it)', () => {
    render(<ActiveGroup {...props([idle('1')])} />);
    expect(screen.queryByRole('button', { name: 'Ask manager' })).toBeNull();
  });
});

describe('ActiveGroup: live styling', () => {
  it('header says "2 running" with the total when two chats are live', () => {
    render(<ActiveGroup {...props([run('1'), run('2'), idle('3')])} />);
    const group = screen.getByRole('group', { name: 'Active chats' });
    expect(group.textContent).toContain('2 running');
    expect(group.textContent).toContain('/ 3');
  });

  it('header shows only the total when nothing is live', () => {
    render(<ActiveGroup {...props([idle('1'), idle('2')])} />);
    const group = screen.getByRole('group', { name: 'Active chats' });
    expect(group.textContent).not.toContain('running');
    expect(group.textContent).toContain('2');
  });

  it('the running count is visible when collapsed', () => {
    render(<ActiveGroup {...props([run('1'), idle('2')], { expanded: false })} />);
    expect(screen.getByRole('group', { name: 'Active chats' }).textContent).toContain('1 running');
    expect(document.querySelector('[data-chat-key]')).toBeNull();
  });

  it('draws a divider only when live and non-live rows both exist', () => {
    const { rerender } = render(<ActiveGroup {...props([run('1'), idle('2')])} />);
    expect(screen.getAllByTestId('live-divider')).toHaveLength(1);
    rerender(<ActiveGroup {...props([run('1'), run('2')])} />);
    expect(screen.queryByTestId('live-divider')).toBeNull();
    rerender(<ActiveGroup {...props([idle('1'), idle('2')])} />);
    expect(screen.queryByTestId('live-divider')).toBeNull();
  });

  it('passes live to the rows: only running ones carry data-live', () => {
    render(<ActiveGroup {...props([run('1'), run('2'), idle('3')])} />);
    expect(document.querySelectorAll('[data-live="true"]')).toHaveLength(2);
    expect(document.querySelectorAll('[data-chat-key]')).toHaveLength(3);
  });
});

// Quiet rail (owner's pick "D" of four mocks, 2026-10-29,
// docs/plans/2026-10-29-active-group-visibility.md): no card, but the heading is a
// section heading, a thin live rail runs down the expanded group, and a strong
// hairline closes it off from the project groups below.
describe('ActiveGroup: quiet rail', () => {
  it('heads the group as a section (13px semibold, normal text), unlike a project header', () => {
    render(<ActiveGroup {...props([idle('1')])} />);
    const title = screen.getByText('Active');
    expect(title.className).toContain('text-body');
    expect(title.className).toContain('font-semibold');
    expect(title.className).toContain('text-fg');
    expect(title.className).not.toContain('text-fg-muted');
  });

  // Findability (owner, 2026-11-06): no vertical rail -- it read as clutter.
  it('draws no rail, expanded or not, and closes the group with a strong hairline', () => {
    const { rerender } = render(<ActiveGroup {...props([idle('1')])} />);
    const group = screen.getByRole('group', { name: 'Active chats' });
    expect(screen.queryByTestId('active-rail')).toBeNull();
    expect(group.className).toContain('border-b');
    expect(group.className).toContain('border-line-strong');
    rerender(<ActiveGroup {...props([idle('1')], { expanded: false })} />);
    expect(screen.queryByTestId('active-rail')).toBeNull();
  });

  it('a project subheader carries a swatch of that project colour, so it reads as the same project as its band', () => {
    render(<ActiveGroup {...props([idle('1')], { projectColors: new Map([['p1', '#06b6d4']]) })} />);
    const swatch = screen.getByTestId('project-swatch');
    expect(swatch.style.getPropertyValue('--project-color')).toBe('#06b6d4');
    // Not a tint behind the text: muted counts on a tint fall under 4.5:1.
    expect(screen.getByTestId('active-project-header').className).not.toContain('nav-project-band');
  });
});

describe('ActiveGroup: grouped by project', () => {
  const names = new Map([['p1', 'exsecai'], ['p2', 'butler'], ['p3', 'church']]);
  const at = (k: string, projectId: string, updatedAt: number, running = false) =>
    chat({ key: k, chatId: k, projectId, updatedAt, ...(running ? { state: 'running' as const, startedAt: 0 } : {}) });
  const sub = (name: string) => screen.getByRole('group', { name: `Active in ${name}` });
  const rowKeys = (el: HTMLElement) => [...el.querySelectorAll('[data-chat-key]')].map((r) => r.getAttribute('data-chat-key'));

  it("shows one subheader per project, running projects first, with each project's rows under it", () => {
    const chats = [at('1', 'p2', 10, true), at('2', 'p3', 99), at('3', 'p2', 5), at('4', 'p1', 50)];
    render(<ActiveGroup {...props(chats, { projectNames: names })} />);
    const order = screen.getAllByRole('group').map((g) => g.getAttribute('aria-label')).filter((l) => l?.startsWith('Active in '));
    expect(order).toEqual(['Active in butler', 'Active in church', 'Active in exsecai']);
    expect(rowKeys(sub('butler'))).toEqual(['1', '3']);
    expect(rowKeys(sub('church'))).toEqual(['2']);
    expect(rowKeys(sub('exsecai'))).toEqual(['4']);
  });

  it('a subheader names the project, counts its chats and says how many run', () => {
    render(<ActiveGroup {...props([at('1', 'p2', 10, true), at('3', 'p2', 5)], { projectNames: names })} />);
    const header = within(sub('butler')).getByTestId('active-project-header');
    expect(header.textContent).toContain('butler');
    expect(header.textContent).toContain('1 running');
    expect(header.textContent).toContain('2');
  });

  it('rows no longer repeat the project name; the subheader says it once', () => {
    render(<ActiveGroup {...props([at('1', 'p2', 10), at('3', 'p2', 5)], { projectNames: names })} />);
    expect(screen.getAllByText('butler')).toHaveLength(1);
  });

  it('draws the live divider inside each project that has both kinds', () => {
    const chats = [at('1', 'p1', 10, true), at('2', 'p2', 9, true), at('3', 'p1', 5), at('4', 'p2', 4), at('5', 'p3', 99)];
    render(<ActiveGroup {...props(chats, { projectNames: names })} />);
    expect(within(sub('exsecai')).getAllByTestId('live-divider')).toHaveLength(1);
    expect(within(sub('butler')).getAllByTestId('live-divider')).toHaveLength(1);
    expect(within(sub('church')).queryByTestId('live-divider')).toBeNull();
  });

  it('the card header still counts every chat and every running one', () => {
    const chats = [at('1', 'p1', 10, true), at('2', 'p2', 9, true), at('3', 'p3', 5)];
    render(<ActiveGroup {...props(chats, { projectNames: names })} />);
    const header = screen.getByRole('group', { name: 'Active chats' }).firstElementChild as HTMLElement;
    expect(header.textContent).toContain('2 running');
    expect(header.textContent).toContain('/ 3');
  });

  it("each subheader's + calls onNewChat with that project's id and itself as the anchor", () => {
    const onNewChat = vi.fn();
    render(<ActiveGroup {...props([at('1', 'p2', 10), at('2', 'p3', 9)], { projectNames: names, onNewChat })} />);
    const button = within(sub('church')).getByRole('button', { name: 'New chat in church (Active)' });
    fireEvent.click(button);
    expect(onNewChat).toHaveBeenCalledWith('p3', button);
  });
});

describe('ActiveGroup header: desktop density on touch too (owner ruling 2026-10-20)', () => {
  it('the header is a dense row and its arrow keeps its size with a 26px tap layer', () => {
    render(<ActiveGroup {...props([idle('1')])} />);
    const button = screen.getByRole('button', { name: 'Collapse Active' });
    const c = (button.getAttribute('class') ?? '').split(/\s+/);
    expect(c).not.toContain('touch-compact');
    expect(c).toContain('before:-inset-1');
    expect(button.parentElement!.getAttribute('data-touch-dense')).toBe('chat-nav');
  });

  it("a project subheader is a dense row and its + keeps its size with a 26px tap layer", () => {
    render(<ActiveGroup {...props([idle('1')])} />);
    const button = screen.getByRole('button', { name: 'New chat in proj (Active)' });
    const c = (button.getAttribute('class') ?? '').split(/\s+/);
    expect(c).not.toContain('touch-compact');
    expect(c).toContain('before:-inset-1');
    expect(button.parentElement!.getAttribute('data-touch-dense')).toBe('chat-nav');
  });
});
