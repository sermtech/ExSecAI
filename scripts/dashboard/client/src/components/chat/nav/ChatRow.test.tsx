// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ChatRow from './ChatRow';
import type { NavChat } from './types';

afterEach(() => cleanup());

function chat(overrides: Partial<NavChat> = {}): NavChat {
  return {
    key: 'k1',
    projectId: 'p1',
    chatId: 'c1',
    title: 'Chat redesign plan',
    harness: 'claude-code',
    state: 'idle',
    ...overrides,
  };
}

describe('ChatRow: a terminal row shows the same status dot as its tab', () => {
  const act = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } as const;
  const term = (activity: NonNullable<NavChat['terminal']>['activity']) =>
    chat({ harness: 'terminal', title: 'build', terminal: { alive: true, color: null, activity } });

  it('failed is red with the exit code on hover', () => {
    render(<ChatRow chat={term({ ...act, status: 'failed', exitCode: 3 })} selected={false} now={0} onSelect={vi.fn()} />);
    const dot = screen.getByTestId('terminal-dot');
    expect(dot.getAttribute('data-kind')).toBe('failed');
    expect(dot.getAttribute('title')).toBe('Failed (exit 3)');
  });

  it('unknown draws no dot at all', () => {
    render(<ChatRow chat={term({ ...act, status: 'unknown' })} selected={false} now={0} onSelect={vi.fn()} />);
    expect(screen.queryByTestId('terminal-dot')).toBeNull();
  });
});

describe('ChatRow: a terminal row has its own actions', () => {
  const idle = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } as const;
  const term = chat({ harness: 'terminal', chatId: 't3', title: 'T3', terminal: { alive: true, color: null, activity: idle } });

  it('shows a close button that closes THIS terminal and does not also select the row', () => {
    const onSelect = vi.fn();
    const onCloseTerminal = vi.fn();
    render(<ChatRow chat={term} selected={false} now={0} onSelect={onSelect} onCloseTerminal={onCloseTerminal} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close terminal T3' }));
    expect(onCloseTerminal).toHaveBeenCalledWith(term);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('the close button is always drawn on touch; with a mouse it is revealed on hover and on keyboard focus', () => {
    const { container } = render(<ChatRow chat={term} selected={false} now={0} onSelect={vi.fn()} onCloseTerminal={vi.fn()} />);
    const cls = screen.getByRole('button', { name: 'Close terminal T3' }).className.split(' ');
    expect(cls).not.toContain('opacity-0');
    expect(cls).toContain('fine:opacity-0');
    expect(cls).toContain('fine:group-hover:opacity-100');
    expect(cls).toContain('fine:group-focus-within:opacity-100');
    expect(cls).toContain('focus-visible:opacity-100');
    expect((container.querySelector('[data-chat-key]') as HTMLElement).className.split(' ')).toContain('group');
  });

  it('opens the row menu for a terminal too', () => {
    const onMenu = vi.fn();
    render(<ChatRow chat={term} selected={false} now={0} onSelect={vi.fn()} onMenu={onMenu} />);
    fireEvent.click(screen.getByRole('button', { name: 'More options for T3' }));
    expect(onMenu).toHaveBeenCalledTimes(1);
  });

  it('a chat row never gets a terminal close button', () => {
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} onCloseTerminal={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Close terminal/ })).toBeNull();
  });
});

