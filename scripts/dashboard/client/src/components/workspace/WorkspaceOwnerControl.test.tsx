// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { makeQueryClient } from '../../test-utils/chat-surface-fixtures';
import WorkspaceOwnerControl from './WorkspaceOwnerControl';
import type { Workspace } from '../../lib/types';

const AGENTS = [
  { id: 'chief', name: 'chief', role: 'r', fileName: 'chief.md', source: 'app', editable: true, external: false, findings: [] },
  { id: 'writer', name: 'Writer', role: 'r', fileName: 'writer.md', source: 'app', editable: true, external: false, findings: [] },
  { id: 'global:x', name: 'x', role: 'r', fileName: 'x.md', source: 'global', editable: false, external: true, findings: [] },
];

const ws = (over: Partial<Workspace> = {}): Workspace => ({
  id: 'w1', name: 'W', directory: 'C:/w', createdAt: '', lastOpenedAt: '', model: null, agent: null, color: '#fff', ...over,
});

const puts: Array<{ url: string; body: unknown }> = [];
let putResponse: () => Response;

beforeEach(() => {
  puts.length = 0;
  putResponse = () => new Response(JSON.stringify({ id: 'w1' }), { status: 200 });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      puts.push({ url, body: JSON.parse(String(init.body)) });
      return putResponse();
    }
    return new Response(JSON.stringify(AGENTS), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(w: Workspace) {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <WorkspaceOwnerControl workspace={w} />
    </QueryClientProvider>,
  );
}

describe('WorkspaceOwnerControl', () => {
  it('lists unowned plus non-external packs and selects the current owner', async () => {
    mount(ws({ owner: 'writer' }));
    const select = (await screen.findByLabelText('Owner')) as HTMLSelectElement;
    await screen.findByRole('option', { name: 'Writer' });
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['(unowned)', 'chief', 'Writer']);
    expect(select.value).toBe('writer');
  });

  it('shows (unowned) when there is no owner', async () => {
    mount(ws());
    const select = (await screen.findByLabelText('Owner')) as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(select.selectedOptions[0].textContent).toBe('(unowned)');
  });

  it('shows the private marker and the ownerError', async () => {
    mount(ws({ owner: 'gone', private: true, ownerError: 'owner pack gone not found' }));
    expect(await screen.findByText('private')).toBeTruthy();
    expect(screen.getByText('owner pack gone not found')).toBeTruthy();
  });

  it('PUTs the slug, then null for (unowned)', async () => {
    mount(ws({ owner: 'writer' }));
    const select = await screen.findByLabelText('Owner');
    await screen.findByRole('option', { name: 'chief' });
    fireEvent.change(select, { target: { value: 'chief' } });
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ url: '/api/workspaces/w1', body: { owner: 'chief' } });
    fireEvent.change(select, { target: { value: '' } });
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].body).toEqual({ owner: null });
  });

  it('shows the server message on a 400', async () => {
    putResponse = () => new Response(JSON.stringify({ error: 'unknown agent pack: nope' }), { status: 400 });
    mount(ws());
    const select = await screen.findByLabelText('Owner');
    await screen.findByRole('option', { name: 'chief' });
    fireEvent.change(select, { target: { value: 'chief' } });
    expect(await screen.findByText('unknown agent pack: nope')).toBeTruthy();
  });
});
