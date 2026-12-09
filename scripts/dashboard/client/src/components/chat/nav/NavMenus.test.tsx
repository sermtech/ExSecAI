// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState, type ComponentProps } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { ChatRowMenu, HarnessMenu, TerminalRowMenu, ViewMenu } from './NavMenus';
import type { NavChat } from './types';

afterEach(() => cleanup());

function chat(): NavChat {
  return {
    key: 'k1', projectId: 'p1', chatId: 'c1', title: 'Redesign', harness: 'claude-code', state: 'idle',
  };
}

/** Mounts a real trigger button, then the menu anchored to it (mirrors how
 *  ChatPanel opens ChatRowMenu from a row's "More options" button). A
 *  callback ref stores the anchor in STATE once React attaches it, so the
 *  menu is never rendered off a ref read during render. */
function Harness({ onDelete = vi.fn() }: { onDelete?: () => void } = {}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={setAnchor}>trigger</button>
      {anchor && (
        <ChatRowMenu
          chat={chat()}
          anchor={anchor}
          onClose={() => setAnchor(null)}
          onRename={vi.fn()}
          onSetPinned={vi.fn()}
          onSetArchived={vi.fn()}
          onDelete={onDelete}
        />
      )}
    </>
  );
}

describe('MenuShell (via ChatRowMenu): focus management', () => {
  it('moves focus to the first menu item when it opens', () => {
    render(<Harness />);
    const firstItem = screen.getByRole('menuitem', { name: /Rename/ });
    expect(document.activeElement).toBe(firstItem);
  });

  it('returns focus to the trigger button when it closes', () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'trigger' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });
});

describe('MenuShell: Escape', () => {
  it('preventDefaults Escape, so a listener behind the menu (e.g. an overlaid pane) can tell it was already handled', () => {
    render(<Harness />);
    let seenDefaultPrevented: boolean | null = null;
    const probe = (e: KeyboardEvent) => { if (e.key === 'Escape') seenDefaultPrevented = e.defaultPrevented; };
    window.addEventListener('keydown', probe);
    fireEvent.keyDown(window, { key: 'Escape' });
    window.removeEventListener('keydown', probe);
    expect(seenDefaultPrevented).toBe(true);
  });
});

describe('ChatRowMenu: rename field Escape', () => {
  it('preventDefaults Escape from the rename input too', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    const field = screen.getByLabelText('New chat title');
    let seenDefaultPrevented: boolean | null = null;
    const probe = (e: KeyboardEvent) => { if (e.key === 'Escape') seenDefaultPrevented = e.defaultPrevented; };
    window.addEventListener('keydown', probe);
    fireEvent.keyDown(field, { key: 'Escape' });
    window.removeEventListener('keydown', probe);
    expect(seenDefaultPrevented).toBe(true);
  });
});

describe('ChatRowMenu: delete confirms in place', () => {
  it('Delete does not delete; it turns into "Confirm delete" under the cursor, and that deletes', () => {
    const onDelete = vi.fn();
    render(<Harness onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete$/ }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole('menuitem', { name: /^Delete$/ })).toBeNull();
    const confirm = screen.getByRole('menuitem', { name: /Confirm delete/ });
    expect(document.activeElement).toBe(confirm);
    fireEvent.click(confirm);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Escape after Delete cancels: nothing is deleted', () => {
    const onDelete = vi.fn();
    render(<Harness onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete$/ }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
  });
});

function ViewMenuHarness(props: Partial<ComponentProps<typeof ViewMenu>> = {}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [detail, setDetail] = useState<'compact' | 'standard' | 'detailed'>(props.detail ?? 'compact');
  const [focus, setFocus] = useState(props.focus ?? true);
  return (
    <>
      <button ref={setAnchor} aria-label="List view options">view</button>
      {anchor && (
        <ViewMenu
          anchor={anchor}
          onClose={() => setAnchor(null)}
          detail={detail}
          onSetDetail={setDetail}
          focus={focus}
          onSetFocus={setFocus}
          onCollapseAll={vi.fn()}
          onExpandAll={vi.fn()}
          {...props}
        />
      )}
    </>
  );
}

