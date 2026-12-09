// @vitest-environment jsdom
/**
 * The chat header's view switcher: arrows that walk the ring
 * [main chat, ...roster in order], plus per-entry working/unread dots.
 *
 * Two rules are load-bearing:
 *
 *  - IN SINGLE MODE IT IS ABSENT, not disabled. The chat-surface-model rule: a
 *    control whose capability is false is not rendered, because there is
 *    nothing behind it -- a one-view ring has nothing to cycle.
 *  - SWITCHING THE VIEW TOUCHES NOTHING BUT THE VIEW. In multi mode there is no
 *    persistent voice target -- every turn names its own agent in its head
 *    phrase -- so the arrows call setView and must have no path to any voice or
 *    delivery module. The source-level test pins that the modules that decide
 *    routing never import the view model, so the reverse direction cannot be
 *    built by accident either.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { ChatViewProvider } from '../../../contexts/ChatViewContext';
import { useChatView } from '../../../hooks/useChatView';
import ChatViewSwitcher, { ChatViewSwitcherMenu, INLINE_SWITCHER_MAX_VIEWS } from './ChatViewSwitcher';

const voiceConfig: { routing: { mode: string; agents: { phrase: string; workspaceId: string }[] } } = {
  routing: { mode: 'multi', agents: [] },
};
vi.mock('../../../hooks/useVoiceConfig', () => ({
  useVoiceConfig: () => voiceConfig,
}));

const ROSTER = [
  { phrase: 'agent work', workspaceId: 'fw-work' },
  { phrase: 'agent personal', workspaceId: 'fw-personal' },
];

beforeEach(() => {
  voiceConfig.routing = { mode: 'multi', agents: ROSTER };
});
afterEach(cleanup);

function mountSwitcher() {
  return render(
    <ChatViewProvider>
      <ChatViewSwitcher />
    </ChatViewProvider>,
  );
}

describe('ChatViewSwitcher: single mode', () => {
  it('renders NOTHING when routing.mode is single', () => {
    voiceConfig.routing = { mode: 'single', agents: ROSTER };
    mountSwitcher();
    expect(screen.queryByTestId('chat-view-switcher')).toBeNull();
  });

  it('renders nothing in multi mode with an empty roster -- a one-view ring', () => {
    voiceConfig.routing = { mode: 'multi', agents: [] };
    mountSwitcher();
    expect(screen.queryByTestId('chat-view-switcher')).toBeNull();
  });
});

/**
 * The inline form's width is PROPORTIONAL TO THE ROSTER, and the header row it
 * sits in is fixed-width and clipped. Measured 2026-09-18 against the owner's
 * live config: 38 rostered agents drew 39 dots and made the switcher 785px
 * wide, inside an action group of 774px, so it overflowed the group's LEFT edge
 * (x = -212) and was clipped unreachable -- taking the voice, settings and
 * chime buttons with it.
 *
 * So the inline form needs a CEILING, not a smaller dot. Past the ceiling it
 * renders nothing and the ring rides the kebab menu, which lists views BY NAME
 * and is a better answer at that size anyway: 39 identical dots cannot say
 * which one is current.
 */
describe('ChatViewSwitcher: the inline form is bounded', () => {
  const roster = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ phrase: `agent ${i}`, workspaceId: `fw-${i}` }));

  it('renders inline while the ring is at the ceiling', () => {
    // views = 1 main + roster, so this is exactly INLINE_SWITCHER_MAX_VIEWS.
    voiceConfig.routing = { mode: 'multi', agents: roster(INLINE_SWITCHER_MAX_VIEWS - 1) };
    mountSwitcher();
    expect(screen.getByTestId('chat-view-switcher')).toBeTruthy();
  });

  it('renders NOTHING inline one view past the ceiling', () => {
    voiceConfig.routing = { mode: 'multi', agents: roster(INLINE_SWITCHER_MAX_VIEWS) };
    mountSwitcher();
    expect(screen.queryByTestId('chat-view-switcher')).toBeNull();
  });

  it('draws no inline dots at all for the 38-agent roster that caused this', () => {
    voiceConfig.routing = { mode: 'multi', agents: roster(38) };
    mountSwitcher();
    expect(screen.queryByTestId('chat-view-switcher')).toBeNull();
  });

  it('keeps the ring reachable: the menu form still lists every view', () => {
    voiceConfig.routing = { mode: 'multi', agents: roster(38) };
    render(
      <ChatViewProvider>
        <ChatViewSwitcherMenu close={vi.fn()} />
      </ChatViewProvider>,
    );
    expect(screen.getByTestId('chat-view-switcher-menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Chat view/ }));
    expect(screen.getByLabelText('agent 37')).toBeTruthy();
  });
});

