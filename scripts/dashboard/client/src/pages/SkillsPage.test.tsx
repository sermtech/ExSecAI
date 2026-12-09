// @vitest-environment jsdom
/**
 * /skills tabs (calm redesign, gap fix B-079/B-080): the Marketplace was fully
 * built -- RegistryMarketplace + SkillPreviewModal -- but its tab button was
 * disabled ("Coming soon"), so it rendered only if localStorage already said
 * 'marketplace'. It is now a real "My skills | Marketplace" tab control.
 *
 * `?tab=`: the command palette's "Skills marketplace" action links to
 * `/skills?tab=marketplace`; the page used to ignore the query and open
 * whichever tab localStorage remembered.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import { ConfirmContext } from '../contexts/confirm-context-value';

vi.mock('../hooks/useSkills', () => ({
  useSkills: () => ({ data: [{ name: 'apply-pilot', instructions: 'Job pipeline.', category: 'Other', editable: true }], isLoading: false }),
  useDeleteSkill: () => ({ mutate: vi.fn() }),
  useSkillTrash: () => ({ data: [] }),
  useRestoreSkill: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../components/RegistryMarketplace', () => ({ default: () => <div data-testid="marketplace">registry</div> }));
vi.mock('../components/SkillEditorModal', () => ({ default: () => null }));

import SkillsPageRaw from './SkillsPage';

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

// The page reads `?tab=`, so it renders inside a router, as it does in the app.
const SkillsPage = ({ url = '/skills' }: { url?: string }) => (
  <MemoryRouter initialEntries={[url]}>
    <ConfirmContext.Provider value={async () => true}><SkillsPageRaw /></ConfirmContext.Provider>
    <Where />
  </MemoryRouter>
);

const selected = (name: string) => screen.getByRole('tab', { name }).getAttribute('aria-selected');

beforeEach(() => { installMatchMedia(false); localStorage.clear(); });
afterEach(cleanup);

describe('SkillsPage tabs', () => {
  it('offers both tabs, enabled, with My skills selected by default', () => {
    render(<SkillsPage />);
    const local = screen.getByRole('tab', { name: 'My skills' });
    const market = screen.getByRole('tab', { name: 'Marketplace' });
    expect(local.getAttribute('aria-selected')).toBe('true');
    expect(market.getAttribute('aria-selected')).toBe('false');
    expect((market as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/coming soon/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit apply-pilot' })).toBeTruthy();
  });

  it('switches to the marketplace and remembers the choice', () => {
    render(<SkillsPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'Marketplace' }));
    expect(screen.getByTestId('marketplace')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit apply-pilot' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Marketplace' }).getAttribute('aria-selected')).toBe('true');
    expect(localStorage.getItem('skills.tab')).toBe('marketplace');
  });

  it('opens on the remembered tab and can go back to My skills', () => {
    localStorage.setItem('skills.tab', 'marketplace');
    render(<SkillsPage />);
    expect(screen.getByTestId('marketplace')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'My skills' }));
    expect(screen.queryByTestId('marketplace')).toBeNull();
    expect(localStorage.getItem('skills.tab')).toBe('local');
  });

  it('moves between tabs with the arrow keys', () => {
    render(<SkillsPage />);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'My skills' }), { key: 'ArrowRight' });
    expect(screen.getByTestId('marketplace')).toBeTruthy();
  });
});

describe('SkillsPage ?tab=', () => {
  it('opens the marketplace when the URL asks for it, whatever was remembered', () => {
    localStorage.setItem('skills.tab', 'local');
    render(<SkillsPage url="/skills?tab=marketplace" />);
    expect(selected('Marketplace')).toBe('true');
    expect(screen.getByTestId('marketplace')).toBeTruthy();
  });

  it('switching tabs keeps the URL truthful, so a reload opens the same tab', () => {
    render(<SkillsPage url="/skills?tab=marketplace" />);
    fireEvent.click(screen.getByRole('tab', { name: 'My skills' }));
    expect(selected('My skills')).toBe('true');
    expect(screen.queryByTestId('marketplace')).toBeNull();
    expect(screen.getByTestId('where').textContent).toBe('/skills?tab=local');
  });
});