describe('ViewMenu', () => {
  it('renders three density radios, the current one checked', () => {
    render(<ViewMenuHarness detail="standard" />);
    const standard = screen.getByRole('menuitemradio', { name: 'Standard' });
    expect(standard.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menuitemradio', { name: 'Compact' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('menuitemradio', { name: 'Detailed' }).getAttribute('aria-checked')).toBe('false');
  });

  it('picking a density calls onSetDetail and leaves the menu open', () => {
    const onSetDetail = vi.fn();
    render(<ViewMenuHarness onSetDetail={onSetDetail} />);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Detailed' }));
    expect(onSetDetail).toHaveBeenCalledWith('detailed');
    expect(screen.queryByRole('menu')).toBeTruthy();
  });

  it('the focus item is a checkbox reflecting the current state, and toggling it leaves the menu open', () => {
    const onSetFocus = vi.fn();
    render(<ViewMenuHarness focus={true} onSetFocus={onSetFocus} />);
    const focusItem = screen.getByRole('menuitemcheckbox', { name: 'Focus' });
    expect(focusItem.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(focusItem);
    expect(onSetFocus).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('menu')).toBeTruthy();
  });

  it('Collapse all / Expand all fire their callback and close the menu', () => {
    const onCollapseAll = vi.fn();
    render(<ViewMenuHarness onCollapseAll={onCollapseAll} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Collapse all' }));
    expect(onCollapseAll).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('moves focus to the first radio item on open (a radio button, not just a plain menuitem)', () => {
    render(<ViewMenuHarness />);
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Compact' }));
  });
});

describe('HarnessMenu: what a project\'s + creates', () => {
  function HarnessMenuHarness({ onPick }: { onPick: ComponentProps<typeof HarnessMenu>['onPick'] }) {
    const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
    return (
      <>
        <button ref={setAnchor}>trigger</button>
        {anchor && <HarnessMenu anchor={anchor} projectName="exsecai" onClose={() => setAnchor(null)} onPick={onPick} />}
      </>
    );
  }

  it('offers a terminal beside the two chat harnesses, titled for the project', () => {
    render(<HarnessMenuHarness onPick={vi.fn()} />);
    expect(screen.getByRole('menu', { name: 'New in exsecai' })).toBeTruthy();
    const items = screen.getAllByRole('menuitem').map((el) => el.textContent);
    expect(items).toEqual(['piPi', 'claudeClaude Code', '>_Terminal']);
  });

  it('picking Terminal reports "terminal" and closes the menu', () => {
    const onPick = vi.fn();
    render(<HarnessMenuHarness onPick={onPick} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Terminal/ }));
    expect(onPick).toHaveBeenCalledWith('terminal');
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('MenuShell placement (via HarnessMenu): never off the bottom of the window', () => {
  // jsdom has no layout: stub the trigger's rect and the menu's height.
  function placeAt(anchorTop: number, menuHeight: number, viewportHeight: number) {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(viewportHeight);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(menuHeight);
    function Harness() {
      const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
      const ref = (el: HTMLButtonElement | null) => {
        if (el) el.getBoundingClientRect = () => ({ top: anchorTop, bottom: anchorTop + 20, left: 100, right: 120, width: 20, height: 20, x: 100, y: anchorTop, toJSON: () => ({}) });
        setAnchor(el);
      };
      return (
        <>
          <button ref={ref}>trigger</button>
          {anchor && <HarnessMenu anchor={anchor} projectName="test" onClose={() => setAnchor(null)} onPick={vi.fn()} />}
        </>
      );
    }
    render(<Harness />);
    return screen.getByRole('menu').style.top;
  }
  afterEach(() => vi.restoreAllMocks());

  it('opens below its trigger when there is room', () => {
    expect(placeAt(100, 150, 1000)).toBe('124px');
  });

  it('flips above its trigger when below would run off the bottom (a project low in the list)', () => {
    // Found in a real browser: the + of a project near the bottom put Terminal off screen.
    expect(placeAt(880, 150, 1000)).toBe(`${880 - 4 - 150}px`);
  });

  it('when neither side fits, pins to the top of the window rather than off it', () => {
    expect(placeAt(100, 950, 1000)).toBe('8px');
  });
});

describe('HarnessMenu: discard this chat and start new', () => {
  type Discard = NonNullable<ComponentProps<typeof HarnessMenu>['discard']>;
  function DiscardHarness({ discard }: { discard?: Discard }) {
    const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
    return (
      <>
        <button ref={setAnchor}>trigger</button>
        {anchor && <HarnessMenu anchor={anchor} projectName="General" onClose={() => setAnchor(null)} onPick={vi.fn()} discard={discard} />}
      </>
    );
  }

  it('is absent unless offered', () => {
    render(<DiscardHarness />);
    expect(screen.queryByRole('menuitem', { name: /Discard/ })).toBeNull();
  });

  it('confirms IN PLACE: the first click arms it, the second discards and closes', () => {
    const onConfirm = vi.fn();
    render(<DiscardHarness discard={{ title: 'Fix login bug', onConfirm }} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Discard this chat and start new' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Confirm: discard "Fix login bug"' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Escape after arming discards nothing', () => {
    const onConfirm = vi.fn();
    render(<DiscardHarness discard={{ title: 'Fix login bug', onConfirm }} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Discard this chat and start new' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a blocked discard is shown disabled with its reason and does nothing', () => {
    const onConfirm = vi.fn();
    render(<DiscardHarness discard={{ title: 'Fix login bug', blockedReason: 'Stop the reply first', onConfirm }} />);
    const item = screen.getByRole('menuitem', { name: /Discard this chat and start new/ });
    expect(item.hasAttribute('disabled')).toBe(true);
    expect(item.textContent).toContain('Stop the reply first');
    fireEvent.click(item);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('menuitem', { name: /Confirm/ })).toBeNull();
  });
});

function TerminalMenuHarness(props: Partial<ComponentProps<typeof TerminalRowMenu>> = {}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={setAnchor}>trigger</button>
      {anchor && (
        <TerminalRowMenu
          name="T3"
          color={null}
          anchor={anchor}
          onClose={() => setAnchor(null)}
          onRename={vi.fn()}
          onSetColor={vi.fn()}
          onCloseTerminal={vi.fn()}
          {...props}
        />
      )}
    </>
  );
}

describe('TerminalRowMenu: the terminal variant of the row menu', () => {
  it('offers Rename, the eight colours plus none, and Close terminal (which says it ends the shell)', () => {
    render(<TerminalMenuHarness />);
    expect(screen.getByRole('menu', { name: 'Actions for T3' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Rename/ })).toBeTruthy();
    for (const c of ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']) {
      expect(screen.getByRole('menuitemradio', { name: `Color ${c}` })).toBeTruthy();
    }
    expect(screen.getByRole('menuitemradio', { name: 'No color', checked: true })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Close terminal/ }).textContent).toMatch(/ends the shell/i);
    // No chat actions on a terminal.
    expect(screen.queryByRole('menuitem', { name: /Pin|Archive|Delete/ })).toBeNull();
  });

  it('Rename swaps in a field capped at the server limit; Enter saves the trimmed name and closes', () => {
    const onRename = vi.fn();
    render(<TerminalMenuHarness onRename={onRename} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    const input = screen.getByRole('textbox', { name: 'New terminal name' }) as HTMLInputElement;
    expect(input.maxLength).toBe(40);
    fireEvent.change(input, { target: { value: '  build  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRename).toHaveBeenCalledWith('build');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Enter in the rename field is CONSUMED: focus returns to the trigger, and the same Enter must not click it open again', () => {
    render(<TerminalMenuHarness />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    const input = screen.getByRole('textbox', { name: 'New terminal name' });
    fireEvent.change(input, { target: { value: 'build' } });
    // fireEvent returns false when a handler called preventDefault.
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
  });

  it('an unchanged or empty name renames nothing', () => {
    const onRename = vi.fn();
    render(<TerminalMenuHarness onRename={onRename} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New terminal name' }), { key: 'Enter' });
    expect(onRename).not.toHaveBeenCalled();
  });

  it('touch: the colour swatches and the rename buttons are 44px on a finger (no retired touch-compact-sm), and the swatches fit the menu in three columns', () => {
    const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
    const TOUCH = ['coarse:min-w-11', 'coarse:min-h-11', 'before:-inset-px'];
    render(<TerminalMenuHarness />);
    // Nine 44px swatches in one row need 444px of a 184px menu: on a phone five
    // of them sat past the menu and the screen edge (measured 2026-10-20).
    const group = screen.getByRole('group', { name: 'Color' });
    expect(cls(group)).toEqual(expect.arrayContaining(['coarse:grid', 'coarse:grid-cols-3']));
    for (const swatch of screen.getAllByRole('menuitemradio')) {
      expect(cls(swatch)).toEqual(expect.arrayContaining(TOUCH));
      expect(cls(swatch)).not.toContain('touch-compact-sm');
    }
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    for (const name of ['Cancel', 'Save']) {
      const b = screen.getByRole('button', { name });
      expect(cls(b)).toEqual(expect.arrayContaining(TOUCH));
      expect(cls(b)).not.toContain('touch-compact-sm');
    }
  });

  it('picking a colour reports it and closes; the current one is checked', () => {
    const onSetColor = vi.fn();
    render(<TerminalMenuHarness color="blue" onSetColor={onSetColor} />);
    expect(screen.getByRole('menuitemradio', { name: 'Color blue' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Color teal' }));
    expect(onSetColor).toHaveBeenCalledWith('teal');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Close terminal closes the menu and asks the caller to close (the caller confirms a running one)', () => {
    const onCloseTerminal = vi.fn();
    render(<TerminalMenuHarness onCloseTerminal={onCloseTerminal} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Close terminal/ }));
    expect(onCloseTerminal).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

// CHAT-12 (calm fixes, 2026-10-27): saving a rename with Enter re-opened the
// row menu. The commit closes the menu and hands focus back to the row's
// "More options" button; an Enter keydown left un-prevented then produces its
// keypress THERE, and that activates the button. The rename must consume it.
describe('ChatRowMenu: Enter on Rename', () => {
  it('commits and consumes the Enter, so it cannot reach the trigger it returns focus to', () => {
    const onRename = vi.fn();
    function H() {
      const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
      return (
        <>
          <button ref={setAnchor}>trigger</button>
          {anchor && (
            <ChatRowMenu chat={chat()} anchor={anchor} onClose={() => setAnchor(null)} onRename={onRename}
              onSetPinned={vi.fn()} onSetArchived={vi.fn()} onDelete={vi.fn()} />
          )}
        </>
      );
    }
    render(<H />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    const input = screen.getByRole('textbox', { name: 'New chat title' });
    fireEvent.change(input, { target: { value: 'Renamed' } });
    const notPrevented = fireEvent.keyDown(input, { key: 'Enter' });
    expect(notPrevented).toBe(false);
    expect(onRename).toHaveBeenCalledWith('Renamed');
  });
});

// CHAT-13: on a finger the row menu is a bottom sheet, not a popover over the
// tab bar (DESIGN-SYSTEM section 9).
describe('MenuShell on a touch screen', () => {
  const original = window.matchMedia;
  afterEach(() => { window.matchMedia = original; });

  it('renders the same menu inside a bottom sheet when the primary pointer is coarse', () => {
    window.matchMedia = ((q: string) => ({
      matches: q.includes('coarse') || q.includes('reduce'), media: q, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    render(<Harness />);
    const sheet = screen.getByRole('dialog', { name: 'Actions for Redesign' });
    expect(sheet.querySelector('[role="menu"]')).toBeTruthy();
    expect(screen.queryByTestId('nav-menu-backdrop')).toBeNull();
  });

  it('stays a popover with a mouse', () => {
    render(<Harness />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('nav-menu-backdrop')).toBeTruthy();
  });
});