describe('ChatViewSwitcher: cycling', () => {
  it('walks the ring forward and WRAPS back to the main chat', () => {
    mountSwitcher();
    const next = screen.getByLabelText('Next chat view');

    expect(screen.getByTestId('chat-view-label').textContent).toBe('Chat');
    fireEvent.click(next);
    expect(screen.getByTestId('chat-view-label').textContent).toBe('agent work');
    fireEvent.click(next);
    expect(screen.getByTestId('chat-view-label').textContent).toBe('agent personal');
    fireEvent.click(next);
    expect(screen.getByTestId('chat-view-label').textContent).toBe('Chat');
  });

  it('walks backward and wraps to the last roster entry', () => {
    mountSwitcher();
    fireEvent.click(screen.getByLabelText('Previous chat view'));
    expect(screen.getByTestId('chat-view-label').textContent).toBe('agent personal');
  });

  it('jumps straight to an entry from its dot', () => {
    mountSwitcher();
    fireEvent.click(screen.getByLabelText(/agent personal/));
    expect(screen.getByTestId('chat-view-label').textContent).toBe('agent personal');
  });
});

/**
 * Strip comments before asking whether a module READS the view.
 *
 * The assertion below means "must not read the chat view" and was implemented
 * as "must not mention it", which are not the same thing: the moment a module
 * DOCUMENTED the rule -- "this module still never imports chatViewModel" -- its
 * own prose failed it. A guard that forbids explaining itself is a guard people
 * delete. Comments go, code stays, so a string literal or a dynamic import is
 * still caught.
 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('ChatViewSwitcher: the view never steers voice', () => {
  it('the routing decision modules do not import the view model', async () => {
    // Structural, because the behavioural half is unprovable from here: the
    // arrows call setView and nothing else, but a future edit could wire the
    // view into the delivery fork. The fork (wakeTurnDelivery), the finalize
    // site (useVoiceSession) and the pure matcher re-export (voiceRouting) must
    // stay blind to the view -- the head phrase of the FINAL transcript is the
    // only thing that routes a turn.
    const sources = import.meta.glob([
      '../../../hooks/wakeTurnDelivery.ts',
      '../../../hooks/useVoiceSession.ts',
      '../../../lib/voiceRouting.ts',
    ], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

    const paths = Object.keys(sources);
    expect(paths.length).toBe(3);
    for (const [path, source] of Object.entries(sources)) {
      expect(code(source), `${path} must not read the chat view`).not.toMatch(/chatViewModel|ChatViewContext|useChatView/);
    }
  });

  it('the delivery fork receives the view as an INJECTED dep, never an import', async () => {
    // The unaddressed fallback makes the view an INPUT to routing for the first
    // time -- an unaddressed turn is delivered to whatever chat is displayed --
    // which inverts the rule the test above pins. The one thing keeping that
    // from becoming a loop is HOW the view arrives: a one-shot snapshot handed
    // in at the Layout call site, read once at delivery. If wakeTurnDelivery
    // ever imported the view instead, it would subscribe to it, and a view
    // change could re-run a routing decision that then moves the view again.
    // So both halves are pinned together: the injection must be PRESENT, and
    // the import must still be absent.
    const sources = import.meta.glob([
      '../../../hooks/wakeTurnDelivery.ts',
      '../../../hooks/useVoiceSession.ts',
      '../../../lib/voiceRouting.ts',
    ], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

    const entry = Object.entries(sources).find(([path]) => path.endsWith('wakeTurnDelivery.ts'));
    expect(entry, 'wakeTurnDelivery.ts must be readable from here').toBeTruthy();
    const [, delivery] = entry!;
    expect(delivery, 'the fallback view must arrive as an injected dep').toMatch(/getFallbackTarget/);

    for (const [path, source] of Object.entries(sources)) {
      expect(code(source), `${path} must not read the chat view`).not.toMatch(/chatViewModel|ChatViewContext|useChatView/);
    }
  });
});

describe('ChatViewSwitcher: badges', () => {
  it('shows a working dot for a busy non-displayed agent', () => {
    render(
      <ChatViewProvider>
        <ChatViewSwitcher />
        <BadgeDriver />
      </ChatViewProvider>,
    );
    fireEvent.click(screen.getByTestId('drive-working'));
    expect(screen.getByLabelText(/agent work -- working/)).toBeTruthy();
  });

  it('shows an unread dot once the transcript grew off-screen, and clears it on display', () => {
    render(
      <ChatViewProvider>
        <ChatViewSwitcher />
        <BadgeDriver />
      </ChatViewProvider>,
    );
    fireEvent.click(screen.getByTestId('drive-unread'));
    expect(screen.getByLabelText(/agent work -- unread/)).toBeTruthy();

    // Displaying the view reads it.
    fireEvent.click(screen.getByLabelText(/agent work -- unread/));
    expect(screen.queryByLabelText(/-- unread/)).toBeNull();
  });
});

describe('ChatViewSwitcherMenu: the collapsed form', () => {
  // The overflow-menu rows exist because a collapsed header has no inline room
  // for the switcher at all (see the component comment). jsdom can only pin
  // the LOGIC here -- clipping and hittability live in the real-browser check
  // (test/manual/_switcher-e2e.mjs), which is the test that catches the
  // original defect.
  function mountMenu(close = vi.fn()) {
    render(
      <ChatViewProvider>
        <ChatViewSwitcherMenu close={close} />
      </ChatViewProvider>,
    );
    return close;
  }

  it('renders NOTHING in single mode -- same absence rule as the inline form', () => {
    voiceConfig.routing = { mode: 'single', agents: ROSTER };
    mountMenu();
    expect(screen.queryByTestId('chat-view-switcher-menu')).toBeNull();
  });

  // CHAT-04: a large roster drew dozens of rows ABOVE the menu's controls.
  it('starts COLLAPSED to one row that names the current view', () => {
    mountMenu();
    const summary = screen.getByRole('button', { name: /Chat view/ });
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(summary.textContent).toContain('Chat');
    expect(screen.queryByLabelText('agent work')).toBeNull();
  });

  it('renders one row per view and marks the current one', () => {
    mountMenu();
    fireEvent.click(screen.getByRole('button', { name: /Chat view/ }));
    expect(screen.getByLabelText('Chat').getAttribute('aria-current')).toBe('true');
    expect(screen.getByLabelText('agent work')).toBeTruthy();
    expect(screen.getByLabelText('agent personal')).toBeTruthy();
  });

  it('selecting a row moves the view AND closes the menu', () => {
    const close = mountMenu();
    fireEvent.click(screen.getByRole('button', { name: /Chat view/ }));
    fireEvent.click(screen.getByLabelText('agent work'));
    expect(close).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('agent work').getAttribute('aria-current')).toBe('true');
  });
});

/** Drives the provider's badge inputs the way the roster host does. */
function BadgeDriver() {
  const { noteViewActivity } = useChatView();
  return (
    <>
      <button
        data-testid="drive-working"
        onClick={() => noteViewActivity('fw-work', { busy: true })}
      />
      <button
        data-testid="drive-unread"
        onClick={() => {
          noteViewActivity('fw-work', { messageCount: 1 });
          noteViewActivity('fw-work', { messageCount: 2 });
        }}
      />
    </>
  );
}
