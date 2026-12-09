// @vitest-environment jsdom
/**
 * Marketplace preview (calm fixes, 2026-10-27):
 * - LIBA-04: it opened with focus on Install, so one Enter installed into the
 *   machine-wide skills folder. Focus starts on Close, and Install asks first.
 * - LIBA-15: a failed preview printed `500: {"error":...}` and still offered
 *   Install. It now says what happened in a sentence, and Install is disabled.
 * - LIBA-21: the SKILL.md frontmatter rendered as one run-on paragraph; it is
 *   lifted out of the document into a small field list.
 * - LIBA-22: no "Esc to close" hint on a touch screen.
 * - LIBA-02: the skill is addressed by its `@owner/slug` ref; when a bare slug
 *   names several skills (409 with `matches`), the owner picks one here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmContext, type ConfirmFn } from '../contexts/confirm-context-value';
import { ApiError } from '../lib/api/base';

const api = vi.hoisted(() => ({
  fetchRegistrySkill: vi.fn(),
  previewSkillContent: vi.fn(),
  installRegistrySkill: vi.fn(),
}));
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), ...api }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('./markdown/MarkdownView', () => ({ default: ({ children }: { children: string }) => <div data-testid="md">{children}</div> }));

import SkillPreviewModal from './SkillPreviewModal';

const confirm = vi.fn<ConfirmFn>();
function renderModal(skillRef = 'sonoscli') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ConfirmContext.Provider value={confirm}>
        <SkillPreviewModal isOpen skillRef={skillRef} registry="clawhub" onClose={vi.fn()} />
      </ConfirmContext.Provider>
    </QueryClientProvider>,
  );
}

const DETAILS = { slug: 'sonoscli', name: 'Sonos CLI', author: 'steipete', latestVersion: '1.0.0', stars: 0, downloadCount: 0, tags: [] };

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  confirm.mockReset();
  toast.mockReset();
});
afterEach(cleanup);

describe('SkillPreviewModal', () => {
  it('opens with focus on Close, not on Install', async () => {
    api.fetchRegistrySkill.mockResolvedValue(DETAILS);
    api.previewSkillContent.mockResolvedValue({ content: '# Sonos' });
    renderModal();
    await screen.findByTestId('md');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('Install asks before installing, and does nothing when declined', async () => {
    api.fetchRegistrySkill.mockResolvedValue(DETAILS);
    api.previewSkillContent.mockResolvedValue({ content: '# Sonos' });
    confirm.mockResolvedValue(false);
    renderModal();
    await screen.findByTestId('md');
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0][0].title).toBe('Install "Sonos CLI"?');
    expect(api.installRegistrySkill).not.toHaveBeenCalled();
  });

  it('installs once confirmed', async () => {
    api.fetchRegistrySkill.mockResolvedValue(DETAILS);
    api.previewSkillContent.mockResolvedValue({ content: '# Sonos' });
    api.installRegistrySkill.mockResolvedValue({ ok: true });
    confirm.mockResolvedValue(true);
    renderModal();
    await screen.findByTestId('md');
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(api.installRegistrySkill).toHaveBeenCalledWith('sonoscli', undefined, 'clawhub'));
  });

  it('an ambiguous name is explained in a sentence and Install is disabled', async () => {
    api.fetchRegistrySkill.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'Ambiguous skill slug', code: 'AMBIGUOUS_SKILL_SLUG' })));
    api.previewSkillContent.mockRejectedValue(new ApiError(409, JSON.stringify({ error: 'Ambiguous skill slug', code: 'AMBIGUOUS_SKILL_SLUG' })));
    renderModal();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Several skills share this name/);
    expect(alert.textContent).not.toMatch(/\{"error"/);
    expect((screen.getByRole('button', { name: 'Install' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('installs by the owner-qualified ref it was opened with', async () => {
    api.fetchRegistrySkill.mockResolvedValue(DETAILS);
    api.previewSkillContent.mockResolvedValue({ content: '# Sonos' });
    api.installRegistrySkill.mockResolvedValue({ ok: true });
    confirm.mockResolvedValue(true);
    renderModal('@steipete/sonoscli');
    await screen.findByTestId('md');
    expect(api.fetchRegistrySkill).toHaveBeenCalledWith('@steipete/sonoscli', 'clawhub');
    expect(api.previewSkillContent).toHaveBeenCalledWith('@steipete/sonoscli', 'clawhub');
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(api.installRegistrySkill).toHaveBeenCalledWith('@steipete/sonoscli', undefined, 'clawhub'));
  });

  it('an ambiguous name lists the matching skills, and picking one loads it', async () => {
    const ambiguous = new ApiError(409, JSON.stringify({
      error: 'Several ClawHub skills are named "sonoscli". Pick one: @a/sonoscli, @b/sonoscli',
      code: 'AMBIGUOUS_SKILL_SLUG',
      matches: [
        { owner: 'a', slug: 'sonoscli', ref: '@a/sonoscli', url: null },
        { owner: 'b', slug: 'sonoscli', ref: '@b/sonoscli', url: null },
      ],
    }));
    api.fetchRegistrySkill.mockImplementation(async (ref: string) => {
      if (ref === 'sonoscli') throw ambiguous;
      return { ...DETAILS, name: `Sonos CLI by ${ref}` };
    });
    api.previewSkillContent.mockImplementation(async (ref: string) => {
      if (ref === 'sonoscli') throw ambiguous;
      return { content: `# Sonos ${ref}` };
    });
    renderModal('sonoscli');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Several skills share this name: @a\/sonoscli, @b\/sonoscli/);
    fireEvent.click(screen.getByRole('button', { name: '@b/sonoscli' }));
    expect((await screen.findByTestId('md')).textContent).toBe('# Sonos @b/sonoscli');
    expect(api.previewSkillContent).toHaveBeenLastCalledWith('@b/sonoscli', 'clawhub');
    expect(screen.getByText('Sonos CLI by @b/sonoscli')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Install' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('any other failure gets a plain sentence with the server reason, never raw JSON', async () => {
    api.fetchRegistrySkill.mockResolvedValue(DETAILS);
    api.previewSkillContent.mockRejectedValue(new ApiError(500, JSON.stringify({ error: 'Failed to preview skill' })));
    renderModal();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Could not load this skill/);
    expect(alert.textContent).toMatch(/Failed to preview skill/);
    expect(alert.textContent).not.toMatch(/500: \{/);
    expect((screen.getByRole('button', { name: 'Install' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('lifts the frontmatter out of the rendered document into fields', async () => {
    api.fetchRegistrySkill.mockResolvedValue(DETAILS);
    api.previewSkillContent.mockResolvedValue({ content: '---\nname: sonoscli\ndescription: Control Sonos speakers\n---\n# Sonos\nBody' });
    renderModal();
    const md = await screen.findByTestId('md');
    expect(md.textContent).not.toMatch(/description:/);
    expect(md.textContent).toMatch(/# Sonos/);
    expect(screen.getByText('Control Sonos speakers')).toBeTruthy();
    expect(screen.getByText('description')).toBeTruthy();
  });

  it('the Esc hint is for a keyboard only', async () => {
    api.fetchRegistrySkill.mockResolvedValue(DETAILS);
    api.previewSkillContent.mockResolvedValue({ content: '# Sonos' });
    renderModal();
    await screen.findByTestId('md');
    expect(screen.getByText('Esc to close').className).toMatch(/\bhidden\b/);
    expect(screen.getByText('Esc to close').className).toMatch(/\bfine:inline\b/);
  });
});
