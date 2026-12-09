import { describe, it, expect } from 'vitest';
import { toolKindOf, toolInputSummary } from './tool-renderers';

describe('toolKindOf', () => {
  it('maps pi tool names', () => {
    expect(toolKindOf('bash')).toBe('shell');
    expect(toolKindOf('read')).toBe('file-read');
    expect(toolKindOf('write')).toBe('file-write');
    expect(toolKindOf('edit')).toBe('file-edit');
    expect(toolKindOf('ls')).toBe('list');
    expect(toolKindOf('grep')).toBe('search');
    expect(toolKindOf('find')).toBe('search');
  });

  it('maps Claude Code tool names, case-insensitively', () => {
    expect(toolKindOf('Bash')).toBe('shell');
    expect(toolKindOf('Read')).toBe('file-read');
    expect(toolKindOf('Write')).toBe('file-write');
    expect(toolKindOf('Edit')).toBe('file-edit');
    expect(toolKindOf('MultiEdit')).toBe('file-edit');
    expect(toolKindOf('LS')).toBe('list');
    expect(toolKindOf('Glob')).toBe('list');
    expect(toolKindOf('Grep')).toBe('search');
  });

  it('falls back to generic for an unknown tool name', () => {
    expect(toolKindOf('some_future_tool')).toBe('generic');
  });

  it('never throws on odd input', () => {
    expect(toolKindOf(null)).toBe('generic');
    expect(toolKindOf(undefined)).toBe('generic');
    expect(toolKindOf('')).toBe('generic');
    expect(toolKindOf(42)).toBe('generic');
    expect(toolKindOf(['bash'])).toBe('generic');
  });
});

describe('toolInputSummary', () => {
  it('summarizes a shell command', () => {
    expect(toolInputSummary('shell', { command: 'ls -la' })).toBe('ls -la');
  });

  it('summarizes a file path for every file kind, trying common key names', () => {
    expect(toolInputSummary('file-read', { path: '/a/b.txt' })).toBe('/a/b.txt');
    expect(toolInputSummary('file-write', { file_path: '/a/b.txt' })).toBe('/a/b.txt');
    expect(toolInputSummary('file-edit', { filePath: '/a/b.txt' })).toBe('/a/b.txt');
    expect(toolInputSummary('list', { path: '/a' })).toBe('/a');
  });

  it('summarizes a search pattern', () => {
    expect(toolInputSummary('search', { pattern: 'TODO' })).toBe('TODO');
    expect(toolInputSummary('search', { query: 'TODO' })).toBe('TODO');
  });

  it('falls back to compact JSON for generic input or an unmatched shape', () => {
    expect(toolInputSummary('generic', { foo: 'bar' })).toBe('{"foo":"bar"}');
    expect(toolInputSummary('shell', { notCommand: 1 })).toBe('{"notCommand":1}');
  });

  it('truncates a long summary', () => {
    const long = 'x'.repeat(500);
    const result = toolInputSummary('shell', { command: long });
    expect(result.length).toBeLessThan(500);
    expect(result.endsWith('...')).toBe(true);
  });

  it('never throws on odd input: null, a string, an array, a circular object', () => {
    expect(() => toolInputSummary('shell', null)).not.toThrow();
    expect(toolInputSummary('shell', null)).toBe('');
    expect(() => toolInputSummary('shell', 'raw string')).not.toThrow();
    expect(() => toolInputSummary('generic', [1, 2, 3])).not.toThrow();
    expect(() => toolInputSummary('generic', 42)).not.toThrow();

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => toolInputSummary('generic', circular)).not.toThrow();
  });
});

describe('chat_control', () => {
  it('is its own kind, including the Claude lane prefixed name', () => {
    expect(toolKindOf('chat_control')).toBe('chat-control');
    expect(toolKindOf('mcp__pi__chat_control')).toBe('chat-control');
  });

  it('summarises each action', () => {
    expect(toolInputSummary('chat-control', { action: 'new_chat' })).toBe('fresh chat after this reply');
    expect(toolInputSummary('chat-control', { action: 'new_chat', carry_summary: 's' })).toBe('fresh chat after this reply (with summary)');
    expect(toolInputSummary('chat-control', { action: 'rewind' })).toBe('rewind 1 after this reply');
    expect(toolInputSummary('chat-control', { action: 'rewind', count: 3 })).toBe('rewind 3 after this reply');
    expect(toolInputSummary('chat-control', { action: 'fork', carry_summary: 's' })).toBe('fork after this reply (with summary)');
  });
});
