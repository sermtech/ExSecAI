// @vitest-environment jsdom
/**
 * ChatRowMenu "Move to workspace" (phase 4): offered only when the caller passes targets (a
 * workspace chat with another workspace to go to); picking one calls onMove with its id.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { ChatRowMenu, type ChatRowMenuProps } from './NavMenus';
import type { NavChat } from './types';

afterEach(() => cleanup());

const chat: NavChat = { key: 'ws-1/c1', projectId: 'ws-1', chatId: 'c1', title: 'Redesign', harness: 'pi', state: 'idle' };

function Harness(props: Partial<ChatRowMenuProps>) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={setAnchor}>trigger</button>
      {anchor && (
        <ChatRowMenu
          chat={chat}
          anchor={anchor}
          onClose={() => setAnchor(null)}
          onRename={vi.fn()}
          onSetPinned={vi.fn()}
          onSetArchived={vi.fn()}
          onDelete={vi.fn()}
          {...props}
        />
      )}
    </>
  );
}

const TARGETS = [{ id: 'ws-2', name: 'Beta' }, { id: 'ws-3', name: 'Gamma' }];

describe('ChatRowMenu: Move to workspace', () => {
  it('is not offered without targets (a General or agent chat, or no other workspace)', () => {
    render(<Harness />);
    expect(screen.queryByRole('menuitem', { name: /Move to workspace/ })).toBeNull();
    cleanup();
    render(<Harness moveTargets={[]} onMove={vi.fn()} />);
    expect(screen.queryByRole('menuitem', { name: /Move to workspace/ })).toBeNull();
    cleanup();
    render(<Harness moveTargets={TARGETS} />);
    expect(screen.queryByRole('menuitem', { name: /Move to workspace/ })).toBeNull();
  });

  it('lists the other workspaces; picking one moves the chat there and closes the menu', () => {
    const onMove = vi.fn();
    render(<Harness moveTargets={TARGETS} onMove={onMove} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Move to workspace/ }));
    // The first click only opens the list: nothing has moved.
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Beta', 'Gamma']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Gamma' }));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith('ws-3');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Escape in the list cancels without moving', () => {
    const onMove = vi.fn();
    render(<Harness moveTargets={TARGETS} onMove={onMove} />);
    fireEvent.click(screen.getByRole('menuitem', { name: /Move to workspace/ }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
