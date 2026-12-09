// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import NewRoomDialog from './NewRoomDialog';

afterEach(() => cleanup());

const AGENTS = [
  { slug: 'money', label: 'money', role: 'Money steward' },
  { slug: 'ministry', label: 'ministry', role: 'Church work' },
  { slug: 'writer', label: 'writer', role: 'Writing' },
];

function setup(over: Partial<React.ComponentProps<typeof NewRoomDialog>> = {}) {
  const onCreate = vi.fn();
  const onClose = vi.fn();
  render(<NewRoomDialog agents={AGENTS} onCreate={onCreate} onClose={onClose} {...over} />);
  return { onCreate, onClose };
}

describe('NewRoomDialog', () => {
  it('cannot be created without a title and at least one participant', () => {
    setup();
    const create = screen.getByRole('button', { name: 'Open room' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Budget?' } });
    expect(create.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'money' }));
    expect(create.disabled).toBe(false);
  });

  it('submits title, participants multi-select, owner and mode', () => {
    const { onCreate } = setup();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '  Budget?  ' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'money' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'writer' }));
    fireEvent.change(screen.getByLabelText('Owner'), { target: { value: 'money' } });
    fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'deliberate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open room' }));
    expect(onCreate).toHaveBeenCalledWith({ title: 'Budget?', owner: 'money', participants: ['money', 'writer'], mode: 'deliberate' });
  });

  it('defaults: owner is you, mode is normal', () => {
    const { onCreate } = setup();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'T' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'ministry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open room' }));
    expect(onCreate).toHaveBeenCalledWith({ title: 'T', owner: 'owner', participants: ['ministry'], mode: 'normal' });
  });

  it('an agent owner is seated for you: its checkbox is checked and locked', () => {
    setup();
    fireEvent.change(screen.getByLabelText('Owner'), { target: { value: 'writer' } });
    const box = screen.getByRole('checkbox', { name: 'writer' }) as HTMLButtonElement;
    expect(box.getAttribute('aria-checked')).toBe('true');
    expect(box.disabled).toBe(true);
  });

  it('shows the refusal and closes on Cancel and on Escape', () => {
    const { onClose } = setup({ error: 'No such agent: ghost' });
    expect(screen.getByRole('alert').textContent).toContain('No such agent: ghost');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('says so when there are no agents to seat', () => {
    setup({ agents: [] });
    expect(screen.getByText('No agents yet')).toBeTruthy();
  });
});
