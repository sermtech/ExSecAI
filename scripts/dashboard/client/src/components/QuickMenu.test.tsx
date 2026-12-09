// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import QuickMenu from './QuickMenu';
import type { Favorite, FavoriteType } from '../lib/types/favorite';

const mocks = vi.hoisted(() => ({
  list: [] as unknown[],
  launch: vi.fn(),
  isMobile: false,
  add: { mutate: vi.fn(), isPending: false },
  remove: { mutate: vi.fn(), isPending: false },
  reorder: { mutate: vi.fn(), isPending: false },
  update: { mutate: vi.fn(), isPending: false },
}));

vi.mock('../hooks/useFavorites', () => ({
  useFavorites: () => ({ data: mocks.list }),
  useFavoriteCommands: () => ({
    add: mocks.add, remove: mocks.remove, reorder: mocks.reorder, update: mocks.update,
  }),
}));
vi.mock('../hooks/useLaunchFavorite', () => ({ useLaunchFavorite: () => mocks.launch }));
vi.mock('../hooks/usePrompts', () => ({ usePrompts: () => ({ data: [] }) }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.isMobile }));
vi.mock('../lib/motion', () => ({
  springTo: () => ({ stop() {}, finished: Promise.resolve() }),
  SPRINGS: { ui: {}, sheet: {} },
  project: () => 0,
  rubberband: () => 0,
  prefersReducedMotion: () => true,
}));

function fav(i: number, type: FavoriteType, group?: string): Favorite {
  const n = String(i).padStart(2, '0');
  return {
    id: `id${n}`,
    type,
    ref: type === 'url' ? `https://site${n}.test` : type === 'page' ? `/page${n}` : `ref${n}`,
    label: `Item${n}`,
    order: i,
    addedAt: i,
    group,
  };
}

// 12 favorites. Church: 03, 08. Notes: 05, 10. Everything else ungrouped.
function fixture(): Favorite[] {
  return [
    fav(1, 'task'), fav(2, 'file'), fav(3, 'task', 'Church'), fav(4, 'task'),
    fav(5, 'file', 'Notes'), fav(6, 'url'), fav(7, 'task'), fav(8, 'file', 'Church'),
    fav(9, 'page'), fav(10, 'task', 'Notes'), fav(11, 'task'), fav(12, 'file'),
  ];
}

let anchor: HTMLButtonElement;

function setup(path = '/') {
  const onClose = vi.fn();
  render(
    <MemoryRouter initialEntries={[path]}>
      <QuickMenu onClose={onClose} anchorRef={{ current: anchor }} />
    </MemoryRouter>,
  );
  return { onClose };
}

const search = () => screen.getByLabelText('Search shortcuts') as HTMLInputElement;
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
const clickTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));
const itemLabels = () => screen.queryAllByTitle(/^Item\d\d$/).map((e) => e.getAttribute('title'));

beforeEach(() => {
  mocks.list = fixture();
  mocks.isMobile = false;
  mocks.launch.mockReset();
  for (const c of [mocks.add, mocks.remove, mocks.reorder, mocks.update]) c.mutate.mockReset();
  anchor = document.createElement('button');
  document.body.appendChild(anchor);
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  anchor.remove();
});

