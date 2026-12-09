// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import IcmPromoteDialog from './IcmPromoteDialog';
import { ApiError } from '../../lib/api/base';
import type { IcmLoaded } from '../../lib/icm-graph';

const api = vi.hoisted(() => ({ postIcmPromote: vi.fn() }));
vi.mock('../../lib/api/icm', async (orig) => ({ ...(await orig<typeof import('../../lib/api/icm')>()), ...api }));

const kit = {
  ok: true, errors: [], flow: { id: 'flow/lecture', version: 1, path: 'E:/skill/kits/lecture/FLOW.md', sha256: 'flow-sha', notes: '' },
  steps: [], run: null, project: null, insert_max: 0,
} as IcmLoaded;

function open() {
  const onChanged = vi.fn(async () => {});
  const onClose = vi.fn();
  render(<IcmPromoteDialog inspect={kit} step="protestant" onChanged={onChanged} onClose={onClose} />);
  return { onChanged, onClose };
}

afterEach(cleanup);
beforeEach(() => {
  api.postIcmPromote.mockReset().mockResolvedValue({ ok: true, sha256: 'n', piece: { id: 'story/x', path: 'p', sha256: 's' } });
});

describe('IcmPromoteDialog', () => {
  it('explains what happens, shows the fixed story/ prefix and defaults the name to <kit>-<step>', () => {
    open();
    expect(screen.getByRole('dialog', { name: /shared piece/i })).toBeTruthy();
    expect(screen.getByText("The step's piece and its flow section become one new draft piece in the library; this step uses it and its section is removed, so other flows can reuse it.")).toBeTruthy();
    expect(screen.getByText('story/')).toBeTruthy();
    expect((screen.getByLabelText('Piece name') as HTMLInputElement).value).toBe('lecture-protestant');
  });

  it('needs a why before it can be submitted', () => {
    open();
    const go = screen.getByRole('button', { name: 'Make shared piece' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Why (the failure or need this piece answers)'), { target: { value: '  ' } });
    expect(go.disabled).toBe(true);
  });

  it('sends story/<name> and the why with the flow sha, then re-inspects and closes', async () => {
    const { onChanged, onClose } = open();
    fireEvent.change(screen.getByLabelText('Piece name'), { target: { value: 'protestant-draft' } });
    fireEvent.change(screen.getByLabelText('Why (the failure or need this piece answers)'), { target: { value: 'Two flows need it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make shared piece' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.postIcmPromote.mock.calls.map((c) => c[0])).toEqual([
      { path: kit.flow.path, step: 'protestant', as: 'story/protestant-draft', why: 'Two flows need it', expectSha: 'flow-sha', shared: true },
    ]);
    expect(onChanged).toHaveBeenCalled();
  });

  it('a refused promote stays open and shows the errors', async () => {
    api.postIcmPromote.mockRejectedValue(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['story/x exists'] } })));
    const { onClose } = open();
    fireEvent.change(screen.getByLabelText('Why (the failure or need this piece answers)'), { target: { value: 'because' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make shared piece' }));
    expect((await screen.findByRole('alert')).textContent).toBe('story/x exists');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a conflict reloads the flow and says so', async () => {
    api.postIcmPromote.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'x', current: { sha256: 's' } })));
    const { onChanged, onClose } = open();
    fireEvent.change(screen.getByLabelText('Why (the failure or need this piece answers)'), { target: { value: 'because' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make shared piece' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed on disk/);
    expect(onChanged).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Cancel closes without writing', () => {
    const { onClose } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(api.postIcmPromote).not.toHaveBeenCalled();
  });
});
