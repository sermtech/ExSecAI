// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ProjectGroup from './ProjectGroup';
import type { NavChat, NavProject } from './types';

afterEach(() => cleanup());

function chat(overrides: Partial<NavChat> & Pick<NavChat, 'key' | 'chatId'>): NavChat {
  return {
    projectId: 'p1',
    title: 'Untitled',
    harness: 'pi',
    state: 'idle',
    ...overrides,
  };
}

function project(chats: NavChat[]): NavProject {
  return { id: 'p1', name: 'exsecai', directory: 'E:/PROJECTS/exsecai', kind: 'workspace', chats };
}

describe('ProjectGroup', () => {
  // Findability (docs/plans/2026-11-06-chat-nav-findability.md AC2): the header is a
  // band tinted with the project's own colour; the name is 13px semibold full text.
  it('the header is a band tinted with the project colour, the name in the band ink (full contrast) semibold', () => {
    const { container } = render(
      <ProjectGroup project={{ ...project([]), color: '#06b6d4' }} expanded onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} />,
    );
    const band = container.querySelector('[data-testid="project-band"]') as HTMLElement;
    expect(band.style.getPropertyValue('--project-color')).toBe('#06b6d4');
    const name = screen.getByText('exsecai');
    expect(name.className).toContain('font-semibold');
    expect(name.className).toContain('text-[var(--text-emphasis)]');
    expect(name.className).not.toContain('text-fg-muted');
  });

  it('a project with no colour (General) gets the neutral band, never a guessed hue', () => {
    const { container } = render(
      <ProjectGroup project={{ ...project([]), color: null }} expanded onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} />,
    );
    const band = container.querySelector('[data-testid="project-band"]') as HTMLElement;
    expect(band.style.getPropertyValue('--project-color')).toBe('');
  });

  it('no roll-up dots in the header: the rows that need you are listed under it instead', () => {
    const { container } = render(
      <ProjectGroup project={project([chat({ key: '1', chatId: '1', state: 'running' })])} expanded={false} onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} />,
    );
    const band = container.querySelector('[data-testid="project-band"]') as HTMLElement;
    expect(band.querySelector('.rounded-full')).toBeNull();
  });

  it('collapsed, it still lists the chats that need you and the chat on screen, and nothing else', () => {
    const p = project([
      chat({ key: '1', chatId: '1', title: 'Idle one' }),
      chat({ key: '2', chatId: '2', title: 'Unread one', state: 'unread' }),
      chat({ key: '3', chatId: '3', title: 'On screen' }),
      chat({ key: '4', chatId: '4', title: 'Failed one', state: 'error' }),
    ]);
    render(<ProjectGroup project={p} expanded={false} selectedChatKey="3" onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} />);
    expect(screen.queryByText('Idle one')).toBeNull();
    expect(screen.getByText('Unread one')).toBeTruthy();
    expect(screen.getByText('On screen')).toBeTruthy();
    expect(screen.getByText('Failed one')).toBeTruthy();
  });

  it('expanded, it shows every row of a short project', () => {
    const p = project([chat({ key: '1', chatId: '1', title: 'Fix trigger-daemon flake' })]);
    render(<ProjectGroup project={p} expanded onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} />);
    expect(screen.queryByText('Fix trigger-daemon flake')).toBeTruthy();
  });

  it('calls onToggle from the chevron button', () => {
    const onToggle = vi.fn();
    render(<ProjectGroup project={project([])} expanded onToggle={onToggle} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse exsecai' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('calls onNewChat(projectId) from the project + button', () => {
    const onNewChat = vi.fn();
    render(<ProjectGroup project={project([])} expanded onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={onNewChat} />);
    fireEvent.click(screen.getByRole('button', { name: 'New chat in exsecai' }));
    expect(onNewChat).toHaveBeenCalledWith('p1', expect.any(HTMLElement));
  });

  it('the folder path shows only at the detailed density, never at standard (it was the header noise)', () => {
    const { rerender } = render(<ProjectGroup project={project([])} expanded onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} />);
    expect(screen.queryByText('E:/PROJECTS/exsecai')).toBeNull();
    rerender(<ProjectGroup project={project([])} expanded onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} detail="detailed" />);
    expect(screen.queryByText('E:/PROJECTS/exsecai')).toBeTruthy();
  });

  it('compact drops the directory path (chevron, name and roll-up dots only)', () => {
    render(
      <ProjectGroup
        project={project([])} expanded onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} detail="compact"
      />,
    );
    expect(screen.queryByText('E:/PROJECTS/exsecai')).toBeNull();
    expect(screen.getByText('exsecai')).toBeTruthy(); // the name itself stays
  });

  it('passes the detail level through to each ChatRow', () => {
    const p = project([chat({ key: '1', chatId: '1', title: 'A', harness: 'claude-code', pinned: true })]);
    render(<ProjectGroup project={p} expanded onToggle={vi.fn()} now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} detail="compact" />);
    expect(screen.queryByLabelText('Pinned')).toBeNull(); // the pin icon -- compact rows drop it
  });

  it('marks the row matching selectedChatKey as selected', () => {
    const p = project([chat({ key: 'k1', chatId: '1', title: 'A' }), chat({ key: 'k2', chatId: '2', title: 'B' })]);
    render(<ProjectGroup project={p} expanded onToggle={vi.fn()} selectedChatKey="k2" now={0} onSelectChat={vi.fn()} onNewChat={vi.fn()} />);
    expect(screen.getByRole('button', { name: /B/ }).getAttribute('aria-current')).toBe('true');
    // Row A must not be marked selected.
    const rows = screen.getAllByRole('button').filter((el) => el.textContent?.includes('A') && !el.textContent?.includes('B'));
    expect(rows[0]?.getAttribute('aria-current')).not.toBe('true');
  });
});

