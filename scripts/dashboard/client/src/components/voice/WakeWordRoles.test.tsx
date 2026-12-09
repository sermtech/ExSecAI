// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import WakeWordRoles from './WakeWordRoles';
import type { WakeHeadInfo } from '../../lib/api/voice';
import { MAIN_CHAT_WORKSPACE_ID } from '../../lib/voiceRouting';

afterEach(cleanup);

const HEADS: WakeHeadInfo[] = [
  { id: 'hey_jarvis', phrase: 'hey jarvis', names: ['jarvis'], url: '/m/hey_jarvis.onnx', builtIn: true },
  { id: 'hey_phoenix', phrase: 'hey phoenix', names: ['phoenix'], url: '/m/hey_phoenix.onnx' },
];
const AGENTS = [
  { phrase: 'butler', workspaceId: 'ws-butler' },
  { phrase: 'butler again', workspaceId: 'ws-butler' },
  { phrase: 'dictate', action: 'dictate' as const },
  { phrase: 'main', workspaceId: MAIN_CHAT_WORKSPACE_ID },
  { phrase: 'ops', workspaceId: 'ws-ops', action: 'route' as const },
];

function setup(over: Partial<React.ComponentProps<typeof WakeWordRoles>> = {}) {
  const onSave = vi.fn(async () => {});
  const props = {
    heads: HEADS, error: null, onRetry: vi.fn(), agents: AGENTS,
    words: { hey_jarvis: 'general' as const }, onSave, ...over,
  };
  render(<WakeWordRoles {...props} />);
  return { onSave, props };
}

describe('WakeWordRoles', () => {
  it('renders one row per installed head with its phrase and stored role', () => {
    setup({ words: { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-ops' } } });
    expect(screen.getAllByRole('combobox')).toHaveLength(2);
    expect((screen.getByLabelText('Role for hey jarvis') as HTMLSelectElement).value).toBe('general');
    expect((screen.getByLabelText('Role for hey phoenix') as HTMLSelectElement).value).toBe('ws:ws-ops');
  });

  it('lists General, Off, Main chat and one entry per distinct route row', () => {
    setup();
    const sel = screen.getByLabelText('Role for hey phoenix');
    const labels = within(sel).getAllByRole('option').map((o) => o.textContent);
    expect(labels).toEqual(['General', 'Off', 'Main chat', 'Chief', 'butler', 'ops']);
  });

  it('a word bound to the manager reads Manager', () => {
    setup({ words: { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'manager' } } });
    expect((screen.getByLabelText('Role for hey phoenix') as HTMLSelectElement).value).toBe('manager');
    const labels = within(screen.getByLabelText('Role for hey phoenix')).getAllByRole('option').map((o) => o.textContent);
    expect(labels.some((l) => l?.includes('not in the roster'))).toBe(false);
  });

  it('an absent word reads Off', () => {
    setup();
    expect((screen.getByLabelText('Role for hey phoenix') as HTMLSelectElement).value).toBe('off');
  });

  it('saves only the changed key: Off sends null, General sends general, a target sends its workspace', async () => {
    const { onSave } = setup({ words: { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-ops' } } });
    fireEvent.change(screen.getByLabelText('Role for hey phoenix'), { target: { value: 'off' } });
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith('hey_phoenix', null));
    fireEvent.change(screen.getByLabelText('Role for hey phoenix'), { target: { value: 'general' } });
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith('hey_phoenix', 'general'));
    fireEvent.change(screen.getByLabelText('Role for hey phoenix'), { target: { value: 'ws:ws-butler' } });
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith('hey_phoenix', { workspaceId: 'ws-butler' }));
    fireEvent.change(screen.getByLabelText('Role for hey phoenix'), { target: { value: 'main' } });
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith('hey_phoenix', { workspaceId: MAIN_CHAT_WORKSPACE_ID }));
    fireEvent.change(screen.getByLabelText('Role for hey phoenix'), { target: { value: 'manager' } });
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith('hey_phoenix', { workspaceId: 'manager' }));
    expect(onSave).toHaveBeenCalledTimes(5);
  });

  it('shows the server refusal next to the row and keeps the stored value', async () => {
    const onSave = vi.fn(async () => { throw new Error('Leave at least one General word'); });
    setup({ onSave });
    fireEvent.change(screen.getByLabelText('Role for hey jarvis'), { target: { value: 'off' } });
    expect((await screen.findByRole('alert')).textContent).toContain('Leave at least one General word');
    expect((screen.getByLabelText('Role for hey jarvis') as HTMLSelectElement).value).toBe('general');
  });

  it('clears a row error on the next successful save', async () => {
    const onSave = vi.fn()
      .mockRejectedValueOnce(new Error('nope'))
      .mockResolvedValueOnce(undefined);
    setup({ onSave });
    const sel = screen.getByLabelText('Role for hey phoenix');
    fireEvent.change(sel, { target: { value: 'general' } });
    await screen.findByRole('alert');
    fireEvent.change(sel, { target: { value: 'general' } });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('shows a loading state, never a guessed list', () => {
    setup({ heads: null });
    expect(screen.getByText(/loading/i)).toBeTruthy();
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });

  it('shows a load error with a retry', () => {
    const { props } = setup({ heads: null, error: 'boom' });
    expect(screen.getByText(/boom/)).toBeTruthy();
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(props.onRetry).toHaveBeenCalled();
  });

  it('keeps a stored workspace that is no longer in the roster selectable', () => {
    setup({ words: { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'ws-gone' } } });
    expect((screen.getByLabelText('Role for hey phoenix') as HTMLSelectElement).value).toBe('ws:ws-gone');
  });

  it('explains General versus a target', () => {
    setup();
    expect(screen.getByText(/General: wake, then say where/)).toBeTruthy();
  });
});
