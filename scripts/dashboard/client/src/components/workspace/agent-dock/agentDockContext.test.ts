import { describe, it, expect } from 'vitest';
import { dockContextChips, type StagedContext } from './agentDockContext';

describe('dockContextChips', () => {
  it('labels a card context as "card: <title>"', () => {
    const staged: StagedContext[] = [{ kind: 'card', id: 'w1', title: 'Quiz' }];
    expect(dockContextChips(staged)).toEqual([{ id: 'w1', label: 'card: Quiz' }]);
  });

  it('labels a space context as "space: <title>"', () => {
    const staged: StagedContext[] = [{ kind: 'space', id: 'sp1', title: 'Canvas' }];
    expect(dockContextChips(staged)).toEqual([{ id: 'sp1', label: 'space: Canvas' }]);
  });

  it('returns an empty array when nothing is staged', () => {
    expect(dockContextChips([])).toEqual([]);
  });

  it('maps multiple staged items in order', () => {
    const staged: StagedContext[] = [
      { kind: 'card', id: 'w1', title: 'Quiz' },
      { kind: 'space', id: 'sp1', title: 'Canvas' },
    ];
    expect(dockContextChips(staged)).toEqual([
      { id: 'w1', label: 'card: Quiz' },
      { id: 'sp1', label: 'space: Canvas' },
    ]);
  });
});
