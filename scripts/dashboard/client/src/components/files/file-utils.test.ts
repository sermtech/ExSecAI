import { describe, it, expect } from 'vitest';
import {
  extOf, getParentPath,
  formatSize, formatModified, fileKind, sortNodes, nextTypeaheadIndex,
} from './file-utils';
import type { FileTreeNode } from '../../lib/types';

describe('extOf', () => {
  it('returns the lowercased extension', () => {
    expect(extOf('Report.PDF')).toBe('pdf');
    expect(extOf('a/b/c.Tsx')).toBe('tsx');
  });
  it('treats dotfiles and extensionless names as having no extension', () => {
    expect(extOf('.env')).toBe('');
    expect(extOf('Makefile')).toBe('');
  });
});

describe('getParentPath', () => {
  it('returns the parent directory or empty for top-level', () => {
    expect(getParentPath('TASKS/SELF/heartbeat.md')).toBe('TASKS/SELF');
    expect(getParentPath('CLAUDE.md')).toBe('');
  });
});

describe('formatSize', () => {
  it('formats bytes/KB/MB and unknown', () => {
    expect(formatSize(undefined)).toBe('--');
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(512)).toBe('512 B');
    expect(formatSize(1536)).toBe('1.5 KB');
    expect(formatSize(1024 * 1024)).toBe('1.0 MB');
  });
});

describe('formatModified', () => {
  it('returns -- for missing or invalid', () => {
    expect(formatModified(undefined)).toBe('--');
    expect(formatModified('not-a-date')).toBe('--');
  });
  it('returns a non-empty string with the year for a valid ISO date', () => {
    const out = formatModified('2026-06-24T08:00:00.000Z');
    expect(out).toContain('2026');
  });
});

describe('fileKind', () => {
  it('labels folders and known/unknown files', () => {
    expect(fileKind({ name: 'TASKS', type: 'directory' })).toBe('Folder');
    expect(fileKind({ name: 'a.md', type: 'file' })).toBe('Markdown Document');
    expect(fileKind({ name: 'a.ts', type: 'file' })).toBe('TypeScript');
    expect(fileKind({ name: 'a.xyz', type: 'file' })).toBe('XYZ File');
    expect(fileKind({ name: 'Makefile', type: 'file' })).toBe('File');
  });
});

describe('sortNodes', () => {
  it('puts directories first, then sorts each group naturally', () => {
    const nodes: FileTreeNode[] = [
      { name: 'zeta.md', path: 'zeta.md', type: 'file' },
      { name: 'Work', path: 'Work', type: 'directory' },
      { name: 'alpha.md', path: 'alpha.md', type: 'file' },
      { name: 'agents', path: 'agents', type: 'directory' },
      { name: 'file10.md', path: 'file10.md', type: 'file' },
      { name: 'file2.md', path: 'file2.md', type: 'file' },
    ];
    expect(sortNodes(nodes).map(n => n.name)).toEqual([
      'agents', 'Work', 'alpha.md', 'file2.md', 'file10.md', 'zeta.md',
    ]);
  });
  it('does not mutate the input array', () => {
    const nodes: FileTreeNode[] = [
      { name: 'b', path: 'b', type: 'file' },
      { name: 'a', path: 'a', type: 'file' },
    ];
    sortNodes(nodes);
    expect(nodes.map(n => n.name)).toEqual(['b', 'a']);
  });

  const mixed: FileTreeNode[] = [
    { name: 'Work', path: 'Work', type: 'directory' },
    { name: 'big.bin', path: 'big.bin', type: 'file', size: 9000, modified: '2026-01-01T00:00:00Z' },
    { name: 'small.txt', path: 'small.txt', type: 'file', size: 10, modified: '2026-06-01T00:00:00Z' },
    { name: 'agents', path: 'agents', type: 'directory' },
    { name: 'mid.md', path: 'mid.md', type: 'file', size: 500, modified: '2026-03-01T00:00:00Z' },
  ];

  it('keeps directories first regardless of key/direction', () => {
    const out = sortNodes(mixed, { key: 'size', dir: 'desc' });
    expect(out.slice(0, 2).every(n => n.type === 'directory')).toBe(true);
  });

  it('sorts files by size ascending and descending', () => {
    const asc = sortNodes(mixed, { key: 'size', dir: 'asc' }).filter(n => n.type === 'file').map(n => n.name);
    expect(asc).toEqual(['small.txt', 'mid.md', 'big.bin']);
    const desc = sortNodes(mixed, { key: 'size', dir: 'desc' }).filter(n => n.type === 'file').map(n => n.name);
    expect(desc).toEqual(['big.bin', 'mid.md', 'small.txt']);
  });

  it('sorts files by modified date', () => {
    const asc = sortNodes(mixed, { key: 'modified', dir: 'asc' }).filter(n => n.type === 'file').map(n => n.name);
    expect(asc).toEqual(['big.bin', 'mid.md', 'small.txt']);
  });

  it('falls back to name as a stable tiebreaker', () => {
    const same: FileTreeNode[] = [
      { name: 'b.txt', path: 'b.txt', type: 'file', size: 100 },
      { name: 'a.txt', path: 'a.txt', type: 'file', size: 100 },
    ];
    expect(sortNodes(same, { key: 'size', dir: 'asc' }).map(n => n.name)).toEqual(['a.txt', 'b.txt']);
  });
});

describe('nextTypeaheadIndex', () => {
  const names = ['Apple', 'Banana', 'apricot', 'Cherry'];
  it('finds the next match forward, case-insensitively', () => {
    expect(nextTypeaheadIndex(names, 'a', -1)).toBe(0);
    expect(nextTypeaheadIndex(names, 'a', 0)).toBe(2);
    expect(nextTypeaheadIndex(names, 'ap', -1)).toBe(0);
  });
  it('wraps around', () => {
    expect(nextTypeaheadIndex(names, 'a', 2)).toBe(0);
  });
  it('returns -1 for no match or empty query', () => {
    expect(nextTypeaheadIndex(names, 'z', -1)).toBe(-1);
    expect(nextTypeaheadIndex(names, '', 0)).toBe(-1);
  });
});
