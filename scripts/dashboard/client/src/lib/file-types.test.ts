import { describe, it, expect } from 'vitest';
import { FileImage, FileCode, FileType, FileText, FileVideo, FileAudio, FileArchive, File as FileIcon } from 'lucide-react';
import {
  FILE_KIND_EXTENSIONS, FILE_KINDS, kindFromName, isEditableKind, parseFileKind,
  iconForName, iconForKind, kindLabel, readFileContent,
} from './file-types';

describe('FILE_KIND_EXTENSIONS', () => {
  it('has a table for every kind, each sorted, lowercase and without a dot', () => {
    for (const kind of FILE_KINDS) {
      const exts = FILE_KIND_EXTENSIONS[kind];
      expect(exts.length).toBeGreaterThan(0);
      expect([...exts].sort()).toEqual(exts);
      for (const e of exts) expect(e).toMatch(/^[a-z0-9]+$/);
    }
  });

  it('never puts one extension in two kinds', () => {
    const seen = new Map<string, string>();
    for (const kind of FILE_KINDS) {
      for (const e of FILE_KIND_EXTENSIONS[kind]) {
        expect(seen.get(e), `${e} is in ${seen.get(e)} and ${kind}`).toBeUndefined();
        seen.set(e, kind);
      }
    }
  });
});

describe('kindFromName', () => {
  it('maps each contract kind', () => {
    expect(kindFromName('notes.md')).toBe('markdown');
    expect(kindFromName('Photo.JPG')).toBe('image');
    expect(kindFromName('a/b/book.pdf')).toBe('pdf');
    expect(kindFromName('clip.mp4')).toBe('video');
    expect(kindFromName('song.mp3')).toBe('audio');
    expect(kindFromName('app.ts')).toBe('text');
    expect(kindFromName('rows.jsonl')).toBe('text');
    expect(kindFromName('report.docx')).toBe('binary');
  });

  it('returns null for an unknown or missing extension (the server sniffs those)', () => {
    expect(kindFromName('blob.qqq')).toBeNull();
    expect(kindFromName('Makefile')).toBeNull();
    expect(kindFromName('.env')).toBeNull();
    expect(kindFromName('a.b/c')).toBeNull();
    expect(kindFromName('a/b.tar.gz')).toBe('binary');
  });
});

describe('isEditableKind', () => {
  it('is true only for text and markdown', () => {
    expect(FILE_KINDS.filter(isEditableKind)).toEqual(['text', 'markdown']);
  });
});

describe('parseFileKind', () => {
  it('accepts every kind and throws on anything else', () => {
    for (const k of FILE_KINDS) expect(parseFileKind(k)).toBe(k);
    expect(() => parseFileKind('code')).toThrow(/code/);
    expect(() => parseFileKind(undefined)).toThrow();
  });
});

describe('icons and labels', () => {
  it('picks an icon per kind, with a plain file for unknown names', () => {
    expect(iconForName('logo.png')).toBe(FileImage);
    expect(iconForName('app.ts')).toBe(FileCode);
    expect(iconForName('notes.md')).toBe(FileType);
    expect(iconForName('book.pdf')).toBe(FileText);
    expect(iconForName('clip.mov')).toBe(FileVideo);
    expect(iconForName('song.flac')).toBe(FileAudio);
    expect(iconForName('a.zip')).toBe(FileArchive);
    expect(iconForName('data.qqq')).toBe(FileIcon);
    expect(iconForKind('video')).toBe(FileVideo);
  });

  it('labels every kind', () => {
    for (const k of FILE_KINDS) expect(kindLabel(k)).toMatch(/\S/);
  });
});

describe('readFileContent (the content-route boundary)', () => {
  const meta = { path: 'a', size: 1, modified: '2026-10-01T00:00:00.000Z' };
  it('keeps the text of an editable kind', () => {
    expect(readFileContent({ ...meta, fileType: 'markdown', content: '# x' }))
      .toEqual({ ...meta, fileType: 'markdown', content: '# x' });
  });
  it('drops any bytes a non-editable kind carried, so none can reach an editor', () => {
    expect(readFileContent({ ...meta, fileType: 'image', binary: true, content: 'garbage' }))
      .toEqual({ ...meta, fileType: 'image' });
  });
  it('throws on an unknown kind or an editable kind with no text', () => {
    expect(() => readFileContent({ ...meta, fileType: 'code', content: '' })).toThrow(/code/);
    expect(() => readFileContent({ ...meta, fileType: 'text', content: null })).toThrow(/content/);
    expect(() => readFileContent(null)).toThrow();
  });
});