describe('ChatRow', () => {
  it('renders the harness as a small named glyph (not a word) and the title, and calls onSelect when clicked', () => {
    const onSelect = vi.fn();
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={onSelect} />);
    expect(screen.getByRole('img', { name: 'Claude Code' })).toBeTruthy();
    expect(screen.queryByText('claude')).toBeNull();
    const row = screen.getByRole('button', { name: /Chat redesign plan/ });
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith(chat());
  });

  it('activates on Enter and Space (button semantics without a nested <button> conflict)', () => {
    const onSelect = vi.fn();
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={onSelect} />);
    const row = screen.getByRole('button', { name: /Chat redesign plan/ });
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.keyDown(row, { key: ' ' });
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('a running row: a Running ring and the elapsed time at the right, and "running - <action>" below', () => {
    const { container } = render(
      <ChatRow
        chat={chat({ state: 'running', startedAt: 0, lastAction: 'editing ChatPanel.tsx' })}
        selected={false}
        now={4 * 60_000 + 12_000}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(screen.getByTestId('row-state').textContent).toContain('4:12');
    expect(container.textContent).toContain('running - editing ChatPanel.tsx');
  });

  it('shows a plain "queued" second line with no detail', () => {
    const { container } = render(<ChatRow chat={chat({ state: 'queued' })} selected={false} now={0} onSelect={vi.fn()} />);
    expect(container.textContent).toContain('queued');
  });

  it('shows an error second line with the error text', () => {
    const { container } = render(
      <ChatRow
        chat={chat({ state: 'error', errorText: 'model returned empty completion' })}
        selected={false}
        now={0}
        onSelect={vi.fn()}
      />,
    );
    expect(container.textContent).toContain('error - model returned empty completion');
    expect(screen.getByRole('img', { name: 'Error' })).toBeTruthy();
  });

  // Findability (docs/plans/2026-11-06-chat-nav-findability.md): only a chat that
  // needs you carries a glyph; each state has its OWN shape, at the right.
  it('an idle row has no state glyph at all and a muted title; it is not marked as needing you', () => {
    render(<ChatRow chat={chat({ state: 'idle' })} selected={false} now={0} onSelect={vi.fn()} />);
    const row = screen.getByRole('button', { name: /Chat redesign plan/ });
    expect(screen.queryByRole('img', { name: /Unread|Running|Error/ })).toBeNull();
    expect(row.getAttribute('data-attention')).toBeNull();
    expect(row.getAttribute('data-state')).toBe('idle');
    expect(screen.getByText('Chat redesign plan').className).toContain('text-fg-muted');
  });

  it('an unread row: a dot in the TEXT colour (brightness, never a hue) named Unread, a bright semibold title', () => {
    render(<ChatRow chat={chat({ state: 'unread' })} selected={false} now={0} onSelect={vi.fn()} />);
    const row = screen.getByRole('button', { name: /Chat redesign plan/ });
    const dot = screen.getByRole('img', { name: 'Unread' });
    expect(dot.className).toContain('bg-fg');
    expect(dot.className).not.toContain('bg-accent');
    expect(row.getAttribute('data-attention')).toBe('unread');
    const title = screen.getByText('Chat redesign plan').className;
    expect(title).toContain('text-fg');
    expect(title).toContain('font-semibold');
  });

  it('each attention state has its own shape: three different glyphs', () => {
    const shapes = (['unread', 'running', 'error'] as const).map((state) => {
      const { unmount } = render(<ChatRow chat={chat({ state, startedAt: 0 })} selected={false} now={0} onSelect={vi.fn()} />);
      const html = screen.getByRole('img', { name: /Unread|Running|Error/ }).outerHTML;
      unmount();
      return html;
    });
    expect(new Set(shapes).size).toBe(3);
  });

  it('a queued row keeps its word and gets no attention glyph', () => {
    render(<ChatRow chat={chat({ state: 'queued' })} selected={false} now={0} onSelect={vi.fn()} />);
    expect(screen.queryByRole('img', { name: /Unread|Running|Error/ })).toBeNull();
  });

  it('renders no second line for unread or idle (not loud)', () => {
    const { container, rerender } = render(<ChatRow chat={chat({ state: 'unread' })} selected={false} now={0} onSelect={vi.fn()} />);
    expect(/running|queued|error/.test(container.textContent || '')).toBe(false);
    rerender(<ChatRow chat={chat({ state: 'idle' })} selected={false} now={0} onSelect={vi.fn()} />);
    expect(/running|queued|error/.test(container.textContent || '')).toBe(false);
  });

  it('bolds the title only while unread', () => {
    render(<ChatRow chat={chat({ state: 'unread' })} selected={false} now={0} onSelect={vi.fn()} />);
    expect(screen.getByText('Chat redesign plan').className).toContain('font-semibold');
  });

  it('does not bold the title when idle', () => {
    render(<ChatRow chat={chat({ state: 'idle' })} selected={false} now={0} onSelect={vi.fn()} />);
    expect(screen.getByText('Chat redesign plan').className).not.toContain('font-semibold');
  });

  it('renders the row menu trigger only when onMenu is supplied, and it does not also select the row', () => {
    const onSelect = vi.fn();
    const onMenu = vi.fn();
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={onSelect} onMenu={onMenu} />);
    const menuButton = screen.getByRole('button', { name: /More options for Chat redesign plan/ });
    fireEvent.click(menuButton);
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('Enter/Space on the More-options button does not also select the row (bubbled keydown must not preventDefault the button\'s own click)', () => {
    const onSelect = vi.fn();
    const onMenu = vi.fn();
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={onSelect} onMenu={onMenu} />);
    const menuButton = screen.getByRole('button', { name: /More options for Chat redesign plan/ });
    fireEvent.keyDown(menuButton, { key: 'Enter' });
    fireEvent.keyDown(menuButton, { key: ' ' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('omits the menu trigger when onMenu is not supplied', () => {
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /More options/ })).toBeNull();
  });

  it('marks the selected row with aria-current', () => {
    render(<ChatRow chat={chat()} selected now={0} onSelect={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Chat redesign plan/ }).getAttribute('aria-current')).toBe('true');
  });
});

describe('ChatRow: compact detail', () => {
  it('drops the branch icon, pin icon and second line, and keeps the harness chip (chat UX F)', () => {
    const { container } = render(
      <ChatRow
        chat={chat({ branch: true, pinned: true, state: 'running', startedAt: 0, lastAction: 'editing' })}
        selected={false}
        now={4 * 60_000}
        onSelect={vi.fn()}
        detail="compact"
      />,
    );
    expect(screen.getByRole('img', { name: 'Claude Code' })).toBeTruthy();
    expect(screen.queryByLabelText('Branch')).toBeNull();
    expect(screen.queryByLabelText('Pinned')).toBeNull();
    expect(container.textContent).not.toContain('editing');
    expect(container.textContent).not.toContain('running'); // no second line either
  });

  it('a running compact chat shows its elapsed time instead of the age', () => {
    const { container } = render(
      <ChatRow chat={chat({ state: 'running', startedAt: 0 })} selected={false} now={4 * 60_000 + 12_000} onSelect={vi.fn()} detail="compact" />,
    );
    expect(container.textContent).toContain('4:12');
  });

  it('an idle compact chat shows its age, as text (chat UX F)', () => {
    const { container } = render(
      <ChatRow chat={chat({ state: 'idle', updatedAt: 0 })} selected={false} now={6 * 60_000} onSelect={vi.fn()} detail="compact" />,
    );
    expect(container.textContent).toContain('6m');
  });

  it('a compact pi row names its harness "Pi" (accessible name), not by colour', () => {
    render(<ChatRow chat={chat({ harness: 'pi' })} selected={false} now={0} onSelect={vi.fn()} detail="compact" />);
    expect(screen.getByRole('img', { name: 'Pi' })).toBeTruthy();
  });

  it('still selects on click (a control, not content, is unaffected by density)', () => {
    const onSelect = vi.fn();
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={onSelect} detail="compact" />);
    fireEvent.click(screen.getByRole('button', { name: /Chat redesign plan/ }));
    expect(onSelect).toHaveBeenCalled();
  });
});

