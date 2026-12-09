// @vitest-environment jsdom
/**
 * RegistrySkillCard (design P3): the name opens the preview and ONE primary action
 * stays visible -- Install, Update, or the read-only "Installed" status. Before P3
 * the card carried a full-width Preview button plus the primary, both 28px tall.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import RegistrySkillCard from './RegistrySkillCard';
import type { RegistrySkill } from '../lib/types';

const SKILL: RegistrySkill = {
  slug: 'web-search', name: 'Web Search', description: 'Search the web.', author: 'ann',
  downloadCount: 1200, stars: 3, latestVersion: '1.2.0', updatedAt: '', registry: 'clawhub',
  owner: 'ann', ref: '@ann/web-search',
};

function renderCard(extra: Partial<React.ComponentProps<typeof RegistrySkillCard>> = {}) {
  const props = { onPreview: vi.fn(), onInstall: vi.fn(), onUpdate: vi.fn() };
  render(<RegistrySkillCard skill={SKILL} {...props} {...extra} />);
  return props;
}

afterEach(cleanup);

describe('RegistrySkillCard', () => {
  it('opens the preview from the named title, which keeps the full name as a title', () => {
    const { onPreview } = renderCard();
    const title = screen.getByRole('button', { name: 'Preview Web Search' });
    expect(title.getAttribute('title')).toBe('Web Search');
    fireEvent.click(title);
    // LIBA-02: by the owner-qualified ref -- a bare slug may name several skills.
    expect(onPreview).toHaveBeenCalledWith('@ann/web-search');
  });

  it('shows Install as the one other action when not installed', () => {
    const { onInstall } = renderCard();
    expect(screen.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /Install/ }));
    expect(onInstall).toHaveBeenCalledWith('@ann/web-search');
  });

  it('shows Update when an update is available', () => {
    const { onUpdate } = renderCard({ installedVersion: '1.0.0', hasUpdate: true });
    expect(screen.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /Update/ }));
    // An update is keyed by the installed skill's folder, which is the slug.
    expect(onUpdate).toHaveBeenCalledWith('web-search');
  });

  it('shows an Installed status, not a button, when current', () => {
    renderCard({ installedVersion: '1.2.0' });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByText('Installed')).toBeTruthy();
  });
});
