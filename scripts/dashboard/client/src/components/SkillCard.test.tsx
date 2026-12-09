// @vitest-environment jsdom
/**
 * SkillCard in the row-with-overflow pattern (design P3, DESIGN-SYSTEM.md section 9):
 * the name is the ONE visible action (opens the editor, or the read-only view for a
 * global skill) and Download / Delete live behind a "..." menu named for the skill.
 * Before P3 the Download icon and the "..." sat beside the name as two anonymous
 * icon buttons, neither a 44px target on a phone, and the editor was reachable only
 * by clicking the card body (no focusable control at all).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import SkillCard from './SkillCard';
import { ConfirmContext } from '../contexts/confirm-context-value';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import type { SkillSummary } from '../lib/types';

installMatchMedia();

const SKILL: SkillSummary = { name: 'apply-pilot', instructions: 'Job pipeline.', category: 'Other', editable: true };
const GLOBAL: SkillSummary = { name: 'de-slop', instructions: 'Humanize text.', source: 'claude', editable: false };

function renderCard(skill: SkillSummary, confirmResult = true) {
  const props = { onEdit: vi.fn(), onDelete: vi.fn(), onDownload: vi.fn() };
  const confirm = vi.fn(async () => confirmResult);
  render(
    <ConfirmContext.Provider value={confirm}>
      <SkillCard skill={skill} {...props} />
    </ConfirmContext.Provider>,
  );
  return { ...props, confirm };
}

const openMenuItem = async (skill: SkillSummary, name: RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: `More actions for ${skill.name}` }));
  return await screen.findByRole('menuitem', { name });
};

afterEach(cleanup);

describe('SkillCard face', () => {
  it('shows exactly one visible action besides the overflow: the named editor button', () => {
    renderCard(SKILL);
    const names = screen.getAllByRole('button').map(b => b.getAttribute('aria-label'));
    expect(names).toEqual(['Edit apply-pilot', 'More actions for apply-pilot']);
  });

  it('keeps the full name on the truncated title as a title attribute', () => {
    renderCard(SKILL);
    expect(screen.getByRole('button', { name: 'Edit apply-pilot' }).getAttribute('title')).toBe('apply-pilot');
  });

  it('opens the editor once from the name button', () => {
    const { onEdit } = renderCard(SKILL);
    fireEvent.click(screen.getByRole('button', { name: 'Edit apply-pilot' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith('apply-pilot');
  });

  it('still opens the editor from the card body', () => {
    const { onEdit } = renderCard(SKILL);
    fireEvent.click(screen.getByText('Job pipeline.'));
    expect(onEdit).toHaveBeenCalledWith('apply-pilot');
  });

  it('names a global skill "View", since its editor is read-only', () => {
    renderCard(GLOBAL);
    expect(screen.getByRole('button', { name: 'View de-slop' })).toBeTruthy();
  });

  it('opening the overflow does not open the editor', () => {
    const { onEdit } = renderCard(SKILL);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for apply-pilot' }));
    expect(onEdit).not.toHaveBeenCalled();
  });
});

describe('SkillCard overflow menu', () => {
  it('downloads from the menu', async () => {
    const { onDownload, onEdit } = renderCard(SKILL);
    fireEvent.click(await openMenuItem(SKILL, /Download/));
    expect(onDownload).toHaveBeenCalledWith('apply-pilot');
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('offers Download but no Delete for a global skill', async () => {
    renderCard(GLOBAL);
    expect(await openMenuItem(GLOBAL, /Download/)).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /Delete/ })).toBeNull();
  });

  it('deletes only after the confirm dialog agrees', async () => {
    const { onDelete, confirm } = renderCard(SKILL);
    fireEvent.click(await openMenuItem(SKILL, /Delete/));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('apply-pilot'));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Delete' }));
  });

  it('does not delete when the confirm dialog is cancelled', async () => {
    const { onDelete, confirm } = renderCard(SKILL, false);
    fireEvent.click(await openMenuItem(SKILL, /Delete/));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(onDelete).not.toHaveBeenCalled();
  });
});

describe('SkillCard ids and categories (LIBA-20)', () => {
  it('draws the skill name in mono, like agent ids', () => {
    renderCard(SKILL);
    expect(screen.getByText('apply-pilot').className).toMatch(/\bfont-mono\b/);
  });

  it('does not print the catch-all "Other" category', () => {
    renderCard(SKILL);
    expect(screen.queryByText('Other')).toBeNull();
  });

  it('still prints a real category', () => {
    renderCard({ ...SKILL, category: 'Writing' });
    expect(screen.getByText('Writing')).toBeTruthy();
  });
});