describe('ChatRow: detailed detail', () => {
  it('adds a quoted preview line and a model/cost/msgs meta line under standard content', () => {
    const { container } = render(
      <ChatRow
        chat={chat({ preview: 'fix the login bug please', model: 'pi/glm', costUsd: 0.05, messageCount: 4 })}
        selected={false}
        now={0}
        onSelect={vi.fn()}
        detail="detailed"
      />,
    );
    expect(screen.getByRole('img', { name: 'Claude Code' })).toBeTruthy(); // standard content still there
    expect(container.textContent).toContain('fix the login bug please');
    expect(container.textContent).toContain('pi/glm - $0.05 - 4 msgs');
  });

  it('omits the preview line when there is no preview, and the meta line when nothing is known', () => {
    const { container } = render(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} detail="detailed" />);
    expect(container.textContent).not.toContain('""');
    expect(container.querySelector('[class*="grid-column"]')).toBeNull();
  });

  it('never prints "null" or a fabricated cost for an unknown model/cost', () => {
    const { container } = render(
      <ChatRow chat={chat({ messageCount: 2 })} selected={false} now={0} onSelect={vi.fn()} detail="detailed" />,
    );
    expect(container.textContent).not.toContain('null');
    expect(container.textContent).not.toContain('$0.00');
    expect(container.textContent).toContain('2 msgs');
  });

  it('marks a chat that is open in a tab, distinct from the selected styling', () => {
    const { rerender } = render(<ChatRow chat={chat()} selected={false} open now={0} onSelect={vi.fn()} />);
    const row = screen.getByRole('button', { name: /Chat redesign plan/ });
    // A small tab icon at the RIGHT (owner, 2026-11-06), never a bar on the left edge.
    const marker = screen.getByTestId('open-marker');
    expect(marker.getAttribute('aria-label')).toBe('Open in a tab');
    expect(marker.className).not.toContain('absolute');
    expect(row.getAttribute('data-open')).toBe('true');
    // Open is not "current": no aria-current and no selected background.
    expect(row.getAttribute('aria-current')).toBeNull();
    expect(row.className).not.toContain('--nav-active-bg');

    rerender(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} />);
    expect(screen.queryByTestId('open-marker')).toBeNull();
    expect(screen.getByRole('button', { name: /Chat redesign plan/ }).getAttribute('data-open')).toBeNull();

    // Selected AND open shows both.
    rerender(<ChatRow chat={chat()} selected open now={0} onSelect={vi.fn()} />);
    expect(screen.getByTestId('open-marker')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Chat redesign plan/ }).getAttribute('aria-current')).toBe('true');
  });

  it('shows its project name when given one (the Active group spans projects), at every density', () => {
    for (const detail of ['compact', 'standard', 'detailed'] as const) {
      render(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} projectName="butler" detail={detail} />);
      expect(screen.getByText('butler')).toBeTruthy();
      cleanup();
    }
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} />);
    expect(screen.queryByText('butler')).toBeNull();
  });
});

