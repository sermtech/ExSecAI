// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import FavoriteStar from './FavoriteStar';

const toggle = vi.fn();
let existing: { id: string } | undefined;
vi.mock('../hooks/useFavorites', () => ({
  useIsFavorited: () => existing,
  useToggleFavorite: () => toggle,
}));

beforeEach(() => { toggle.mockReset(); existing = undefined; });
afterEach(cleanup);

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('FavoriteStar', () => {
  it('names the item it adds, and is not pressed', () => {
    render(<FavoriteStar type="prompt" ref_="p1" label="Standup" />);
    const b = screen.getByRole('button', { name: 'Add Standup to favorites' });
    expect(b.getAttribute('aria-pressed')).toBe('false');
    expect(b.getAttribute('title')).toBe('Add Standup to favorites');
  });

  it('names the item it removes, and is pressed with a filled star', () => {
    existing = { id: 'f1' };
    render(<FavoriteStar type="file" ref_="/a.md" label="a.md" />);
    const b = screen.getByRole('button', { name: 'Remove a.md from favorites' });
    expect(b.getAttribute('aria-pressed')).toBe('true');
    expect(b.querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
  });

  it('is an IconButton: a 44px box on a finger and the WebKit hit layer', () => {
    render(<FavoriteStar type="prompt" ref_="p1" label="Standup" />);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining(['coarse:min-w-11', 'coarse:min-h-11', 'before:-inset-px']));
  });

  it('toggles once with the item, and does not bubble to a clickable parent', () => {
    const parent = vi.fn();
    existing = { id: 'f1' };
    render(<div onClick={parent}><FavoriteStar type="prompt" ref_="p1" label="Standup" /></div>);
    fireEvent.click(screen.getByRole('button'));
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(toggle).toHaveBeenCalledWith({ type: 'prompt', ref: 'p1', label: 'Standup' }, existing);
    expect(parent).not.toHaveBeenCalled();
  });
});
