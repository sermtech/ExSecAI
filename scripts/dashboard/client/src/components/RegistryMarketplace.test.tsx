// @vitest-environment jsdom
/**
 * LIBA-02 (client half): two ClawHub owners may publish the same slug. Both
 * rows must render (keyed by ref, not slug), and each row's Install and preview
 * must address ITS skill by `@owner/slug`, never the bare slug ClawHub refuses.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmContext, type ConfirmFn } from '../contexts/confirm-context-value';
import type { RegistrySkill } from '../lib/types';

const api = vi.hoisted(() => ({
  browseRegistry: vi.fn(),
  searchRegistry: vi.fn(),
  fetchInstalledRegistrySkills: vi.fn(),
  checkSkillUpdates: vi.fn(),
  installRegistrySkill: vi.fn(),
  fetchRegistrySkill: vi.fn(),
  previewSkillContent: vi.fn(),
}));
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), ...api }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('./markdown/MarkdownView', () => ({ default: ({ children }: { children: string }) => <div data-testid="md">{children}</div> }));

import RegistryMarketplace from './RegistryMarketplace';

const row = (owner: string): RegistrySkill => ({
  slug: 'sonoscli', owner, ref: `@${owner}/sonoscli`, name: `Sonos by ${owner}`, description: '',
  author: owner, downloadCount: 0, stars: 0, latestVersion: '1.0.0', updatedAt: '', registry: 'clawhub',
});

const confirm = vi.fn<ConfirmFn>();
function renderMarketplace() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ConfirmContext.Provider value={confirm}>
        <RegistryMarketplace />
      </ConfirmContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  confirm.mockReset();
  api.browseRegistry.mockResolvedValue({ skills: [row('a'), row('b')], nextCursor: null });
  api.fetchInstalledRegistrySkills.mockResolvedValue([]);
  api.checkSkillUpdates.mockResolvedValue([]);
});
afterEach(cleanup);

describe('RegistryMarketplace: one slug, two owners (LIBA-02)', () => {
  it('renders both rows without a duplicate-key warning', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderMarketplace();
    await screen.findByText('Sonos by b');
    expect(screen.getByText('Sonos by a')).toBeTruthy();
    expect(errors.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false);
    errors.mockRestore();
  });

  it("a row's Install installs that owner's skill", async () => {
    api.installRegistrySkill.mockResolvedValue({ ok: true });
    confirm.mockResolvedValue(true);
    renderMarketplace();
    await screen.findByText('Sonos by b');
    fireEvent.click(screen.getAllByRole('button', { name: 'Install' })[1]);
    await waitFor(() => expect(api.installRegistrySkill).toHaveBeenCalledWith('@b/sonoscli', undefined, 'clawhub'));
  });

  it("a row's preview reads that owner's skill", async () => {
    api.fetchRegistrySkill.mockResolvedValue({ ...row('b') });
    api.previewSkillContent.mockResolvedValue({ content: '# b' });
    renderMarketplace();
    fireEvent.click(await screen.findByRole('button', { name: 'Preview Sonos by b' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByTestId('md');
    expect(api.previewSkillContent).toHaveBeenCalledWith('@b/sonoscli', 'clawhub');
    expect(api.fetchRegistrySkill).toHaveBeenCalledWith('@b/sonoscli', 'clawhub');
  });
});