describe('QuickMenu', () => {
  it('renders all 12 favorites on the All tab, not only 6', () => {
    setup();
    expect(itemLabels()).toHaveLength(12);
    expect(itemLabels()).toContain('Item12');
  });

  it('shows group tabs in first-appearance order and filters by the clicked tab', () => {
    setup();
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab').map((t) => t.textContent);
    expect(tabs).toEqual(['All', 'Church', 'Notes']);
    clickTab('Church');
    expect(itemLabels()).toEqual(['Item03', 'Item08']);
  });

  describe('number keys', () => {
    it('launch the first visible favorite of the current tab, and 0 the tenth on All', async () => {
      const { onClose } = setup();
      await waitFor(() => expect(document.activeElement).toBe(search()));
      clickTab('Church');
      press('1');
      expect(mocks.launch).toHaveBeenCalledTimes(1);
      expect(mocks.launch.mock.calls[0][0].id).toBe('id03');
      expect(onClose).toHaveBeenCalled();

      mocks.launch.mockReset();
      clickTab('All');
      press('0');
      expect(mocks.launch.mock.calls[0][0].id).toBe('id10');
    });

    it('do not launch once text has been typed into the search box', async () => {
      setup();
      await waitFor(() => expect(document.activeElement).toBe(search()));
      fireEvent.change(search(), { target: { value: 'Item' } });
      press('1');
      expect(mocks.launch).not.toHaveBeenCalled();
    });
  });

  describe('edit mode', () => {
    it('reorders with the full id list, swapping the two neighbours', () => {
      setup();
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      fireEvent.click(screen.getByRole('button', { name: 'Move Item02 up' }));
      const expected = fixture().map((f) => f.id);
      [expected[0], expected[1]] = [expected[1], expected[0]];
      expect(mocks.reorder.mutate).toHaveBeenCalledWith(expected);
    });

    it('in a group tab swaps only within the group and leaves other ids in place', () => {
      setup();
      clickTab('Church');
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      fireEvent.click(screen.getByRole('button', { name: 'Move Item08 up' }));
      const expected = fixture().map((f) => f.id);
      expected[2] = 'id08';
      expected[7] = 'id03';
      expect(mocks.reorder.mutate).toHaveBeenCalledWith(expected);
    });

    it('changing a Group input patches the group, and clearing it patches null', () => {
      setup();
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      const input = screen.getByLabelText('Group of Item01');
      fireEvent.change(input, { target: { value: 'Work' } });
      fireEvent.blur(input);
      expect(mocks.update.mutate).toHaveBeenCalledWith({ id: 'id01', patch: { group: 'Work' } });

      mocks.update.mutate.mockReset();
      const churchInput = screen.getByLabelText('Group of Item03');
      fireEvent.change(churchInput, { target: { value: '' } });
      fireEvent.blur(churchInput);
      expect(mocks.update.mutate).toHaveBeenCalledWith({ id: 'id03', patch: { group: null } });
    });
  });

  describe('adding', () => {
    it('Add link saves a normalised url favorite', () => {
      setup();
      fireEvent.click(screen.getByRole('button', { name: /Add link/ }));
      fireEvent.change(screen.getByLabelText('Shortcut name'), { target: { value: 'Docs' } });
      fireEvent.change(screen.getByLabelText('Link address'), { target: { value: 'example.com' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(mocks.add.mutate).toHaveBeenCalledTimes(1);
      expect(mocks.add.mutate.mock.calls[0][0]).toEqual({
        type: 'url', ref: 'https://example.com', label: 'Docs', group: undefined,
      });
    });

    it('Add this page on a non-Files route opens a form prefilled from the route', () => {
      setup('/schedule');
      fireEvent.click(screen.getByRole('button', { name: /Add this page/ }));
      expect((screen.getByLabelText('Shortcut name') as HTMLInputElement).value).toBe('Schedule');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(mocks.add.mutate.mock.calls[0][0]).toEqual({
        type: 'page', ref: '/schedule', label: 'Schedule', group: undefined,
      });
    });

    it('group inputs are capped at the server limit of 40', () => {
      setup();
      fireEvent.click(screen.getByRole('button', { name: /Add link/ }));
      expect((screen.getByLabelText('Shortcut group') as HTMLInputElement).maxLength).toBe(40);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', { name: /Edit/ }));
      expect((screen.getByLabelText('Group of Item03') as HTMLInputElement).maxLength).toBe(40);
    });

    it('mobile: Escape closes the open form first and leaves the sheet open', () => {
      mocks.isMobile = true;
      const { onClose } = setup();
      fireEvent.click(screen.getByRole('button', { name: /Add link/ }));
      expect(screen.getByLabelText('Shortcut name')).toBeTruthy();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.queryByLabelText('Shortcut name')).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('Add this page defaults the group field to the active tab', () => {
      setup('/schedule');
      clickTab('Church');
      fireEvent.click(screen.getByRole('button', { name: /Add this page/ }));
      expect((screen.getByLabelText('Shortcut group') as HTMLInputElement).value).toBe('Church');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(mocks.add.mutate.mock.calls[0][0]).toMatchObject({ type: 'page', group: 'Church' });
    });
  });

  describe('surface', () => {
    it('mobile renders the bottom sheet and does not focus the search box', async () => {
      mocks.isMobile = true;
      setup();
      const dialog = screen.getByRole('dialog', { name: 'Quick shortcuts' });
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      await new Promise((r) => setTimeout(r, 20));
      expect(document.activeElement).not.toBe(search());
    });

    it('desktop focuses the search box', async () => {
      setup();
      await waitFor(() => expect(document.activeElement).toBe(search()));
    });

    it('desktop popover sits at z-index 9999 and fits a narrow window', () => {
      window.innerWidth = 390;
      window.dispatchEvent(new Event('resize'));
      setup();
      const dialog = screen.getByRole('dialog', { name: 'Quick shortcuts' });
      expect(dialog.style.zIndex).toBe('9999');
      expect(parseFloat(dialog.style.width)).toBeLessThanOrEqual(390 - 16);
      expect(dialog.getAttribute('aria-modal')).toBeNull();
    });
  });
});
