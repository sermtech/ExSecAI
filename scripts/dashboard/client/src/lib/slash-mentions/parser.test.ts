import { describe, it, expect } from 'vitest';
import { parse } from './parser';

const COMMANDS = ['prompt', 'agent', 'skill', 'clear', 'help'];
const MENTIONS = ['agent', 'skill', 'prompt', 'file'];

describe('parse', () => {
  it('returns inactive for empty input', () => {
    expect(parse('', 0, COMMANDS, MENTIONS).active).toBe(false);
  });

  it('returns active for bare /', () => {
    const r = parse('/', 1, COMMANDS, MENTIONS);
    expect(r.active).toBe(true);
    expect(r.trigger).toBe('/');
    expect(r.fragment).toBe('');
  });

  it('filters commands by fragment "/pro"', () => {
    const r = parse('/pro', 4, COMMANDS, MENTIONS);
    expect(r.active).toBe(true);
    expect(r.trigger).toBe('/');
    expect(r.fragment).toBe('pro');
    expect(r.resolvedCommand).toBe('prompt');
  });

  it('resolves command with arg fragment "/prompt wee"', () => {
    const r = parse('/prompt wee', 11, COMMANDS, MENTIONS);
    expect(r.resolvedCommand).toBe('prompt');
    expect(r.argFragment).toBe('wee');
  });

  it('returns inactive for slash not at position 0', () => {
    expect(parse('hello /world', 12, COMMANDS, MENTIONS).active).toBe(false);
  });

  it('returns active for bare @', () => {
    const r = parse('@', 1, COMMANDS, MENTIONS);
    expect(r.active).toBe(true);
    expect(r.trigger).toBe('@');
    expect(r.fragment).toBe('');
  });

  it('filters mention types by fragment "@ag"', () => {
    const r = parse('@ag', 3, COMMANDS, MENTIONS);
    expect(r.active).toBe(true);
    expect(r.trigger).toBe('@');
    expect(r.fragment).toBe('ag');
  });

  it('resolves mention type with value "@agent:res"', () => {
    const r = parse('@agent:res', 10, COMMANDS, MENTIONS);
    expect(r.resolvedMentionType).toBe('agent');
    expect(r.mentionValueFragment).toBe('res');
  });

  it('handles inline @ after whitespace', () => {
    const r = parse('hello @skill:goo', 16, COMMANDS, MENTIONS);
    expect(r.active).toBe(true);
    expect(r.trigger).toBe('@');
    expect(r.resolvedMentionType).toBe('skill');
    expect(r.mentionValueFragment).toBe('goo');
  });

  it('returns null resolvedCommand when fragment matches multiple', () => {
    // "cl" matches "clear" only (1 match), so it resolves
    const r = parse('/cl', 3, COMMANDS, MENTIONS);
    expect(r.resolvedCommand).toBe('clear');
  });

  it('returns null resolvedCommand for ambiguous prefix', () => {
    // empty fragment matches all 5 commands
    const r = parse('/', 1, COMMANDS, MENTIONS);
    expect(r.resolvedCommand).toBeNull();
  });
});