describe('ProjectGroup header: desktop density on touch too (owner ruling 2026-10-20)', () => {
  const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
  const project: NavProject = { id: 'p1', name: 'exsecai', kind: 'workspace', chats: [] };
  const base = { project, expanded: true, onToggle: vi.fn(), now: 0, onSelectChat: vi.fn(), onNewChat: vi.fn() };

  it('the header is a dense row, and its two buttons keep their size with a 26px tap layer', () => {
    const { container } = render(<ProjectGroup {...base} />);
    const header = (container.querySelector('[data-project-id]') as HTMLElement).firstElementChild as HTMLElement;
    expect(header.getAttribute('data-touch-dense')).toBe('chat-nav');
    for (const name of ['Collapse exsecai', 'New chat in exsecai']) {
      const c = cls(screen.getByRole('button', { name }));
      expect(c).not.toContain('touch-compact');
      expect(c).toEqual(expect.arrayContaining(['relative', 'before:absolute', 'before:-inset-1']));
    }
  });
});

// Findability (2026-11-06): a chat is ALWAYS in its project (the Active group copies,
// never moves -- D11 reversed); a long project shows its newest few behind "Show N more".
describe('ProjectGroup rows: cap and Show more', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => chat({ key: `k${i}`, chatId: `${i}`, title: `Chat ${i}` }));
  const props = { expanded: true, onToggle: vi.fn(), now: 0, onSelectChat: vi.fn(), onNewChat: vi.fn() };

  it('shows the 5 newest of 8 and a "Show 3 more" button that asks for all of them', () => {
    const onToggleShowAll = vi.fn();
    render(<ProjectGroup project={project(many(8))} onToggleShowAll={onToggleShowAll} {...props} />);
    expect(screen.getAllByRole('button', { name: /Chat [0-9]/ })).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(onToggleShowAll).toHaveBeenCalledWith('p1');
  });

  it('showAll lists every chat and offers "Show fewer"', () => {
    const onToggleShowAll = vi.fn();
    render(<ProjectGroup project={project(many(8))} showAll onToggleShowAll={onToggleShowAll} {...props} />);
    expect(screen.getAllByRole('button', { name: /Chat [0-9]/ })).toHaveLength(8);
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(onToggleShowAll).toHaveBeenCalledWith('p1');
  });

  it('never draws a "+N in Active" line', () => {
    render(<ProjectGroup project={project(many(3))} {...props} />);
    expect(screen.queryByText(/in Active/)).toBeNull();
  });
});

