import { describe, it, expect } from 'vitest';
import {
  columnsFromSelection, previewFileFromSelection, breadcrumbFromSelection,
  selectAtDepth, goUp, deepestDirPath, type ColumnSelection,
} from './column-nav';
import type { FileTreeNode } from '../../lib/types';

const dir = (name: string, path: string): FileTreeNode => ({ name, path, type: 'directory' });
const file = (name: string, path: string): FileTreeNode => ({ name, path, type: 'file' });

const TASKS = dir('TASKS', 'TASKS');
const SELF = dir('SELF', 'TASKS/SELF');
const HEARTBEAT = file('heartbeat.md', 'TASKS/SELF/heartbeat.md');

describe('columnsFromSelection', () => {
  it('shows only the root column for an empty selection', () => {
    expect(columnsFromSelection([])).toEqual([{ dirPath: '', selectedPath: null }]);
  });

  it('appends a child column for a selected directory', () => {
    expect(columnsFromSelection([TASKS])).toEqual([
      { dirPath: '', selectedPath: 'TASKS' },
      { dirPath: 'TASKS', selectedPath: null },
    ]);
  });

  it('cascades through nested directories and stops at a selected file', () => {
    expect(columnsFromSelection([TASKS, SELF, HEARTBEAT])).toEqual([
      { dirPath: '', selectedPath: 'TASKS' },
      { dirPath: 'TASKS', selectedPath: 'TASKS/SELF' },
      { dirPath: 'TASKS/SELF', selectedPath: 'TASKS/SELF/heartbeat.md' },
    ]);
  });
});

describe('previewFileFromSelection', () => {
  it('returns the trailing file, or null when the leaf is a directory', () => {
    expect(previewFileFromSelection([TASKS, SELF, HEARTBEAT])).toBe(HEARTBEAT);
    expect(previewFileFromSelection([TASKS, SELF])).toBeNull();
    expect(previewFileFromSelection([])).toBeNull();
  });
});

describe('breadcrumbFromSelection', () => {
  it('prepends a root crumb and maps each selected node', () => {
    expect(breadcrumbFromSelection([TASKS, SELF])).toEqual([
      { name: 'Files', path: '' },
      { name: 'TASKS', path: 'TASKS' },
      { name: 'SELF', path: 'TASKS/SELF' },
    ]);
  });
});

describe('selectAtDepth', () => {
  it('truncates to the depth then appends (drill / re-select)', () => {
    const sel: ColumnSelection = [TASKS, SELF, HEARTBEAT];
    // re-selecting a sibling of SELF in column depth 1 drops the file leaf
    const work = dir('Work', 'TASKS/Work');
    expect(selectAtDepth(sel, 1, work)).toEqual([TASKS, work]);
  });
  it('selecting in the root column (depth 0) replaces the whole chain', () => {
    expect(selectAtDepth([TASKS, SELF], 0, dir('MEMORY', 'MEMORY'))).toEqual([dir('MEMORY', 'MEMORY')]);
  });
});

describe('goUp', () => {
  it('removes the deepest node', () => {
    expect(goUp([TASKS, SELF, HEARTBEAT])).toEqual([TASKS, SELF]);
    expect(goUp([])).toEqual([]);
  });
});

describe('deepestDirPath', () => {
  it('is the directory listed by the last visible column', () => {
    expect(deepestDirPath([])).toBe('');
    expect(deepestDirPath([TASKS])).toBe('TASKS');
    expect(deepestDirPath([TASKS, SELF, HEARTBEAT])).toBe('TASKS/SELF');
  });
});
