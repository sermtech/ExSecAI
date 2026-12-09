// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import RoomView from './RoomView';
import type { Room } from '../../lib/types';

afterEach(() => cleanup());

const ROOM: Room = {
  slug: 'budget', title: 'Is the budget safe?', owner: 'money', participants: ['money', 'ministry'],
  mode: 'normal', status: 'open', opened: '2026-11-18', outcome: null,
  agents: { money: { name: 'Money', color: '#ff0000' }, ministry: { name: 'Ministry', color: null } },
  messages: [
    { at: '2026-11-18T09:00:00.000Z', from: 'owner', text: 'Hello @money' },
    { at: '2026-11-18T09:00:05.000Z', from: 'money', text: 'It is fine.' },
    { at: '2026-11-18T09:00:06.000Z', from: 'system', text: '@ministry could not answer: rate limit' },
  ],
};

function setup(room: Room = ROOM, over: Partial<React.ComponentProps<typeof RoomView>> = {}) {
  const handlers = { onPost: vi.fn(), onDeliberate: vi.fn(), onCloseRoom: vi.fn(), onBack: vi.fn() };
  render(<RoomView room={room} {...handlers} {...over} />);
  return handlers;
}

describe('RoomView', () => {
  it('shows each message with its author: You, the agent name in its colour, a muted note for the system', () => {
    setup();
    expect(screen.getByText('You')).toBeTruthy();
    const name = screen.getByText('Money', { selector: '[data-author]' });
    expect((name as HTMLElement).style.color).toBe('rgb(255, 0, 0)');
    expect(screen.getByText('It is fine.')).toBeTruthy();
    expect(screen.getByText('@ministry could not answer: rate limit').closest('[data-from="system"]')).toBeTruthy();
  });

  it('names the room, its owner, the seats and the mode', () => {
    setup();
    expect(screen.getByRole('heading', { name: 'Is the budget safe?' })).toBeTruthy();
    expect(screen.getByTestId('room-meta').textContent).toContain('Owner: Money');
    expect(screen.getByTestId('room-meta').textContent).toContain('Money, Ministry');
    expect(screen.getByTestId('room-meta').textContent).toContain('normal');
  });

  it('sends the composer text on Send and clears it', () => {
    const { onPost } = setup();
    const box = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'What now?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onPost).toHaveBeenCalledWith('What now?');
    expect(box.value).toBe('');
  });

  it('autocompletes @ against the seated participants only, and inserts the slug', () => {
    const { onPost } = setup();
    const box = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'hi @m' } });
    box.setSelectionRange(5, 5);
    fireEvent.select(box);
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('data-slug'))).toEqual(['money', 'ministry']);
    fireEvent.change(box, { target: { value: 'hi @mon' } });
    box.setSelectionRange(7, 7);
    fireEvent.select(box);
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('data-slug'))).toEqual(['money']);
    fireEvent.mouseDown(screen.getByRole('option', { name: /Money/ }));
    expect(box.value).toBe('hi @money ');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onPost).toHaveBeenCalledWith('hi @money');
  });

  it('offers nobody for an @ that matches no seated agent', () => {
    setup();
    const box = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '@chi' } });
    box.setSelectionRange(4, 4);
    fireEvent.select(box);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('Enter picks the highlighted suggestion instead of sending; Escape dismisses the list', () => {
    const { onPost } = setup();
    const box = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '@m' } });
    box.setSelectionRange(2, 2);
    fireEvent.select(box);
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box.value).toBe('@ministry ');
    expect(onPost).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: '@m' } });
    box.setSelectionRange(2, 2);
    fireEvent.select(box);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('normal mode: Close, no Deliberate; deliberate mode: both', () => {
    setup();
    expect(screen.getByRole('button', { name: /Close room/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deliberate' })).toBeNull();
    cleanup();
    const { onDeliberate } = setup({ ...ROOM, mode: 'deliberate' });
    fireEvent.click(screen.getByRole('button', { name: 'Deliberate' }));
    expect(onDeliberate).toHaveBeenCalledTimes(1);
  });

  it('closes an agent-owned room with no text (the owner agent writes it)', () => {
    const { onCloseRoom } = setup();
    fireEvent.click(screen.getByRole('button', { name: /Close room/ }));
    expect(onCloseRoom).toHaveBeenCalledWith(undefined);
  });

  it('a room you own asks for your outcome text before closing', () => {
    const { onCloseRoom } = setup({ ...ROOM, owner: 'owner' });
    fireEvent.click(screen.getByRole('button', { name: /Close room/ }));
    expect(onCloseRoom).not.toHaveBeenCalled();
    const confirm = screen.getByRole('button', { name: 'Close with this outcome' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your outcome' }), { target: { value: 'We keep it.' } });
    fireEvent.click(confirm);
    expect(onCloseRoom).toHaveBeenCalledWith('We keep it.');
  });

  it('a closed room shows its outcome and no composer or buttons', () => {
    setup({ ...ROOM, status: 'closed', outcome: '## The call\nKeep it.\n' });
    expect(screen.getByTestId('room-outcome').textContent).toContain('Keep it.');
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Close room/ })).toBeNull();
  });

  it('renders the outcome as markdown: a heading and a list, no literal hashes', () => {
    setup({ ...ROOM, status: 'closed', outcome: '## The call\n\nShip it.\n\n- one\n- two' });
    const box = screen.getByTestId('room-outcome');
    expect(within(box).getByRole('heading', { name: 'The call' })).toBeTruthy();
    expect(within(box).getAllByRole('listitem')).toHaveLength(2);
    expect(box.textContent).not.toContain('## ');
  });

  it('renders an agent message as markdown under its speaker label; yours and the system note stay as typed', () => {
    setup({
      ...ROOM,
      messages: [
        { at: '2026-11-18T09:00:00.000Z', from: 'owner', text: '**not bold**\nsecond line' },
        { at: '2026-11-18T09:00:05.000Z', from: 'money', text: '## Verdict\n\nKeep **it**.\n\n- one\n- two\n' },
        { at: '2026-11-18T09:00:06.000Z', from: 'system', text: '@ministry could not answer: rate_limit_error' },
      ],
    });
    const log = screen.getByRole('log', { name: 'Room messages' });
    const agent = screen.getByText('Money', { selector: '[data-author]' }).parentElement as HTMLElement;
    expect(within(agent).getByRole('heading', { name: 'Verdict' })).toBeTruthy();
    expect(within(agent).getAllByRole('listitem')).toHaveLength(2);
    expect(within(agent).getByText('it').tagName).toBe('STRONG');
    expect(agent.textContent).not.toContain('## ');
    expect(agent.textContent).not.toContain('**');
    // the label is still the first thing in the bubble, in the agent's colour
    expect((agent.firstElementChild as HTMLElement).hasAttribute('data-author')).toBe(true);
    expect(agent.className).toContain('bg-surface');
    // the owner typed text, not markdown: stars and the line break are kept
    const mine = screen.getByText('You').parentElement as HTMLElement;
    expect(mine.textContent).toContain('**not bold**\nsecond line');
    expect(within(mine).queryByRole('heading')).toBeNull();
    // the app's own note is plain too (an underscore in an error code is not emphasis)
    const note = log.querySelector('[data-from="system"]') as HTMLElement;
    expect(note.textContent).toBe('@ministry could not answer: rate_limit_error');
    expect(log.querySelectorAll('h2')).toHaveLength(1);
  });

  it('shows a refused post under the composer', () => {
    setup(ROOM, { postError: '@chief is not in this room' });
    expect(screen.getByRole('alert').textContent).toContain('@chief is not in this room');
  });

  it('Back calls onBack; every button keeps the finger target class', () => {
    const { onBack } = setup({ ...ROOM, mode: 'deliberate' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
    for (const b of screen.getAllByRole('button')) expect(b.className).toMatch(/coarse:min-h-11/);
  });
});
