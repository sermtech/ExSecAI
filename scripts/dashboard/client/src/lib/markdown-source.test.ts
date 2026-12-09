import { describe, it, expect } from 'vitest';
import { detectLineEnding, toEditorDoc, fromEditorDoc, roundTrips } from './markdown-source';

/**
 * The safety argument for editing markdown as prose is that the file on disk
 * is byte-identical to what it was. These are the rules that make that true.
 *
 * The one that is not obvious: CodeMirror joins its lines with "\n" whatever
 * it was handed, so a CRLF file loaded and read back comes out LF -- every
 * line ending in the file silently rewritten on the first save. 231 of this
 * repo's 1128 markdown files are CRLF, so that is not a hypothetical.
 */
describe('detectLineEnding', () => {
  it('recognises LF', () => expect(detectLineEnding('a\nb\nc')).toBe('\n'));
  it('recognises CRLF', () => expect(detectLineEnding('a\r\nb\r\nc')).toBe('\r\n'));
  it('calls a document with both mixed', () => expect(detectLineEnding('a\r\nb\nc')).toBe('mixed'));

  // A single line has no evidence either way; LF is the safe assumption
  // because appending a line to it cannot corrupt an ending that is not there.
  it('answers LF for a document with no line break at all', () => {
    expect(detectLineEnding('just one line')).toBe('\n');
    expect(detectLineEnding('')).toBe('\n');
  });

  it('treats a lone CR as mixed rather than guessing', () => {
    expect(detectLineEnding('a\rb\nc')).toBe('mixed');
  });
});

describe('round trip', () => {
  const cases: Array<[string, string]> = [
    ['LF', 'line one\nline two\n'],
    ['CRLF', 'line one\r\nline two\r\n'],
    ['no trailing newline', 'line one\nline two'],
    ['CRLF with no trailing newline', 'line one\r\nline two'],
    ['empty', ''],
    ['blank lines', 'a\n\n\nb\n'],
    ['CRLF blank lines', 'a\r\n\r\n\r\nb\r\n'],
    ['frontmatter', '---\nStatus: Pending\n---\n\n# Task\n'],
    ['CRLF frontmatter', '---\r\nStatus: Pending\r\n---\r\n\r\n# Task\r\n'],
    ['trailing spaces, which are a hard line break in markdown', 'a  \nb\n'],
    ['tabs inside a fenced block', '```\n\tindented\n```\n'],
    ['a BOM', '﻿# Heading\n'],
    ['unicode', '# Café — naïve\n'],
  ];

  for (const [name, text] of cases) {
    it(`is byte-identical: ${name}`, () => {
      const { doc, lineEnding } = toEditorDoc(text);
      expect(fromEditorDoc(doc, lineEnding)).toBe(text);
    });
  }

  it('hands the editor LF-only text, which is what CodeMirror will hold anyway', () => {
    expect(toEditorDoc('a\r\nb\r\n').doc).toBe('a\nb\n');
  });

  it('puts CRLF back on the way out', () => {
    expect(fromEditorDoc('a\nb\n', '\r\n')).toBe('a\r\nb\r\n');
  });

  // The exception, and it fails CLOSED: a file with both endings cannot be
  // restored from LF-only text plus one separator, so prose mode must decline
  // it and leave the user in the source editor, which preserves bytes exactly.
  it('refuses a mixed-ending document instead of normalising it', () => {
    expect(roundTrips('a\r\nb\nc')).toBe(false);
    expect(roundTrips('a\r\nb\r\n')).toBe(true);
    expect(roundTrips('a\nb\n')).toBe(true);
  });

  it('roundTrips agrees with actually doing it, on every case above', () => {
    for (const [, text] of cases) {
      const { doc, lineEnding } = toEditorDoc(text);
      expect(roundTrips(text)).toBe(fromEditorDoc(doc, lineEnding) === text);
    }
  });
});
