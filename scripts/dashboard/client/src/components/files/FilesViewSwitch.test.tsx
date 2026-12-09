// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import FilesViewSwitch from './FilesViewSwitch';

afterEach(cleanup);
const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('FilesViewSwitch', () => {
  it('is a named radiogroup that says which view is on and switches', () => {
    const onChange = vi.fn();
    render(<FilesViewSwitch view="tree" onChange={onChange} />);
    expect(screen.getByRole('radiogroup', { name: 'File view mode' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Tree' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Columns' }));
    expect(onChange).toHaveBeenCalledWith('columns');
  });

  it('keeps 28px segments for a mouse and gives a finger a 44px-tall, 48px-wide box', () => {
    render(<FilesViewSwitch view="columns" onChange={vi.fn()} compact />);
    for (const r of screen.getAllByRole('radio')) {
      expect(cls(r)).toEqual(expect.arrayContaining(['h-7', 'coarse:min-h-11', 'coarse:min-w-12']));
    }
  });
});
