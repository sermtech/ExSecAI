import { describe, it, expect } from 'vitest';
import { mentionAt, mentionCandidates, applyMention } from './room-mentions';

describe('mentionAt', () => {
  it('finds the @word the cursor is inside or just after', () => {
    expect(mentionAt('hello @mo', 9)).toEqual({ start: 6, query: 'mo' });
    expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionAt('a @money b', 8)).toEqual({ start: 2, query: 'money' });
  });
  it('is null when the cursor is not on a mention, and for an @ inside a word (an email)', () => {
    expect(mentionAt('hello world', 5)).toBeNull();
    expect(mentionAt('me@example.com', 14)).toBeNull();
    expect(mentionAt('@money done', 11)).toBeNull();
  });
});

describe('mentionCandidates', () => {
  const agents = { money: { name: 'Money' }, ministry: { name: 'Ministry' }, writer: { name: 'Family Writer' } };
  it('lists only seated participants matching the slug or the name start, in seat order', () => {
    expect(mentionCandidates('m', ['writer', 'money', 'ministry'], agents).map((c) => c.slug)).toEqual(['money', 'ministry']);
    expect(mentionCandidates('fam', ['writer', 'money'], agents).map((c) => c.slug)).toEqual(['writer']);
    expect(mentionCandidates('', ['money', 'ministry'], agents).map((c) => c.slug)).toEqual(['money', 'ministry']);
  });
  it('never offers someone who is not seated', () => {
    expect(mentionCandidates('chi', ['money'], agents)).toEqual([]);
  });
});

describe('applyMention', () => {
  it('replaces the typed @query with @slug and a space, and puts the cursor after it', () => {
    expect(applyMention('hello @mo and more', 9, { start: 6, query: 'mo' }, 'money')).toEqual({ text: 'hello @money and more', cursor: 13 });
  });
  it('at the end of the text', () => {
    expect(applyMention('@m', 2, { start: 0, query: 'm' }, 'money')).toEqual({ text: '@money ', cursor: 7 });
  });
});
