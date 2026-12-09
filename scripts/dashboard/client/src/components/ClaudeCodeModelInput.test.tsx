// @vitest-environment jsdom
/**
 * Touch sizing for the Claude Code model chips (design rule H2): 44px on a
 * finger, unchanged with a mouse, and the callbacks unchanged.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ClaudeCodeModelInput from './ClaudeCodeModelInput';

afterEach(cleanup);
const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
const CHIPS = ['Claude Code default', 'sonnet', 'opus', 'haiku', 'Custom...'];

describe('ClaudeCodeModelInput', () => {
  it.each([false, true])('every chip is 44px on touch with a square hit layer (compact=%s)', (compact) => {
    render(<ClaudeCodeModelInput value={null} onChange={() => {}} compact={compact} />);
    for (const name of CHIPS) {
      const chip = screen.getByRole('button', { name });
      expect(cls(chip)).toEqual(expect.arrayContaining([
        compact ? 'py-1' : 'py-1.5', 'coarse:min-h-11', 'relative', 'before:absolute', 'before:-inset-px',
      ]));
    }
  });

  it('marks the chosen chip pressed', () => {
    render(<ClaudeCodeModelInput value="opus" onChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'opus' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'sonnet' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('reports the same values as before: preset, default, custom text', () => {
    const got: (string | null)[] = [];
    render(<ClaudeCodeModelInput value="opus" onChange={v => got.push(v)} />);
    fireEvent.click(screen.getByRole('button', { name: 'haiku' }));
    fireEvent.click(screen.getByRole('button', { name: 'Claude Code default' }));
    fireEvent.click(screen.getByRole('button', { name: 'Custom...' }));
    const input = screen.getByRole('textbox', { name: 'Custom Claude Code model' });
    expect(cls(input)).toEqual(expect.arrayContaining(['text-body', 'coarse:text-lead', 'coarse:min-h-11']));
    fireEvent.change(input, { target: { value: ' claude-x ' } });
    fireEvent.change(input, { target: { value: '  ' } });
    expect(got).toEqual(['haiku', null, 'claude-x', null]);
  });
});
