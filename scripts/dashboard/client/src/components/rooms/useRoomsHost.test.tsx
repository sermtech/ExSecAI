// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { useRoomsHost } from './useRoomsHost';
import { ApiError } from '../../lib/api/base';
import type { Room, RoomSummary } from '../../lib/types';

afterEach(() => cleanup());

const SUMMARY: RoomSummary = {
  slug: 'budget', title: 'Is the budget safe?', owner: 'money', participants: ['money'],
  mode: 'normal', status: 'open', opened: '2026-11-18',
};
const ROOM: Room = { ...SUMMARY, messages: [], outcome: null, agents: { money: { name: 'Money', color: null } } };

const state = vi.hoisted(() => ({
  createMutate: vi.fn(),
  postMutate: vi.fn(),
  createError: null as unknown,
  postError: null as unknown,
  restoreMutate: vi.fn(),
  restoreError: null as unknown,
}));

vi.mock('../../hooks/useRooms', () => ({
  useRooms: () => ({ data: [SUMMARY] }),
  useRoomTrash: () => ({ data: [{ name: 'old__2026-11-18_101500', slug: 'old', title: 'Old' }] }),
  useRestoreRoom: () => ({ mutate: state.restoreMutate, isPending: false, error: state.restoreError }),
  useRoom: (slug: string | null) => ({ data: slug ? ROOM : undefined, error: null }),
  useCreateRoom: () => ({ mutate: state.createMutate, isPending: false, error: state.createError, reset: vi.fn() }),
  usePostRoomMessage: () => ({ mutate: state.postMutate, error: state.postError }),
  useDeliberateRoom: () => ({ mutate: vi.fn(), isPending: false }),
  useCloseRoom: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../hooks/useAgents', () => ({
  useAgents: () => ({ data: [
    { name: 'money', id: 'money', role: 'Money steward', source: 'app', external: false },
    { name: 'plugin-agent', id: 'p:plugin-agent', role: 'x', source: 'plugin', external: true },
  ] }),
}));

function Harness({ onPicked }: { onPicked?: () => void }) {
  const host = useRoomsHost({ onPicked });
  return (
    <div>
      <button onClick={() => host.navProps.onSelectRoom('budget')}>pick</button>
      <button onClick={host.navProps.onNewRoom}>new</button>
      <output data-testid="count">{host.navProps.rooms.length}</output>
      <output data-testid="trashed">{host.navProps.trashedRooms.map((t) => t.name).join(',')}</output>
      <output data-testid="restore-error">{host.navProps.restoreRoomError ?? ''}</output>
      <button onClick={() => host.navProps.onRestoreRoom('old__2026-11-18_101500')}>restore</button>
      <output data-testid="selected">{host.navProps.selectedRoomSlug ?? ''}</output>
      {host.overlay}
    </div>
  );
}

beforeEach(() => { state.createMutate.mockReset(); state.postMutate.mockReset(); state.createError = null; state.postError = null; });

describe('useRoomsHost', () => {
  it('hands the navigator the rooms, and picking one opens the room view over the centre', () => {
    const onPicked = vi.fn();
    render(<Harness onPicked={onPicked} />);
    expect(screen.getByTestId('count').textContent).toBe('1');
    expect(screen.queryByTestId('room-overlay')).toBeNull();
    fireEvent.click(screen.getByText('pick'));
    expect(screen.getByTestId('room-overlay')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Is the budget safe?' })).toBeTruthy();
    expect(screen.getByTestId('selected').textContent).toBe('budget');
    expect(onPicked).toHaveBeenCalledTimes(1);
  });

  it('Back closes the room view', () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('pick'));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByTestId('room-overlay')).toBeNull();
  });

  it('a message typed in the room view is posted to THAT room; a refusal shows the server message', () => {
    state.postError = new ApiError(400, JSON.stringify({ error: '@chief is not in this room (seated: money)' }));
    render(<Harness />);
    fireEvent.click(screen.getByText('pick'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'hi @money' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(state.postMutate).toHaveBeenCalledWith('hi @money');
    expect(screen.getByRole('alert').textContent).toBe('@chief is not in this room (seated: money)');
  });

  it('New room opens the dialog seating the app agents only (not plugin agents); creating opens the new room', () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('new'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'plugin-agent' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Plan' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'money' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open room' }));
    expect(state.createMutate).toHaveBeenCalledTimes(1);
    const [input, opts] = state.createMutate.mock.calls[0];
    expect(input).toEqual({ title: 'Plan', owner: 'owner', participants: ['money'], mode: 'normal' });
    act(() => opts.onSuccess({ ...SUMMARY, slug: 'plan' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('selected').textContent).toBe('plan');
  });

  it('a refused create stays in the dialog with the server message', () => {
    state.createError = new ApiError(400, JSON.stringify({ error: 'No such agent: ghost' }));
    render(<Harness />);
    fireEvent.click(screen.getByText('new'));
    expect(screen.getByRole('alert').textContent).toBe('No such agent: ghost');
  });

  it('hands the navigator the trashed rooms and a restore that carries the server refusal text', () => {
    state.restoreError = new ApiError(409, JSON.stringify({ error: 'A room named old already exists' }));
    render(<Harness />);
    expect(screen.getByTestId('trashed').textContent).toBe('old__2026-11-18_101500');
    fireEvent.click(screen.getByText('restore'));
    expect(state.restoreMutate).toHaveBeenCalledWith('old__2026-11-18_101500');
    expect(screen.getByTestId('restore-error').textContent).toBe('A room named old already exists');
    state.restoreError = null;
  });
});