describe('ChatRow: live (running agent in the Active group)', () => {
  const running = () => chat({ state: 'running', startedAt: 0, lastAction: 'editing' });

  it('a live row is marked and lit with the wash', () => {
    render(<ChatRow chat={running()} selected={false} live now={0} onSelect={vi.fn()} />);
    const row = screen.getByRole('button', { name: /Chat redesign plan/ });
    expect(row.getAttribute('data-live')).toBe('true');
    expect(row.className).toContain('bg-[var(--live-wash)]');
    expect(row.className).not.toContain('hover:bg-surface-2');
  });

  // Calm redesign (BRIEF.md): no coloured bar on a row's left edge -- selection
  // is the raised surface (or the strong wash on a live row) plus aria-current.
  it('a live selected row uses the strong wash and keeps aria-current, with no accent bar', () => {
    render(<ChatRow chat={running()} selected live now={0} onSelect={vi.fn()} />);
    const row = screen.getByRole('button', { name: /Chat redesign plan/ });
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(row.className).toContain('bg-[var(--live-wash-strong)]');
    expect(row.className).not.toContain('inset_2px');
  });

  // Raised key (owner's pick "3", 2026-10-29): the chat on screen is a latched
  // key -- fill, neutral strong outline, shadow-sm -- never a coloured edge (C4).
  it('the selected row is a raised key, live or not; an unselected row is not', () => {
    const { rerender } = render(<ChatRow chat={running()} selected live now={0} onSelect={vi.fn()} />);
    const key = (selected: boolean) => {
      const c = screen.getByRole('button', { name: /Chat redesign plan/ }).className.split(/\s+/);
      return selected === (c.includes('shadow-sm') && c.includes('ring-1') && c.includes('ring-line-strong'));
    };
    expect(key(true)).toBe(true);
    rerender(<ChatRow chat={chat()} selected now={0} onSelect={vi.fn()} />);
    expect(key(true)).toBe(true);
    rerender(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Chat redesign plan/ }).className).not.toContain('shadow-sm');
  });

  // Calm redesign: at most one pulsing thing per view, so a live row's dot is
  // steady -- its wash and its "running" second line say it is live.
  it('a live row does not pulse its status dot', () => {
    const { container } = render(<ChatRow chat={running()} selected={false} live now={0} onSelect={vi.fn()} />);
    expect(container.querySelector('.animate-pulse')).toBeNull();
  });

  it('a non-live row is unchanged: no data-live, no wash, no pulse, still hovers', () => {
    const { container } = render(<ChatRow chat={running()} selected={false} now={0} onSelect={vi.fn()} />);
    const row = screen.getByRole('button', { name: /Chat redesign plan/ });
    expect(row.getAttribute('data-live')).toBeNull();
    expect(row.className).not.toContain('--live-wash');
    expect(row.className).toContain('hover:bg-surface-2');
    expect(container.querySelector('.animate-pulse')).toBeNull();
  });

  it('the running second line uses --live-text, live or not', () => {
    const { container } = render(<ChatRow chat={running()} selected={false} now={0} onSelect={vi.fn()} />);
    expect(container.textContent).toContain('running - editing');
    const line = Array.from(container.querySelectorAll('div')).find((d) => (d.textContent || '').startsWith('running'));
    expect(line?.className).toContain('text-[var(--live-text)]');
    expect(line?.className).not.toContain('--status-info');
  });
});