// Phase 2: the owner fixed order -- drag a header, or Alt+Up / Alt+Down on its chevron.
describe('ProjectGroup reorder', () => {
  const props = { expanded: true, onToggle: vi.fn(), now: 0, onSelectChat: vi.fn(), onNewChat: vi.fn() };

  it('Alt+ArrowUp / Alt+ArrowDown on the chevron moves the project by one; a plain arrow does not', () => {
    const onMoveProject = vi.fn();
    render(<ProjectGroup project={project([])} onMoveProject={onMoveProject} {...props} />);
    const chevron = screen.getByRole('button', { name: 'Collapse exsecai' });
    fireEvent.keyDown(chevron, { key: 'ArrowDown', altKey: true });
    fireEvent.keyDown(chevron, { key: 'ArrowUp', altKey: true });
    fireEvent.keyDown(chevron, { key: 'ArrowDown' });
    // Alt+Shift+Down is the jump strip's Next (review finding H3): never a move.
    fireEvent.keyDown(chevron, { key: 'ArrowDown', altKey: true, shiftKey: true });
    expect(onMoveProject.mock.calls).toEqual([['p1', 1], ['p1', -1]]);
  });

  it('a project header dropped onto this one is placed before it', () => {
    const onDropProject = vi.fn();
    const { container } = render(<ProjectGroup project={project([])} onDropProject={onDropProject} {...props} />);
    const band = container.querySelector('[data-testid="project-band"]') as HTMLElement;
    expect(band.getAttribute('draggable')).toBe('true');
    const data = new Map<string, string>([['application/x-exsecai-project', 'other']]);
    const dataTransfer = { types: [...data.keys()], getData: (t: string) => data.get(t) ?? '', setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragOver(band, { dataTransfer });
    fireEvent.drop(band, { dataTransfer });
    expect(onDropProject).toHaveBeenCalledWith('other', 'p1');
  });

  it('without a reorder handler the header is not draggable', () => {
    const { container } = render(<ProjectGroup project={project([])} {...props} />);
    expect((container.querySelector('[data-testid="project-band"]') as HTMLElement).getAttribute('draggable')).not.toBe('true');
  });
});

describe('ProjectGroup: the wake-ups button on an agent band', () => {
  const agent: NavProject = { id: 'ministry', name: 'Ministry', kind: 'agent', chats: [] };
  const base = { expanded: true, onToggle: vi.fn(), now: 0, onSelectChat: vi.fn(), onNewChat: vi.fn() };
  const wakeButton = () => screen.getByTestId('agent-wake');

  it.each([
    ['running', 'Pause wake-ups of Ministry', 'Wake-ups on. Click to pause.'],
    ['paused', 'Play wake-ups of Ministry', 'Wake-ups paused. Click to play.'],
    ['mixed', 'Play wake-ups of Ministry', 'Some wake-ups paused. Click to play all.'],
    ['none', 'Set up wake-ups of Ministry', 'No wake-ups. Click to set them up.'],
  ] as const)('%s: names its action and says the state', (wake, label, title) => {
    const onWake = vi.fn();
    render(<ProjectGroup project={agent} wake={wake} onWake={onWake} {...base} />);
    const b = wakeButton();
    expect(b.getAttribute('aria-label')).toBe(label);
    expect(b.getAttribute('title')).toBe(title);
    expect(b.getAttribute('data-wake')).toBe(wake);
    fireEvent.click(b);
    expect(onWake).toHaveBeenCalledWith('ministry', wake);
    // The button is not a band click: the group does not fold.
    expect(base.onToggle).not.toHaveBeenCalled();
  });

  it('no button while the wake state is not known, and never on a workspace band', () => {
    render(<ProjectGroup project={agent} onWake={vi.fn()} {...base} />);
    expect(screen.queryByTestId('agent-wake')).toBeNull();
    cleanup();
    render(<ProjectGroup project={project([])} wake="running" onWake={vi.fn()} {...base} />);
    expect(screen.queryByTestId('agent-wake')).toBeNull();
  });
});
