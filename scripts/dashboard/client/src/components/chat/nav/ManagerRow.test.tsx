// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ManagerRow from './ManagerRow';
import type { NavChat } from './types';

afterEach(() => cleanup());

const gm: NavChat = {
  key: 'general:gm', projectId: 'general', chatId: 'gm', title: 'Fleet check', harness: 'pi',
  state: 'running', startedAt: 0, lastAction: 'reading', agent: 'general-manager', updatedAt: 0,
};

describe('ManagerRow', () => {
  it('names the General Manager, shows its state and last activity, and a click calls the handler', () => {
    const onAsk = vi.fn();
    render(<ManagerRow manager={{ ...gm, state: 'idle', updatedAt: 0 }} now={5 * 60_000} selected={false} onAskManager={onAsk} />);
    const button = screen.getByRole('button', { name: 'Chief' });
    expect(button.textContent).toContain('Chief');
    expect(button.textContent).toContain('5m');
    fireEvent.click(button);
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  it('says what the GM is doing while it runs', () => {
    render(<ManagerRow manager={gm} now={1000} selected={false} onAskManager={vi.fn()} />);
    expect(screen.getByTestId('manager-row').textContent).toContain('running');
  });

  it('with no GM it reads "Start General Manager" and the same click makes one', () => {
    const onAsk = vi.fn();
    render(<ManagerRow manager={null} now={0} selected={false} onAskManager={onAsk} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Chief' }));
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Chief' })).toBeNull();
  });

  it('keeps the name exactly "General Manager" and exposes state, age and last action as its description', () => {
    render(<ManagerRow manager={{ ...gm, state: 'unread', lastAction: null, updatedAt: 0 }} now={5 * 60_000} selected={false} onAskManager={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Chief' });
    expect(button.getAttribute('aria-describedby')).toBeTruthy();
    const desc = button.getAttribute('aria-describedby') as string;
    expect(document.getElementById(desc)?.textContent).toMatch(/unread/);
    expect(document.getElementById(desc)?.textContent).toMatch(/5m/);
  });

  it('describes a running GM with its last action', () => {
    render(<ManagerRow manager={gm} now={1000} selected={false} onAskManager={vi.fn()} />);
    const desc = screen.getByRole('button', { name: 'Chief' }).getAttribute('aria-describedby') as string;
    expect(document.getElementById(desc)?.textContent).toMatch(/running.*reading/);
  });

  it('is a real 44px target on touch and claims no dense-row exemption', () => {
    render(<ManagerRow manager={gm} now={0} selected={false} onAskManager={vi.fn()} onMenu={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Chief' });
    expect(button.className).toContain('coarse:min-h-11');
    expect(document.querySelector('[data-touch-dense]')).toBeNull();
    expect(screen.getByRole('button', { name: 'More options for Chief' }).className).toContain('coarse:min-h-11');
  });

  it('lays the menu button beside the main button, not over it', () => {
    render(<ManagerRow manager={gm} now={0} selected={false} onAskManager={vi.fn()} onMenu={vi.fn()} />);
    const main = screen.getByRole('button', { name: 'Chief' });
    const menu = screen.getByRole('button', { name: 'More options for Chief' });
    expect(main.contains(menu)).toBe(false);
    expect(menu.parentElement).toBe(main.parentElement);
    expect(main.parentElement?.className).toContain('flex');
    expect(main.className).toContain('flex-1');
    expect(menu.className).toContain('shrink-0');
    expect(main.className.split(' ')).not.toContain('w-full');
    expect(menu.className.split(' ')).not.toContain('absolute');
  });

  it('has the chat row menu for the GM chat, and none when no GM exists', () => {
    const onMenu = vi.fn();
    const { rerender } = render(<ManagerRow manager={gm} now={0} selected={false} onAskManager={vi.fn()} onMenu={onMenu} />);
    fireEvent.click(screen.getByRole('button', { name: 'More options for Chief' }));
    expect(onMenu).toHaveBeenCalledWith(gm, expect.anything());
    rerender(<ManagerRow manager={null} now={0} selected={false} onAskManager={vi.fn()} onMenu={onMenu} />);
    expect(screen.queryByRole('button', { name: /More options/ })).toBeNull();
  });

  it('Ctrl-click opens the GM chat beside (onSelect toSide) instead of asking', () => {
    const onAsk = vi.fn();
    const onSelect = vi.fn();
    render(<ManagerRow manager={gm} now={0} selected={false} onAskManager={onAsk} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chief' }), { ctrlKey: true });
    expect(onSelect).toHaveBeenCalledWith(gm, { toSide: true });
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('in select mode it is a checkbox that toggles through onSelect', () => {
    const onSelect = vi.fn();
    render(<ManagerRow manager={gm} now={0} selected={false} onAskManager={vi.fn()} onSelect={onSelect} checked={false} />);
    const box = screen.getByRole('checkbox', { name: 'Chief' });
    fireEvent.click(box);
    expect(onSelect).toHaveBeenCalledWith(gm);
  });

  it('marks the row current when the GM chat is on screen', () => {
    render(<ManagerRow manager={gm} now={0} selected onAskManager={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Chief' }).getAttribute('aria-current')).toBe('true');
  });
});
