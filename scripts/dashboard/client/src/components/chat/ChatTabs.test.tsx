// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ChatTabs, { type ChatTabView } from './ChatTabs';

// jsdom implements no scrollIntoView; ChatTabs scrolls the active tab into view.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};

afterEach(() => cleanup());

const tabs: ChatTabView[] = [
  { key: 'main', title: 'General', projectId: 'general', harness: 'pi', state: 'idle', closable: false },
];

// A phone draws no strip: its tabs are ChatTabsSheet (ChatTabsSheet.test.tsx),
// opened from the header's title (CHAT-03, 2026-10-27).

/**
 * The panel's window controls live on this strip on DESKTOP (2026-09-27): the
 * chat header below it spans a ~320px column in a docked panel and had no room
 * left for them, so Restore went missing in fullscreen below ~1534px windows.
 */
describe('ChatTabs window controls (desktop)', () => {
  const controls = (panelMode: 'docked' | 'floating' | 'fullscreen') => ({
    panelMode,
    onToggleFullscreen: vi.fn(),
    onToggleMode: vi.fn(),
    onClose: vi.fn(),
  });
  const renderWith = (wc: ReturnType<typeof controls>) => render(
    <ChatTabs tabs={tabs} activeKey="main" onActivate={vi.fn()} onClose={vi.fn()} windowControls={wc} />,
  );

  it('docked: Maximize, Float and Close, each calling its handler', () => {
    const wc = controls('docked');
    renderWith(wc);
    fireEvent.click(screen.getByRole('button', { name: 'Maximize panel' }));
    expect(wc.onToggleFullscreen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Float panel' }));
    expect(wc.onToggleMode).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(wc.onClose).toHaveBeenCalledTimes(1);
  });

  it('floating: offers Dock instead of Float', () => {
    renderWith(controls('floating'));
    expect(screen.getByRole('button', { name: 'Dock panel' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Float panel' })).toBeNull();
  });

  it('fullscreen: Restore is ALWAYS on the strip, and there is no Dock/Float', () => {
    renderWith(controls('fullscreen'));
    expect(screen.getByRole('button', { name: 'Restore panel' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Maximize panel' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Dock|Float) panel$/ })).toBeNull();
  });
});

describe('ChatTabs labels', () => {
  it('an agent tab names its project before the title, so tabs from two projects are distinguishable', () => {
    const two: ChatTabView[] = [
      ...tabs,
      { key: 'agent:w1/a', title: 'Plan', project: 'exsecai', projectId: 'w1', harness: 'pi', state: 'idle', closable: true },
      { key: 'agent:w2/b', title: 'Plan', project: 'butler', projectId: 'w2', harness: 'pi', state: 'idle', closable: true },
    ];
    render(<ChatTabs tabs={two} activeKey="main" onActivate={vi.fn()} onClose={vi.fn()} />);
    const [, first, second] = screen.getAllByRole('tab');
    expect(first.textContent).toContain('exsecai / Plan');
    expect(second.textContent).toContain('butler / Plan');
    expect(first.getAttribute('title')).toBe('exsecai / Plan (Alt 2)');
    // The main tab has no project prefix.
    expect(screen.getAllByRole('tab')[0].textContent).not.toContain(' / ');
  });
});

// Selecting a chat anywhere (the left pane included) brings its TAB into view in
// a strip that has scrolled sideways.
describe('ChatTabs keeps the active tab in view', () => {
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  });
  afterEach(() => { Element.prototype.scrollIntoView = original; });

  const many: ChatTabView[] = [
    { key: 'main', title: 'General', projectId: 'general', harness: 'pi', state: 'idle', closable: false },
    { key: 'agent:w/a', title: 'Alpha', projectId: 'w', harness: 'pi', state: 'idle', closable: true },
    { key: 'agent:w/b', title: 'Beta', projectId: 'w', harness: 'pi', state: 'idle', closable: true },
  ];

  it('scrolls the newly active tab into view when activeKey changes', () => {
    const { rerender } = render(<ChatTabs tabs={many} activeKey="main" onActivate={vi.fn()} onClose={vi.fn()} />);
    scrolled.length = 0;
    rerender(<ChatTabs tabs={many} activeKey="agent:w/b" onActivate={vi.fn()} onClose={vi.fn()} />);
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0].getAttribute('aria-selected')).toBe('true');
    expect(scrolled[0].textContent).toContain('Beta');
  });

  // CHAT-16: a panel opened on a far-right tab showed other tabs -- the strip
  // only followed activeKey, and the panel opening or the tab list arriving
  // later changed neither.
  it('scrolls the active tab into view again when the strip comes back into sight', () => {
    const { rerender } = render(<ChatTabs tabs={many} activeKey="agent:w/b" visible={false} onActivate={vi.fn()} onClose={vi.fn()} />);
    expect(scrolled).toHaveLength(0);
    rerender(<ChatTabs tabs={many} activeKey="agent:w/b" visible onActivate={vi.fn()} onClose={vi.fn()} />);
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0].textContent).toContain('Beta');
  });

  it('and when the tab list changes under the same active key (a restored set, a late title)', () => {
    const { rerender } = render(<ChatTabs tabs={many.slice(0, 1)} activeKey="main" onActivate={vi.fn()} onClose={vi.fn()} />);
    scrolled.length = 0;
    rerender(<ChatTabs tabs={many} activeKey="main" onActivate={vi.fn()} onClose={vi.fn()} />);
    expect(scrolled).toHaveLength(1);
  });
});

// Owner 2026-11-09: the voice number comes AFTER the tab's title, not before it.
describe('ChatTabs: the voice number badge', () => {
  it('follows the title', () => {
    const numbered: ChatTabView[] = [{ ...tabs[0], key: 'general:g2', title: 'Evening', voiceNumber: 2 }];
    render(<ChatTabs tabs={numbered} activeKey="general:g2" onActivate={vi.fn()} onClose={vi.fn()} />);
    const badge = screen.getByRole('img', { name: 'Voice: chat 2' });
    const title = screen.getByText('Evening');
    expect(title.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
