// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import IcmKitEditBar, { type IcmKitActions } from './IcmKitEditBar';
import type { IcmLoaded, IcmStep } from '../../lib/icm-graph';

const mk = (id: string, extra: Partial<IcmStep> = {}): IcmStep => ({
  id, use: `story/${id}`, gate: null, module: null, piece: null, skipped: false, segment: 1,
  outputs: [], checks: [], flow_section: null, project_section: null, ticks: null, check_log: null, ...extra,
});
const kit: IcmLoaded = {
  ok: true, errors: [], flow: { id: 'flow/s', version: 1, path: 'E:/skill/kits/s/FLOW.md', sha256: 'flow-sha', notes: '' },
  steps: [mk('US-1'), mk('US-2', { module: 'extras', flow_section: 'Do the thing.' }), mk('US-3', { flow_section: '   ' })],
  run: null, project: null, insert_max: 2,
};

const actions = (extra: Partial<IcmKitActions> = {}): IcmKitActions => ({
  busy: false, problem: null,
  move: vi.fn(), gate: vi.fn(), module: vi.fn(), remove: vi.fn(), duplicate: vi.fn(), ...extra,
});

function bar(selected: string | null, a: IcmKitActions = actions(), onAddStep = vi.fn(), onPromote = vi.fn()) {
  render(<IcmKitEditBar inspect={kit} selected={selected} actions={a} onAddStep={onAddStep} onPromote={onPromote} />);
  return { a, onAddStep, onPromote };
}

afterEach(cleanup);

describe('IcmKitEditBar', () => {
  it('moves, gates, toggles the module and deletes the selected step through the page actions', () => {
    const { a } = bar('US-2');
    fireEvent.click(screen.getByRole('button', { name: 'Move earlier' }));
    fireEvent.change(screen.getByLabelText('Gate'), { target: { value: 'approve' } });
    fireEvent.click(screen.getByRole('button', { name: /Make required/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete step' }));
    expect(a.move).toHaveBeenCalledWith('US-2', 0);
    expect(a.gate).toHaveBeenCalledWith('US-2', 'approve');
    expect(a.module).toHaveBeenCalledWith('US-2', 'none');
    expect(a.remove).toHaveBeenCalledWith('US-2');
  });

  it('Add step opens the node creator (no picker of its own)', () => {
    const { onAddStep } = bar('US-1');
    expect(screen.queryByLabelText('Library piece')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    expect(onAddStep).toHaveBeenCalledTimes(1);
  });

  it('Duplicate duplicates the selected step through the page action', () => {
    const { a } = bar('US-2');
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    expect(a.duplicate).toHaveBeenCalledWith('US-2');
  });

  it('Duplicate is disabled, saying why, on a step nothing may follow (insert_max)', () => {
    const { a } = bar('US-3');
    const dup = screen.getByRole('button', { name: 'Duplicate' }) as HTMLButtonElement;
    expect(dup.disabled).toBe(true);
    expect(dup.title).toBe('the lessons step stays last');
    fireEvent.click(dup);
    expect(a.duplicate).not.toHaveBeenCalled();
  });

  it('Make a shared piece opens the promote dialog for a step with a flow section', () => {
    const { onPromote } = bar('US-2');
    const button = screen.getByRole('button', { name: 'Make a shared piece...' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onPromote).toHaveBeenCalledWith('US-2');
  });

  it('Make a shared piece is disabled, saying why, for a step with no (or a blank) flow section', () => {
    for (const id of ['US-1', 'US-3']) {
      cleanup();
      const { onPromote } = bar(id);
      const button = screen.getByRole('button', { name: 'Make a shared piece...' }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toBe('This step has no flow section to share');
      fireEvent.click(button);
      expect(onPromote).not.toHaveBeenCalled();
    }
  });

  it('shows the problem of the last refused edit, and disables the buttons while busy', () => {
    bar('US-1', actions({ problem: 'US-1 still has a section', busy: true }));
    expect(screen.getByRole('alert').textContent).toBe('US-1 still has a section');
    expect((screen.getByRole('button', { name: 'Duplicate' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Delete step' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('with nothing selected offers only Add', () => {
    bar(null);
    expect(screen.getByRole('button', { name: 'Add step' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete step' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Duplicate' })).toBeNull();
    expect(screen.getByText(/Select a step/)).toBeTruthy();
  });
});
