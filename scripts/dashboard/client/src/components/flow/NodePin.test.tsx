// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

import NodePin from './NodePin';
import type { AutomationRun, FlowNode } from '../../lib/types';

/**
 * F2 -- pinning a node's output for previews. What is at stake here: Pin sends the
 * SELECTED RUN's id (the server reads the value and refuses a cut one), a pin can
 * be edited only as valid JSON, unpinning is one click, and a node whose output is
 * a port choice or stream is never offered a pin.
 */
const pins: { data: Record<string, unknown> } = { data: {} };
const pinMutate = vi.fn();
const unpinMutate = vi.fn();
vi.mock('../../hooks/useAutomationPins', () => ({
  useAutomationPins: () => pins,
  usePinNode: () => ({ mutate: pinMutate, isPending: false }),
  useUnpinNode: () => ({ mutate: unpinMutate, isPending: false }),
}));

const STEP = { id: 'make', kind: 'step' } as FlowNode;

const runWith = (outcome: string, withOutput = true): AutomationRun => ({
  runId: 'preview-7', source: 'preview', task: null,
  record: { status: 'complete', startedAt: 't', updatedAt: 't', nodes: {} },
  outputs: { runId: 'preview-7', nodes: { make: { outcome, at: 't', ...(withOutput ? { output: { a: 1 } } : {}) } } },
} as unknown as AutomationRun);

beforeEach(() => { pins.data = {}; pinMutate.mockReset(); unpinMutate.mockReset(); });
afterEach(cleanup);

describe('NodePin', () => {
  it('pins by sending the selected run id', () => {
    render(<NodePin automationName="inbox" node={STEP} run={runWith('ok')} />);
    fireEvent.click(screen.getByRole('button', { name: /Pin this output/ }));
    expect(pinMutate).toHaveBeenCalledWith({ name: 'inbox', nodeId: 'make', input: { runId: 'preview-7' } });
  });

  it('cannot pin without a run in which the node finished ok', () => {
    const { rerender } = render(<NodePin automationName="inbox" node={STEP} run={null} />);
    expect((screen.getByRole('button', { name: /Pin this output/ }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<NodePin automationName="inbox" node={STEP} run={runWith('failed')} />);
    expect((screen.getByRole('button', { name: /Pin this output/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a pinned node shows the PINNED badge, its source, and Unpin', () => {
    pins.data = { make: { value: { a: 1 }, source: { runId: 'preview-3' }, pinnedAt: 'p1' } };
    render(<NodePin automationName="inbox" node={STEP} run={null} />);
    expect(screen.getByText(/Pinned/)).toBeTruthy();
    expect(screen.getByText('preview-3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Unpin/ }));
    expect(unpinMutate).toHaveBeenCalledWith({ name: 'inbox', nodeId: 'make' });
  });

  it('the pinned value is editable JSON: invalid text disables Save and says why, valid text saves the parsed value', () => {
    pins.data = { make: { value: { a: 1 }, source: null, pinnedAt: 'p1' } };
    render(<NodePin automationName="inbox" node={STEP} run={null} />);
    const box = screen.getByLabelText('pinned value (JSON)') as HTMLTextAreaElement;
    const save = screen.getByRole('button', { name: /Save pinned value/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // unchanged

    fireEvent.change(box, { target: { value: '{"a": ' } });
    expect(save.disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch(/Not valid JSON/);

    fireEvent.change(box, { target: { value: '{"a": 2}' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(pinMutate).toHaveBeenCalledWith({ name: 'inbox', nodeId: 'make', input: { value: { a: 2 } } });
  });

  it('offers nothing on a branch, loop or subgraph', () => {
    for (const kind of ['branch', 'loop', 'subgraph']) {
      const { container, unmount } = render(<NodePin automationName="inbox" node={{ id: 'x', kind } as FlowNode} run={runWith('ok')} />);
      expect(container.textContent).toBe('');
      unmount();
    }
  });
});
