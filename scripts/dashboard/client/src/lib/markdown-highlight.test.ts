import { describe, it, expect } from 'vitest';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { Highlight } from './markdown-highlight';

/**
 * `==text==` is a highlight only when the `==` touch the text, the flanking
 * rule GFM uses for `~~`. Chat replies are full of `a == b`, and the same
 * syntax renders in MarkdownView, so a loose rule would light up prose.
 */
const parser = markdown({ base: markdownLanguage, extensions: [Highlight] }).language.parser;

function highlights(doc: string): string[] {
  const found: string[] = [];
  parser.parse(doc).iterate({
    enter: (n) => { if (n.name === 'Highlight') found.push(doc.slice(n.from, n.to)); },
  });
  return found;
}

function marks(doc: string): string[] {
  const found: string[] = [];
  parser.parse(doc).iterate({
    enter: (n) => { if (n.name === 'HighlightMark') found.push(`${n.from}-${n.to}`); },
  });
  return found;
}

describe('Highlight (==text==)', () => {
  it('parses a highlight with its two marks', () => {
    expect(highlights('remember ==this== today')).toEqual(['==this==']);
    expect(marks('remember ==this== today')).toEqual(['9-11', '15-17']);
  });

  it('allows inline markup inside', () => {
    expect(highlights('==**bold** inside==')).toEqual(['==**bold** inside==']);
  });

  it('finds two on one line', () => {
    expect(highlights('==a== and ==b==')).toEqual(['==a==', '==b==']);
  });

  it('does NOT highlight comparisons in prose', () => {
    expect(highlights('a == b')).toEqual([]);
    expect(highlights('if a == b and c == d')).toEqual([]);
    expect(highlights('== spaced ==')).toEqual([]);
  });

  it('does NOT treat three equals signs as a delimiter', () => {
    expect(highlights('a === b === c')).toEqual([]);
  });

  it('leaves code alone', () => {
    expect(highlights('`code ==x==`')).toEqual([]);
    expect(highlights('```\n==x==\n```\n')).toEqual([]);
  });
});
