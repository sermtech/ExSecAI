import { describe, it, expect } from 'vitest';
import { BOARD_NAMESPACE, boardTag, countByKind, readBoardTag } from './board-custom-data';

const at = 1_758_240_000_000;

describe('boardTag / readBoardTag', () => {
  it('round-trips a tag through the element field Excalidraw preserves', () => {
    const element = { id: 'a', type: 'rectangle', ...boardTag({ kind: 'link-card', createdAt: at, title: 'Skeletons', url: 'https://docs.excalidraw.com/' }) };
    expect(element.customData[BOARD_NAMESPACE]).toBeDefined();
    expect(readBoardTag(element)).toEqual({ kind: 'link-card', createdAt: at, title: 'Skeletons', url: 'https://docs.excalidraw.com/' });
  });

  it('omits the optional fields it was not given, rather than writing undefined into the scene', () => {
    expect(readBoardTag({ ...boardTag({ kind: 'note', createdAt: at }) })).toEqual({ kind: 'note', createdAt: at });
  });

  it('namespaces itself so a foreign writer on the same element is left alone', () => {
    const element = { customData: { someOtherTool: { kind: 'whatever' }, ...boardTag({ kind: 'note', createdAt: at }).customData } };
    expect(readBoardTag(element)?.kind).toBe('note');
    expect((element.customData as Record<string, unknown>).someOtherTool).toEqual({ kind: 'whatever' });
  });

  it('reads an unknown or malformed tag as untagged', () => {
    expect(readBoardTag(null)).toBeNull();
    expect(readBoardTag({ id: 'a' })).toBeNull();
    expect(readBoardTag({ customData: 'nope' })).toBeNull();
    expect(readBoardTag({ customData: { [BOARD_NAMESPACE]: { kind: 'spreadsheet', createdAt: at } } })).toBeNull();
    expect(readBoardTag({ customData: { [BOARD_NAMESPACE]: { kind: 'note' } } })).toBeNull();
    expect(readBoardTag({ customData: { [BOARD_NAMESPACE]: { kind: 'note', createdAt: 'yesterday' } } })).toBeNull();
  });
});

describe('countByKind', () => {
  it('counts the tagged elements and skips tombstones', () => {
    const elements = [
      { ...boardTag({ kind: 'note', createdAt: at }) },
      { ...boardTag({ kind: 'note', createdAt: at }) },
      { ...boardTag({ kind: 'video', createdAt: at, url: 'https://youtu.be/x' }) },
      { isDeleted: true, ...boardTag({ kind: 'note', createdAt: at }) },
      { id: 'plain-rectangle', type: 'rectangle' },
    ];
    expect(countByKind(elements)).toEqual({ note: 2, 'link-card': 0, video: 1 });
  });

  it('returns a zeroed record for an empty board rather than an empty object', () => {
    expect(countByKind([])).toEqual({ note: 0, 'link-card': 0, video: 0 });
  });
});
