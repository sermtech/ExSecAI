import { describe, it, expect } from 'vitest';
import { PAGE_SIZES, pageCount, clampPage, pageBounds, playlistDisplayName } from './youtube-library-ui';

describe('pagination helpers', () => {
  it('offers 50/100/200 page sizes', () => {
    expect(PAGE_SIZES).toEqual([50, 100, 200]);
  });

  it('pageCount rounds up and is at least 1', () => {
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(120, 50)).toBe(3);
    expect(pageCount(100, 50)).toBe(2);
  });

  it('clampPage keeps the page within range', () => {
    expect(clampPage(0, 120, 50)).toBe(1);
    expect(clampPage(99, 120, 50)).toBe(3);
    expect(clampPage(2, 120, 50)).toBe(2);
  });

  it('pageBounds converts a 1-based page to offset/limit', () => {
    expect(pageBounds(1, 50)).toEqual({ offset: 0, limit: 50 });
    expect(pageBounds(3, 50)).toEqual({ offset: 100, limit: 50 });
  });
});

describe('playlistDisplayName', () => {
  it('prefers the custom label, then title, then the id', () => {
    expect(playlistDisplayName({ label: 'Mine', title: 'T', playlistId: 'PL1' })).toBe('Mine');
    expect(playlistDisplayName({ label: null, title: 'T', playlistId: 'PL1' })).toBe('T');
    expect(playlistDisplayName({ label: null, title: '', playlistId: 'PL1' })).toBe('PL1');
  });
});
