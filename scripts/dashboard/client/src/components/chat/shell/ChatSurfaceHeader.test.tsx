// @vitest-environment jsdom
/**
 * The header's overflow kebab is the only GUARANTEED home for a control.
 *
 * The action group is a fixed-height, no-wrap, `justify-end overflow-hidden`
 * row, so anything that does not fit overflows the group's START edge and is
 * clipped unreachable -- and because the overflow is off the start edge,
 * `scrollWidth === clientWidth`, so it is invisible to any overflow check.
 * Measured 2026-09-18: at a 1000px panel the wide control set needed 807px of a
 * 774px group and the voice button was already off-screen at x = 581 against a
 * group starting at 614.
 *
 * The kebab used to render only when `showCollapsed`, which meant the surface
 * lost its overflow menu at exactly the width where the inline row started
 * overflowing. It now renders at every width; these tests pin that.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ChatSurfaceHeader, { type ChatSurfaceHeaderProps } from './ChatSurfaceHeader';

// The menu's Bible verse switch reads a server setting through react-query; its
// behaviour is VersesMenuRow.test.tsx's. Here it is a marker, so the header's
// tests need no query client.
vi.mock('../VersesMenuRow', () => ({ default: () => <div data-testid="verses-menu-row" /> }));
import { FULL_CHAT_CAPS } from '../../../lib/chat-surface-model';
import { installMatchMedia } from '../../../test-utils/chat-surface-fixtures';

// Opening the kebab runs DropdownMenu's entry spring, which asks
// `prefers-reduced-motion`; jsdom has no matchMedia at all.
beforeEach(() => installMatchMedia(false));
afterEach(cleanup);

const baseProps: ChatSurfaceHeaderProps = {
  caps: FULL_CHAT_CAPS,
  isMobile: false,
  showCollapsed: false,
  activeTab: 'chat',
  isConnected: true,
  ttsEnabled: false,
  ttsIsPlaying: false,
  ttsSpeaking: false,
  hasAssistantMessage: false,
  onOpenVoiceSettings: vi.fn(),
  onToggleVoiceEnabled: vi.fn(),
  autoPlayEnabled: false,
  deviceNamed: true,
  onToggleAutoPlay: vi.fn(),
  onStopMessage: vi.fn(),
  onPlayLastMessage: vi.fn(),
  chimeEnabled: false,
  onToggleChime: vi.fn(),
  backend: 'pi',
  onBackendChange: vi.fn(),
  chatModel: null,
  models: [],
  onChangeModel: vi.fn(),
  onNewSession: vi.fn(),
};

function renderHeader(over: Partial<ChatSurfaceHeaderProps> = {}) {
  return render(<ChatSurfaceHeader {...baseProps} {...over} />);
}

describe('ChatSurfaceHeader: the overflow kebab always exists', () => {
  it('renders the kebab in the COLLAPSED header', () => {
    renderHeader({ showCollapsed: true });
    expect(screen.getByLabelText('More options')).toBeTruthy();
  });

  it('renders the kebab in the WIDE header too', () => {
    renderHeader({ showCollapsed: false });
    expect(screen.getByLabelText('More options')).toBeTruthy();
  });

  it('gives overflowExtras a home at BOTH widths', () => {
    for (const showCollapsed of [true, false]) {
      cleanup();
      renderHeader({
        showCollapsed,
        overflowExtras: () => <button type="button">ring row</button>,
      });
      fireEvent.click(screen.getByLabelText('More options'));
      expect(
        screen.getByText('ring row'),
        `overflowExtras must be reachable with showCollapsed=${showCollapsed}`,
      ).toBeTruthy();
    }
  });

  it('still offers the wide-only inline controls when wide', () => {
    // The kebab is an ADDITION at this width, not a replacement: the inline row
    // keeps everything it had, so nothing regresses for a genuinely wide header.
    renderHeader({ showCollapsed: false });
    expect(screen.getByLabelText('Knowledge Graph: OFF (click to enable)')).toBeTruthy();
    expect(screen.getByLabelText('More options')).toBeTruthy();
  });
});

/**
 * On DESKTOP the chat panel draws its window controls on the open-chat tab
 * strip (ChatTabs `windowControls`), not here: this header spans a ~320px
 * column in a docked panel and could not fit them without clipping the kebab.
 * A phone's strip has no room either, so the header keeps its Close there.
 */
