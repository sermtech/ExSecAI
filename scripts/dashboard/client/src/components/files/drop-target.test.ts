// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import {
  resolveDropDir, selectedDirKey, loadSelectedDir, saveSelectedDir, selectedDirForNode,
} from './drop-target';

describe('resolveDropDir', () => {
  it('uploads into a directory row itself', () => {
    expect(resolveDropDir({ path: 'docs', type: 'directory' }, '')).toBe('docs');
    expect(resolveDropDir({ path: 'src/lib/api', type: 'directory' }, 'other')).toBe('src/lib/api');
  });

  it('uploads into a file row parent directory', () => {
    expect(resolveDropDir({ path: 'docs/readme.md', type: 'file' }, '')).toBe('docs');
    expect(resolveDropDir({ path: 'a/b/c/notes.txt', type: 'file' }, 'x')).toBe('a/b/c');
  });

  it('targets the root for a top-level file row', () => {
    expect(resolveDropDir({ path: 'CLAUDE.md', type: 'file' }, 'docs')).toBe('');
  });

  it('falls to the selected folder for empty panel space', () => {
    expect(resolveDropDir(null, 'docs/plans')).toBe('docs/plans');
  });

  it('targets the root on empty space when nothing is selected', () => {
    expect(resolveDropDir(null, '')).toBe('');
  });
});

describe('selectedDirForNode', () => {
  it('selects a directory row itself and a file row parent', () => {
    expect(selectedDirForNode({ path: 'docs', type: 'directory' })).toBe('docs');
    expect(selectedDirForNode({ path: 'docs/readme.md', type: 'file' })).toBe('docs');
    expect(selectedDirForNode({ path: 'top.md', type: 'file' })).toBe('');
  });
});

describe('selectedDirKey', () => {
  it('keys the project scope and each workspace separately', () => {
    expect(selectedDirKey()).toBe('files.selectedDir.project');
    expect(selectedDirKey('ws-1')).toBe('files.selectedDir.ws.ws-1');
    expect(selectedDirKey('ws-1')).not.toBe(selectedDirKey('ws-2'));
    expect(selectedDirKey('ws-1')).not.toBe(selectedDirKey());
  });
});

describe('selected folder persistence', () => {
  beforeEach(() => { localStorage.clear(); });

  it('reads back what was saved, per scope', () => {
    saveSelectedDir('docs', 'ws-1');
    saveSelectedDir('TASKS/SELF');
    expect(loadSelectedDir('ws-1')).toBe('docs');
    expect(loadSelectedDir()).toBe('TASKS/SELF');
  });

  it('does not leak a selection between two workspaces', () => {
    saveSelectedDir('docs', 'ws-1');
    expect(loadSelectedDir('ws-2')).toBe('');
  });

  it('defaults to the root when nothing was ever saved', () => {
    expect(loadSelectedDir('ws-never')).toBe('');
    expect(loadSelectedDir()).toBe('');
  });

  it('persists the root selection as the root, not as absent', () => {
    saveSelectedDir('docs', 'ws-1');
    saveSelectedDir('', 'ws-1');
    expect(localStorage.getItem(selectedDirKey('ws-1'))).toBe('');
    expect(loadSelectedDir('ws-1')).toBe('');
  });
});
