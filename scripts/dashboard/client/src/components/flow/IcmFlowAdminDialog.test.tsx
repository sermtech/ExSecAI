// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import IcmFlowAdminDialog from './IcmFlowAdminDialog';

const api = vi.hoisted(() => ({ fetchIcmRefs: vi.fn(), postIcmDeleteFlow: vi.fn(), postIcmRenameFlow: vi.fn() }));
vi.mock('../../lib/api/icm', async (orig) => ({ ...(await orig<typeof import('../../lib/api/icm')>()), ...api }));

function mount(mode: 'rename' | 'delete', onDone = vi.fn(async () => {})) {
  const onClose = vi.fn();
  const onStale = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IcmFlowAdminDialog mode={mode} slug="talks" sha256="sha" onDone={onDone} onStale={onStale} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { onDone, onClose, onStale };
}

afterEach(cleanup);
beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.fetchIcmRefs.mockResolvedValue({ ok: true, projects: [], runs: [] });
});

describe('IcmFlowAdminDialog', () => {
  it('shows why the references could not be read, and still does not delete without the typed name', async () => {
    api.fetchIcmRefs.mockRejectedValue(new Error('icm.py refs exited 1'));
    mount('delete');
    expect(await screen.findByText('icm.py refs exited 1')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a delete that landed hands its name to onDone and sends nothing else', async () => {
    api.postIcmDeleteFlow.mockResolvedValue({ ok: true, trashed: 't' });
    const { onDone } = mount('delete');
    fireEvent.change(screen.getByLabelText('Type the flow name to confirm'), { target: { value: 'talks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(api.postIcmDeleteFlow).toHaveBeenCalledWith({ slug: 'talks', expectSha: 'sha', shared: true });
    expect(api.postIcmRenameFlow).not.toHaveBeenCalled();
  });

  it('a delete refused because runs use the flow names them and offers Delete anyway, which resends with force', async () => {
    const { ApiError } = await import('../../lib/api/base');
    api.postIcmDeleteFlow
      .mockRejectedValueOnce(new ApiError(422, JSON.stringify({ error: 'x', current: { errors: ['used'], projects: [], runs: ['E:/r/runs/1'] } })))
      .mockResolvedValueOnce({ ok: true, trashed: 't' });
    const { onDone } = mount('delete');
    fireEvent.change(screen.getByLabelText('Type the flow name to confirm'), { target: { value: 'talks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Nothing was deleted.*runs read their instructions from this kit/i);
    expect(screen.getByText('E:/r/runs/1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete anyway' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(api.postIcmDeleteFlow).toHaveBeenLastCalledWith({ slug: 'talks', expectSha: 'sha', shared: true, force: true });
  });

  it('says which folder was searched when nothing uses the flow', async () => {
    mount('rename');
    expect((await screen.findByText(/No project or run in the dashboard's RALPH folder uses this flow/)).textContent)
      .toMatch(/projects elsewhere are not searched/);
  });

  it('an error thrown by onDone after a landed write is shown, not swallowed', async () => {
    api.postIcmRenameFlow.mockResolvedValue({ ok: true, path: 'p', sha256: 's' });
    mount('rename', vi.fn(async () => { throw new Error('not listed; reload'); }));
    fireEvent.change(screen.getByLabelText('New flow name'), { target: { value: 'briefs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect((await screen.findByRole('alert')).textContent).toBe('not listed; reload');
  });
});