describe('ChatSurfaceHeader: window controls live on the tab strip on desktop', () => {
  it('draws no Close / Maximize / Dock / Float inline on desktop, at either width', () => {
    for (const showCollapsed of [true, false]) {
      renderHeader({ showCollapsed, panelMode: 'docked', onClose: vi.fn(), onToggleFullscreen: vi.fn(), onToggleMode: vi.fn() });
      expect(screen.queryByLabelText('Close panel'), `showCollapsed=${showCollapsed}`).toBeNull();
      expect(screen.queryByLabelText('Maximize panel'), `showCollapsed=${showCollapsed}`).toBeNull();
      expect(screen.queryByLabelText('Float panel'), `showCollapsed=${showCollapsed}`).toBeNull();
      cleanup();
    }
  });

  it('keeps Close on a phone', () => {
    const onClose = vi.fn();
    renderHeader({ isMobile: true, showCollapsed: true, onClose });
    fireEvent.click(screen.getByLabelText('Close panel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

/**
 * C3: on a compact screen the panel has ONE layout (the full-width sheet), so
 * the kebab offers no Fullscreen / Dock / Float -- they would do nothing
 * visible there, and Fullscreen used to squeeze a phone's panel to 150px.
 */
describe('ChatSurfaceHeader: no layout items in the kebab on a compact screen', () => {
  it('omits Fullscreen on a compact screen and keeps it on desktop', () => {
    renderHeader({ isMobile: true, showCollapsed: true, panelMode: 'docked', onToggleFullscreen: vi.fn() });
    fireEvent.click(screen.getByLabelText('More options'));
    expect(screen.queryByText('Fullscreen')).toBeNull();
    cleanup();

    renderHeader({ isMobile: false, showCollapsed: true, panelMode: 'docked', onToggleFullscreen: vi.fn() });
    fireEvent.click(screen.getByLabelText('More options'));
    expect(screen.getByText('Fullscreen')).toBeTruthy();
  });
});

/**
 * Speech on/off and auto-read sat at the bottom of the Voice settings panel --
 * two full screens down on a phone, where the collapsed header hides the
 * speaker button (owner, 2026-10-07). Both are now switches in the kebab, which
 * renders at every width, so they are one tap from the chat everywhere.
 */
describe('ChatSurfaceHeader: speech switches in the kebab', () => {
  function openKebab(over: Partial<ChatSurfaceHeaderProps> = {}) {
    renderHeader({ isMobile: true, showCollapsed: true, ...over });
    fireEvent.click(screen.getByLabelText('More options'));
  }

  it('shows both switches with their current state', () => {
    openKebab({ ttsEnabled: true, autoPlayEnabled: false });
    expect(screen.getByRole('switch', { name: 'Speech output (all devices)' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Speak replies on this device' }).getAttribute('aria-checked')).toBe('false');
  });

  it('toggles speech and leaves the menu open, so both can be set in one visit', () => {
    const onToggleVoiceEnabled = vi.fn();
    openKebab({ onToggleVoiceEnabled });
    fireEvent.click(screen.getByRole('switch', { name: 'Speech output (all devices)' }));
    expect(onToggleVoiceEnabled).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('switch', { name: 'Speak replies on this device' })).toBeTruthy();
  });

  it("toggles this device's switch while speech is on", () => {
    const onToggleAutoPlay = vi.fn();
    openKebab({ ttsEnabled: true, onToggleAutoPlay });
    fireEvent.click(screen.getByRole('switch', { name: 'Speak replies on this device' }));
    expect(onToggleAutoPlay).toHaveBeenCalledTimes(1);
  });

  it("disables this device's switch while speech is off, as the Voice settings panel does", () => {
    const onToggleAutoPlay = vi.fn();
    openKebab({ ttsEnabled: false, onToggleAutoPlay });
    const autoRead = screen.getByRole('switch', { name: 'Speak replies on this device' }) as HTMLButtonElement;
    expect(autoRead.disabled).toBe(true);
    fireEvent.click(autoRead);
    expect(onToggleAutoPlay).not.toHaveBeenCalled();
  });

  it('an unnamed browser shows it off, says to name the device first, and the tap still goes through (it opens the naming)', () => {
    const onToggleAutoPlay = vi.fn();
    openKebab({ ttsEnabled: true, autoPlayEnabled: false, deviceNamed: false, onToggleAutoPlay });
    const row = screen.getByRole('switch', { name: 'Speak replies on this device' });
    expect(row.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Name this device first')).toBeTruthy();
    fireEvent.click(row);
    expect(onToggleAutoPlay).toHaveBeenCalledTimes(1);
    // The menu CLOSES here: its full-screen backdrop sat above the naming
    // dialog and swallowed every click on it (found in the browser check).
    expect(screen.queryByRole('switch', { name: 'Speak replies on this device' })).toBeNull();
  });

  it('a named device keeps the menu open after the switch, like the speech switch', () => {
    openKebab({ ttsEnabled: true, deviceNamed: true });
    fireEvent.click(screen.getByRole('switch', { name: 'Speak replies on this device' }));
    expect(screen.getByRole('switch', { name: 'Speak replies on this device' })).toBeTruthy();
  });

  it('a named device does not show the naming note', () => {
    openKebab({ ttsEnabled: true, deviceNamed: true });
    expect(screen.queryByText('Name this device first')).toBeNull();
  });

  it('is absent on a surface without voice', () => {
    openKebab({ caps: { ...FULL_CHAT_CAPS, voice: false } });
    expect(screen.queryByRole('switch', { name: 'Speech output (all devices)' })).toBeNull();
  });
});

/**
 * A long chat name must never cost the kebab (2026-10-21). With no tab pair
 * the header draws the chat's title, which for an un-renamed agent chat is its
 * whole first message. The title kept its full text width and squeezed the
 * `overflow-hidden` action group -- kebab included -- to 0px on a phone, where
 * the kebab is the only way to Voice settings. jsdom has no layout, so this
 * pins the STRUCTURE that makes it impossible: the kebab sits outside the
 * clipping group in a slot that never shrinks, and the title is the zone that
 * gives way. The real-browser check is test/manual/touch-target-gate.mjs's
 * `clipped` column.
 */
describe('ChatSurfaceHeader: a long title cannot clip the kebab', () => {
  const longTitle = 'x'.repeat(200);

  it('keeps the kebab out of the overflow-hidden group, in a shrink-0 slot', () => {
    renderHeader({ caps: { ...FULL_CHAT_CAPS, tabs: false }, isMobile: true, showCollapsed: true, title: longTitle });
    const kebab = screen.getByLabelText('More options');
    expect(kebab.closest('.overflow-hidden'), 'kebab must not be inside a clipping group').toBeNull();
    expect(kebab.closest('.shrink-0'), 'kebab must sit in a non-shrinking slot').not.toBeNull();
  });

  it('lets the title zone give way, truncated, with the full name on hover', () => {
    renderHeader({ caps: { ...FULL_CHAT_CAPS, tabs: false }, isMobile: true, showCollapsed: true, title: longTitle });
    const titleSpan = screen.getByText(longTitle);
    expect(titleSpan.classList.contains('truncate')).toBe(true);
    expect(titleSpan.getAttribute('title')).toBe(longTitle);
    const zone = titleSpan.parentElement!.parentElement!;
    expect(zone.classList.contains('flex-1')).toBe(true);
    expect(zone.classList.contains('min-w-0')).toBe(true);
  });

  it('keeps the kebab out of the clipping group with tabs too, and hides it on the terminal tab', () => {
    renderHeader({ activeTab: 'chat' });
    expect(screen.getByLabelText('More options').closest('.overflow-hidden')).toBeNull();
    cleanup();
    renderHeader({ activeTab: 'terminal' });
    expect(screen.queryByLabelText('More options')).toBeNull();
  });
});

// Calm redesign: a surface whose composer carries the pickers drops them from
// the WIDE header; the kebab keeps them, so nothing becomes unreachable.
describe('ChatSurfaceHeader: pickersInComposer', () => {
  it('the wide header draws no inline backend or Fast, the kebab still does', () => {
    renderHeader({ showCollapsed: false, pickersInComposer: true, fastOverride: null, fastGlobal: false, onCycleFast: vi.fn() });
    expect(screen.queryByTitle(/Fast mode: Auto/)).toBeNull();
    expect(screen.queryByTitle('Pi backend (in-process)')).toBeNull();
    fireEvent.click(screen.getByLabelText('More options'));
    expect(screen.getByText('Fast mode')).toBeTruthy();
    expect(screen.getByText('Claude Code')).toBeTruthy();
  });

  it('without it the wide header keeps its inline pickers (the workspace lane)', () => {
    renderHeader({ showCollapsed: false, fastOverride: null, fastGlobal: false, onCycleFast: vi.fn() });
    expect(screen.getByTitle(/Fast mode: Auto/)).toBeTruthy();
    expect(screen.getByTitle('Pi backend (in-process)')).toBeTruthy();
  });

  it('the Chat / Terminal pair has no accent underline and no glow', () => {
    renderHeader();
    const chat = screen.getByRole('button', { name: 'Chat' });
    expect(chat.className).not.toContain('border-accent');
    expect(chat.innerHTML).not.toContain('box-shadow');
  });
});

// CHAT-04 / CHAT-24 (calm fixes, 2026-10-27).
describe('ChatSurfaceHeader: the kebab puts its own controls first', () => {
  it('overflowExtras (the chat view ring) comes AFTER Voice settings, not before it', () => {
    renderHeader({ overflowExtras: () => <button type="button">ring row</button> });
    fireEvent.click(screen.getByLabelText('More options'));
    const voice = screen.getByText('Voice settings');
    const ring = screen.getByText('ring row');
    expect(voice.compareDocumentPosition(ring) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says its states in sentence case', () => {
    renderHeader({ ttsEnabled: true, fastOverride: null, fastGlobal: true, onCycleFast: vi.fn() });
    fireEvent.click(screen.getByLabelText('More options'));
    const menu = screen.getByRole('menu');
    expect(menu.textContent).toContain('Auto (on)');
    expect(menu.textContent).not.toMatch(/\bON\b|\bOFF\b|AUTO/);
  });
});

// CHAT-03 (calm fixes, 2026-10-27) and calm D11: ONE header row on a phone
// AND in a docked or floating desktop panel. The chat's name is a button that
// opens Open chats (a sheet on a phone, a menu on desktop); the Chat | Terminal
// switch is only in full screen (`terminalSwitch`); ambient mode moves into the
// kebab on a phone.
describe('ChatSurfaceHeader: the one header row', () => {
  const caps = { ...FULL_CHAT_CAPS, ambient: true };

  it('a phone: the title opens the sheet, and there is no Chat / Terminal pair', () => {
    const onOpen = vi.fn();
    renderHeader({ caps, isMobile: true, showCollapsed: true, terminalSwitch: false, titleButton: { title: 'Plan the week', onOpen } });
    fireEvent.click(screen.getByRole('button', { name: 'Chats: Plan the week' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Terminal' })).toBeNull();
  });

  it('a phone: All chats (the navigator toggle) leads the title, one tap away', () => {
    const onToggleHistory = vi.fn();
    renderHeader({ caps, isMobile: true, showCollapsed: true, terminalSwitch: false, onToggleHistory, titleButton: { title: 'Plan the week', onOpen: vi.fn() } });
    const title = screen.getByRole('button', { name: 'Chats: Plan the week' });
    const chats = screen.getByRole('button', { name: 'Show chat history' });
    expect(chats.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(chats);
    expect(onToggleHistory).toHaveBeenCalledTimes(1);
  });

  it('a phone header with no title (the workspace lane) still draws no toggle, keeping its 360px fit', () => {
    renderHeader({ caps, isMobile: true, showCollapsed: true, onToggleHistory: vi.fn() });
    expect(screen.queryByRole('button', { name: /chat history/ })).toBeNull();
  });

  it('desktop: the title opens its menu, with Chats (the navigator toggle) before it', () => {
    renderHeader({
      caps, showCollapsed: true, terminalSwitch: false, onToggleHistory: vi.fn(),
      titleButton: { title: 'Plan the week', menu: () => <button type="button" role="menuitem">row</button> },
    });
    const title = screen.getByRole('button', { name: 'Chats: Plan the week' });
    const chats = screen.getByRole('button', { name: 'Show chat history' });
    expect(chats.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(title);
    expect(screen.getByRole('menu', { name: 'Open chats' })).toBeTruthy();
  });

  // Chat UX F (U1): the title says WHERE the chat is and WHICH harness runs it.
  for (const [label, over] of [
    ['desktop (menu)', { isMobile: false, titleButton: { title: 'Plan the week', identity: 'Anita - Pi', menu: () => null } }],
    ['a phone (sheet)', { isMobile: true, titleButton: { title: 'Plan the week', identity: 'Anita - Pi', onOpen: vi.fn() } }],
  ] as const) {
    it(`${label}: the identity line sits INSIDE the title trigger, muted, and describes it`, () => {
      renderHeader({ caps, showCollapsed: true, terminalSwitch: false, ...over });
      const title = screen.getByRole('button', { name: 'Chats: Plan the week' });
      const identity = title.querySelector('[data-chat-identity]') as HTMLElement;
      expect(identity?.textContent).toBe('Anita - Pi');
      expect(identity.className).toMatch(/\btruncate\b/);
      expect(identity.className).toMatch(/\btext-fg-muted\b/);
      expect(identity.className).toMatch(/\btext-cap\b/); // 12px: the house floor
      expect(document.getElementById(title.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Anita - Pi');
    });
  }

  it('the identity is a SECOND line under the title, each truncating on its own (no summed width)', () => {
    renderHeader({ caps, showCollapsed: true, terminalSwitch: false, titleButton: { title: 'A very long first message', identity: 'Anita - Pi', onOpen: vi.fn() } });
    const title = screen.getByRole('button', { name: 'Chats: A very long first message' });
    const titleText = title.querySelector('[data-chat-title]') as HTMLElement;
    const identity = title.querySelector('[data-chat-identity]') as HTMLElement;
    // Same column, title first: side by side they overflowed a 400px docked
    // header onto the ambient button (2026-10-29).
    expect(identity.parentElement).toBe(titleText.parentElement);
    expect(titleText.parentElement?.className).toMatch(/\bflex-col\b/);
    expect(titleText.parentElement?.className).toMatch(/\bmin-w-0\b/);
    expect(titleText.nextElementSibling).toBe(identity);
    for (const line of [titleText, identity]) {
      expect(line.className).toMatch(/\btruncate\b/);
      expect(line.className).toMatch(/\bmax-w-full\b/);
    }
  });

  it('no identity, no line and no description', () => {
    renderHeader({ caps, showCollapsed: true, terminalSwitch: false, titleButton: { title: 'Plan the week', onOpen: vi.fn() } });
    const title = screen.getByRole('button', { name: 'Chats: Plan the week' });
    expect(title.querySelector('[data-chat-identity]')).toBeNull();
    expect(title.getAttribute('aria-describedby')).toBeNull();
  });

  it('full screen keeps the Chat / Terminal switch beside the title', () => {
    renderHeader({ caps, terminalSwitch: true, titleButton: { title: 'Plan the week', menu: () => null } });
    expect(screen.getByRole('button', { name: 'Chats: Plan the week' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Terminal' })).toBeTruthy();
  });

  it('window controls end the row: Float, Full screen, Close', () => {
    const onClose = vi.fn();
    renderHeader({
      caps, showCollapsed: true, terminalSwitch: false,
      windowControls: { panelMode: 'docked', onToggleFullscreen: vi.fn(), onToggleMode: vi.fn(), onClose },
    });
    const names = ['Float panel', 'Maximize panel', 'Close panel'];
    const els = names.map((name) => screen.getByRole('button', { name }));
    expect(els[0].compareDocumentPosition(els[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText('More options').compareDocumentPosition(els[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(els[2]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('New chat is a pen named "New chat" when the surface asks for it', () => {
    const onNewSession = vi.fn();
    renderHeader({ caps, newChat: true, onNewSession });
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(onNewSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'New session' })).toBeNull();
  });

  it('Files: an inline button where asked (full screen), and a kebab row on desktop', () => {
    const onToggleFiles = vi.fn();
    renderHeader({ caps, showCollapsed: true, onToggleFiles, filesInline: true });
    fireEvent.click(screen.getByRole('button', { name: 'Show files' }));
    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Files/ }));
    expect(onToggleFiles).toHaveBeenCalledTimes(2);
  });

  it('Rename chat is the first kebab row when the surface can rename', () => {
    const onRenameChat = vi.fn();
    renderHeader({ caps, onRenameChat });
    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename chat' }));
    expect(onRenameChat).toHaveBeenCalledTimes(1);
  });

  it('ambient mode is a kebab row on a phone, inline on desktop', () => {
    const onOpenAmbient = vi.fn();
    renderHeader({ caps, isMobile: true, showCollapsed: true, onOpenAmbient, titleButton: { title: 'x', onOpen: vi.fn() } });
    expect(screen.queryByLabelText('Open ambient mode')).toBeNull();
    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByText('Ambient mode'));
    expect(onOpenAmbient).toHaveBeenCalledTimes(1);
    cleanup();
    renderHeader({ caps, onOpenAmbient });
    expect(screen.getByLabelText('Open ambient mode')).toBeTruthy();
  });
});

/** Owner request 2026-10-28: the panel's width presets live in the kebab. */
describe('ChatSurfaceHeader: Width presets in the kebab', () => {
  const thirds = [1 / 3, 1 / 2, 2 / 3] as const;
  const openKebab = () => fireEvent.click(screen.getByRole('button', { name: 'More options' }));

  it('docked desktop: 1/3, 1/2, 2/3, the current one pressed; a pick reports it and closes the menu', () => {
    const onPick = vi.fn();
    renderHeader({ panelMode: 'docked', widthPresets: { active: thirds[1], onPick } });
    openKebab();
    const group = screen.getByRole('group', { name: 'Panel width' });
    const buttons = ['1/3', '1/2', '2/3'].map(l => screen.getByRole('menuitem', { name: `Panel width ${l}` }));
    expect(group.contains(buttons[0])).toBe(true);
    expect(buttons.map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    fireEvent.click(buttons[2]);
    expect(onPick).toHaveBeenCalledWith(thirds[2]);
    expect(screen.queryByRole('group', { name: 'Panel width' })).toBeNull();
  });

  it('absent in full screen and on a phone, where the panel has no width to pick', () => {
    for (const over of [{ panelMode: 'fullscreen' as const }, { panelMode: 'docked' as const, isMobile: true, showCollapsed: true }]) {
      renderHeader({ ...over, widthPresets: { active: null, onPick: vi.fn() } });
      openKebab();
      expect(screen.queryByRole('group', { name: 'Panel width' })).toBeNull();
      cleanup();
    }
  });
});

/**
 * Stop is ONE tap while speech plays, at every width (2026-10-29). A collapsed
 * header (a phone, a narrow panel) kept it only in the kebab: two taps, while
 * the reply was talking over you.
 */
describe('ChatSurfaceHeader: stopping speech', () => {
  it('collapsed and speaking: an inline Stop that calls onStopMessage', () => {
    const onStopMessage = vi.fn();
    renderHeader({ showCollapsed: true, ttsEnabled: true, ttsSpeaking: true, ttsIsPlaying: true, onStopMessage });
    fireEvent.click(screen.getByLabelText('Stop TTS playback'));
    expect(onStopMessage).toHaveBeenCalledTimes(1);
  });

  it('collapsed and quiet: no inline speech key', () => {
    renderHeader({ showCollapsed: true, ttsEnabled: true, ttsSpeaking: false, hasAssistantMessage: true });
    expect(screen.queryByLabelText('Stop TTS playback')).toBeNull();
    expect(screen.queryByLabelText('Play last response')).toBeNull();
  });

  it('wide: Play and Stop are ONE button in one place, so it does not jump when speech starts', () => {
    // Play used to sit inline among the voice controls and vanish while Stop
    // appeared beside the kebab: the key the owner had just pressed moved away
    // from the pointer, and the inline row shifted by a button (2026-10-30).
    const props = { ttsEnabled: true, hasAssistantMessage: true, onStopMessage: vi.fn(), onPlayLastMessage: vi.fn() };
    const { rerender } = renderHeader({ ...props, ttsSpeaking: false });
    const play = screen.getByLabelText('Play last response');
    rerender(<ChatSurfaceHeader {...baseProps} {...props} ttsSpeaking ttsIsPlaying />);
    expect(screen.getByLabelText('Stop TTS playback')).toBe(play);
    expect(screen.queryByLabelText('Play last response')).toBeNull();
  });

  it('wide: speaking but not yet sounding (synthesis) is still Stop, not Play', () => {
    const onStopMessage = vi.fn();
    renderHeader({ ttsEnabled: true, ttsSpeaking: true, ttsIsPlaying: false, onStopMessage });
    fireEvent.click(screen.getByLabelText('Stop TTS playback'));
    expect(onStopMessage).toHaveBeenCalledTimes(1);
  });
});

describe('ChatSurfaceHeader swipe (2026-11-09)', () => {
  // The browser must leave a sideways finger move to the page, or it cancels the
  // pointer stream and the swipe never fires (chat-nav-gestures-walk).
  it('with onSwipe the header carries touch-pan-y; without it, it does not', () => {
    const { container, unmount } = renderHeader({ onSwipe: () => {} });
    expect(container.querySelector('[data-chat-header]')!.className.split(/\s+/)).toContain('touch-pan-y');
    unmount();
    const plain = renderHeader();
    expect(plain.container.querySelector('[data-chat-header]')!.className.split(/\s+/)).not.toContain('touch-pan-y');
  });
});
