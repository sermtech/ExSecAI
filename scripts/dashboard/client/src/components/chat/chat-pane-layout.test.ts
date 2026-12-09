import { describe, it, expect } from 'vitest';
import { paneLayout, CHAT_MIN_WIDTH, type PaneLayoutInput } from './chat-pane-layout';

const base: PaneLayoutInput = {
  panelWidth: 1440, leftOpen: false, rightOpen: false, leftWidth: 284, rightWidth: 272, isMobile: false, windowMode: false,
};
const layout = (over: Partial<PaneLayoutInput>) => paneLayout({ ...base, ...over });

describe('paneLayout (no side rails since calm D11)', () => {
  it('closed panes take no width: the chat gets the whole panel', () => {
    expect(layout({})).toEqual({ left: 'closed', right: 'closed', centerWidth: 1440 });
  });

  it('a wide full-screen panel pushes both open panes (columns)', () => {
    const l = layout({ leftOpen: true, rightOpen: true });
    expect(l.left).toBe('push');
    expect(l.right).toBe('push');
    expect(l.centerWidth).toBe(1440 - 284 - 272);
  });

  it('never pushes the chat below the minimum', () => {
    const l = layout({ panelWidth: 520, leftOpen: true });
    expect(l.left).toBe('overlay');
    expect(l.centerWidth).toBe(520);
  });

  it('the exact boundary still pushes', () => {
    const panelWidth = CHAT_MIN_WIDTH + 284;
    expect(layout({ panelWidth, leftOpen: true }).left).toBe('push');
    expect(layout({ panelWidth: panelWidth - 1, leftOpen: true }).left).toBe('overlay');
  });

  it('when both do not fit, the navigator keeps pushing and the right pane overlays', () => {
    const l = layout({ panelWidth: 800, leftOpen: true, rightOpen: true });
    expect(l).toEqual({ left: 'push', right: 'overlay', centerWidth: 800 - 284 });
  });

  it('docked or floating (windowMode): the navigator sits BESIDE the chat when both fit, the explorer stays over it', () => {
    const l = layout({ panelWidth: 1400, windowMode: true, leftOpen: true, rightOpen: true });
    expect(l).toEqual({ left: 'push', right: 'overlay', centerWidth: 1400 - 284 });
  });

  it('docked or floating (windowMode): the navigator opens OVER a panel too narrow for it plus the chat', () => {
    const fit = CHAT_MIN_WIDTH + 284;
    expect(layout({ panelWidth: fit, windowMode: true, leftOpen: true }).left).toBe('push');
    expect(layout({ panelWidth: fit - 1, windowMode: true, leftOpen: true })).toEqual({ left: 'overlay', right: 'closed', centerWidth: fit - 1 });
  });

  it('docked or floating (windowMode): the explorer alone is always OVER the chat, however wide', () => {
    expect(layout({ panelWidth: 1400, windowMode: true, rightOpen: true })).toEqual({ left: 'closed', right: 'overlay', centerWidth: 1400 });
  });

  it('on a phone an open pane is always an overlay', () => {
    const l = layout({ panelWidth: 2000, isMobile: true, leftOpen: true });
    expect(l.left).toBe('overlay');
    expect(l.right).toBe('closed');
  });
});
