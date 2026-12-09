// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { Keyboard } from 'lucide-react';
import { ActionSheet, ActionSheetItem } from './ActionSheet';

afterEach(cleanup);
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

// ActionSheet is the action-list form of ui/BottomSheet, not a second sheet:
// it inherits the height cap and scrolling body (LIBA-01), the drag, Escape,
// the portal and the focus trap.
describe('ActionSheet', () => {
  it('renders nothing while closed', () => {
    render(<ActionSheet open={false} onClose={() => {}} title="Function keys"><p>x</p></ActionSheet>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is a BottomSheet named by its title, with the actions in its scrolling body', () => {
    render(
      <ActionSheet open onClose={() => {}} title="Function keys">
        <ActionSheetItem icon={Keyboard} label="F1" onClick={() => {}} />
      </ActionSheet>,
    );
    const sheet = screen.getByRole('dialog', { name: 'Function keys' });
    expect(sheet.parentElement).toBe(document.body);
    expect(screen.getByTestId('bottom-sheet-body').contains(screen.getByRole('button', { name: 'F1' }))).toBe(true);
  });

  it('Cancel closes', () => {
    const onClose = vi.fn();
    render(<ActionSheet open onClose={onClose} title="Function keys"><p>x</p></ActionSheet>);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
