// @vitest-environment jsdom
/**
 * The workspace-agent header extras (P5). Two things are pinned:
 *  - The Context level and the session list open in PORTALED menus. They used
 *    to be absolute popovers inside ChatSurfaceHeader's overflow-hidden row, so
 *    at 1440px the opened list was clipped to nothing (measured: the option's
 *    centre hit-tested to the transcript behind it).
 *  - When `compact` (a phone, or a lane narrowed by the review pane or a docked
 *    chat; AgentLane measures it, CODE-05), Files and Changes go icon-only and
 *    the Context levels move into the More menu.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { WorkspaceExplorerContext } from '../workspace-explorer-context';

import AgentLaneExtras, { type AgentLaneExtrasProps } from './AgentLaneExtras';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

function mount(compact = false) {
  const props: AgentLaneExtrasProps = {
    compact,
    contextLevel: 'standard',
    onContextLevelChange: vi.fn(),
    cost: 0,
    chats: [{ id: 'c1', title: 'Old chat' } as AgentLaneExtrasProps['chats'][number]],
    activeChatId: null,
    onOpenChat: vi.fn(),
    onReset: vi.fn(),
  };
  const explorer = {
    filesOpen: false, toggleFiles: vi.fn(), changesOpen: false, toggleChanges: vi.fn(),
    changedCount: 3, openPalette: vi.fn(),
  };
  render(
    <WorkspaceExplorerContext.Provider value={explorer}>
      <AgentLaneExtras {...props} />
    </WorkspaceExplorerContext.Provider>,
  );
  return { props, explorer };
}

describe('AgentLaneExtras', () => {
  it('opens the Context levels in a menu and applies the pick', () => {
    const { props } = mount();
    fireEvent.click(screen.getByRole('button', { name: /Context: Standard/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Full/ }));
    expect(props.onContextLevelChange).toHaveBeenCalledWith('full');
  });

  it('lists New session and past sessions in the More menu', () => {
    const { props } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Old chat/ }));
    expect(props.onOpenChat).toHaveBeenCalledWith('c1');
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /New session/ }));
    expect(props.onReset).toHaveBeenCalled();
  });

  it('names an untitled past session by its first message, then "Untitled session" (CHAT-11)', () => {
    const onOpenChat = vi.fn();
    render(
      <WorkspaceExplorerContext.Provider value={{
        filesOpen: false, toggleFiles: vi.fn(), changesOpen: false, toggleChanges: vi.fn(),
        changedCount: 0, openPalette: vi.fn(),
      }}>
        <AgentLaneExtras
          compact={false} contextLevel="standard" onContextLevelChange={vi.fn()} cost={0}
          chats={[
            { id: 'c1', title: null, preview: 'fix the build', messageCount: 2 },
            { id: 'c2', title: null, preview: '', messageCount: 0 },
          ]}
          activeChatId={null} onOpenChat={onOpenChat} onReset={vi.fn()}
        />
      </WorkspaceExplorerContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /fix the build/ }));
    expect(onOpenChat).toHaveBeenCalledWith('c1');
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: /Untitled session/ })).toBeTruthy();
  });

  it('on a compact width moves Context into More and keeps Files and Changes named', () => {
    const { props, explorer } = mount(true);
    expect(screen.queryByRole('button', { name: /Context: Standard/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Files/ }));
    expect(explorer.toggleFiles).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Changes/ }).textContent).toContain('3');
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Minimal/ }));
    expect(props.onContextLevelChange).toHaveBeenCalledWith('minimal');
  });
});