describe('ChatRow: desktop density on touch too (owner ruling 2026-10-20)', () => {
  const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
  const idle = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } as const;
  const term = chat({ harness: 'terminal', chatId: 't9', title: 'T9', terminal: { alive: true, color: null, activity: idle } });

  it('the row is marked as a dense list row, exempt from the 44px touch rule', () => {
    const { container } = render(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} onMenu={vi.fn()} />);
    expect((container.querySelector('[data-chat-key]') as HTMLElement).getAttribute('data-touch-dense')).toBe('chat-nav');
  });

  it('"More options" does not grow to 44px on touch, but keeps a 26px tap layer', () => {
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} onMenu={vi.fn()} />);
    const c = cls(screen.getByRole('button', { name: /More options/ }));
    expect(c).not.toContain('coarse:min-h-11');
    expect(c).not.toContain('coarse:min-w-11');
    expect(c).toEqual(expect.arrayContaining(['relative', 'before:absolute', 'before:-inset-1']));
  });

  it("a terminal row's close button is dense too", () => {
    render(<ChatRow chat={term} selected={false} now={0} onSelect={vi.fn()} onCloseTerminal={vi.fn()} />);
    const c = cls(screen.getByRole('button', { name: 'Close terminal T9' }));
    expect(c).not.toContain('coarse:min-h-11');
    expect(c).toContain('before:-inset-1');
  });
});

describe('ChatRow: a display title (the navigator disambiguates duplicates, chat UX F)', () => {
  it('draws the display title in place of the chat title, and names the row by it', () => {
    render(<ChatRow chat={chat({ title: 'Plan' })} displayTitle="Plan (2)" selected={false} now={0} onSelect={vi.fn()} onMenu={vi.fn()} />);
    expect(screen.getByText('Plan (2)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More options for Plan (2)' })).toBeTruthy();
  });

  it('hands the UNCHANGED chat to onSelect: the suffix is render-only', () => {
    const onSelect = vi.fn();
    const c = chat({ title: 'Plan' });
    render(<ChatRow chat={c} displayTitle="Plan (2)" selected={false} now={0} onSelect={onSelect} />);
    fireEvent.click(screen.getByText('Plan (2)'));
    expect(onSelect).toHaveBeenCalledWith(c);
  });
});

// Owner, 2026-11-06: a terminal in use was as muted as an idle chat. A terminal with a
// command RUNNING reads like a running chat (bright title, the blue ring + elapsed); an
// open idle shell is normal text; a stopped one stays muted. Never "needs you" (no
// data-attention), so the jump strip is unchanged.
describe('ChatRow: terminal visibility', () => {
  const base = { status: 'idle', exitCode: null, commandStartedAt: null, lastFinish: null } as const;
  const term = (activity: NonNullable<NavChat['terminal']>['activity'], alive = true) =>
    chat({ harness: 'terminal', title: 'server', terminal: { alive, color: null, activity } });

  it('a running command: full-contrast title, the Running ring and its elapsed time, no pulsing dot', () => {
    render(<ChatRow chat={term({ ...base, status: 'running', commandStartedAt: 0 })} selected={false} now={72_000} onSelect={vi.fn()} />);
    const title = screen.getByText('server').className;
    expect(title).toContain('text-fg');
    expect(title).toContain('font-medium');
    expect(title).not.toContain('text-fg-muted');
    expect(screen.getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(screen.getByTestId('row-state').textContent).toContain('1:12');
    expect(screen.queryByTestId('terminal-dot')).toBeNull();
    const row = screen.getByRole('button', { name: /server/ });
    expect(row.getAttribute('data-attention')).toBeNull();
    expect(row.getAttribute('data-terminal')).toBe('running');
  });

  it('an open idle shell: normal text (not muted), keeps its shell dot', () => {
    render(<ChatRow chat={term(base)} selected={false} now={0} onSelect={vi.fn()} />);
    const title = screen.getByText('server').className;
    expect(title).toContain('text-fg-2');
    expect(title).not.toContain('text-fg-muted');
    expect(screen.getByTestId('terminal-dot').getAttribute('data-kind')).toBe('idle');
    expect(screen.queryByRole('img', { name: 'Running' })).toBeNull();
  });

  it('a stopped terminal stays muted', () => {
    render(<ChatRow chat={term({ ...base, status: 'stopped' }, false)} selected={false} now={0} onSelect={vi.fn()} />);
    expect(screen.getByText('server').className).toContain('text-fg-muted');
  });
});

// Owner 2026-11-09: the voice number sits at the RIGHT of the row, with the state
// glyphs, never before the title (docs/plans/2026-11-09-chief-general-routing.md).
describe('ChatRow: the voice number badge', () => {
  it('sits in the right-hand column, after the title', () => {
    render(<ChatRow chat={chat()} selected={false} now={0} onSelect={vi.fn()} voiceNumber={2} />);
    const badge = screen.getByRole('img', { name: 'Voice: chat 2' });
    expect(screen.getByTestId('row-state').contains(badge)).toBe(true);
    const title = screen.getByText('Chat redesign plan');
    expect(title.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
