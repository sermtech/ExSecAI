import { describe, it, expect } from 'vitest';
import { toTerminalInput } from './terminal-dictation';

describe('toTerminalInput', () => {
  it('passes an ordinary spoken command through', () => {
    expect(toTerminalInput('git status')).toBe('git status');
  });

  it('trims surrounding whitespace', () => {
    expect(toTerminalInput('  npm test  ')).toBe('npm test');
  });

  it('collapses runs of whitespace to a single space', () => {
    expect(toTerminalInput('git   commit    -m')).toBe('git commit -m');
  });

  // THE guarantee. Everything else here is tidiness; this is why the function
  // exists: a carriage return typed into a PTY RUNS whatever is on the line.
  it('never returns a carriage return or a newline', () => {
    expect(toTerminalInput('ls\rrm -rf /')).toBe('ls rm -rf /');
    expect(toTerminalInput('ls\nrm -rf /')).toBe('ls rm -rf /');
    expect(toTerminalInput('ls\r\nrm -rf /')).toBe('ls rm -rf /');
  });

  // A line break becomes a SPACE, never nothing: joining the two sides would
  // silently invent a different word ("statusls" from "git status\nls").
  it('separates the two sides of a line break rather than joining them', () => {
    expect(toTerminalInput('git status\nls')).toBe('git status ls');
  });

  it('strips control characters, including the ESC that starts an ANSI sequence', () => {
    expect(toTerminalInput('echo \x1b[31mred\x1b[0m')).toBe('echo [31mred[0m');
    expect(toTerminalInput('a\tb')).toBe('a b');
    expect(toTerminalInput('a\x00b')).toBe('ab');
    expect(toTerminalInput('a\x7fb')).toBe('ab');
  });

  it('returns nothing for an empty or whitespace-only transcript', () => {
    expect(toTerminalInput('')).toBe('');
    expect(toTerminalInput('   ')).toBe('');
    expect(toTerminalInput('\n\r\t')).toBe('');
  });

  it('keeps the punctuation a shell actually uses', () => {
    expect(toTerminalInput('cat ./a-b_c.txt | grep "x" > /tmp/out')).toBe(
      'cat ./a-b_c.txt | grep "x" > /tmp/out',
    );
  });
});
