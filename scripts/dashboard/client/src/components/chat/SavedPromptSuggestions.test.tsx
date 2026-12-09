// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Prompt } from '../../lib/types';

const q: { data: Prompt[] | undefined } = { data: undefined };
vi.mock('../../hooks/usePrompts', () => ({ usePrompts: () => ({ data: q.data }) }));
import SavedPromptSuggestions from './SavedPromptSuggestions';

afterEach(() => { cleanup(); q.data = undefined; });

const p = (id: string, text = `body of ${id}`, variables: string[] = []): Prompt =>
  ({ id, title: `Title ${id}`, text, folder: '', tags: [], variables, createdAt: '', updatedAt: '' });

const view = (onPick = vi.fn()) => render(<MemoryRouter><SavedPromptSuggestions onPick={onPick} /></MemoryRouter>);
const chips = () => screen.queryAllByRole('button').map((b) => b.textContent);

describe('SavedPromptSuggestions', () => {
  it('renders up to 3 chips titled with saved prompts that have no variables', () => {
    q.data = [p('a'), p('b'), p('c'), p('d'), p('v', 'x {{name}}', ['name'])];
    view();
    expect(chips()).toHaveLength(3);
    for (const t of chips()) expect(['Title a', 'Title b', 'Title c', 'Title d']).toContain(t);
  });

  it('a tap hands over the FULL prompt text, not the title, and sends nothing itself', () => {
    const long = 'line one\n' + 'x'.repeat(5000);
    q.data = [p('only', long)];
    const onPick = vi.fn();
    view(onPick);
    fireEvent.click(screen.getByRole('button', { name: /Title only/ }));
    expect(onPick).toHaveBeenCalledWith(long);
  });

  it('the hover title previews the first ~200 characters of the body', () => {
    q.data = [p('only', 'y'.repeat(500))];
    view();
    const title = screen.getByRole('button', { name: /Title only/ }).getAttribute('title') ?? '';
    expect(title.startsWith('y'.repeat(200))).toBe(true);
    expect(title.length).toBeLessThan(220);
  });

  it('does not reshuffle when the prompts list is refetched', () => {
    q.data = Array.from({ length: 20 }, (_, i) => p(String(i)));
    const { rerender } = view();
    const first = chips();
    for (let i = 0; i < 5; i++) {
      q.data = Array.from({ length: 20 }, (_, j) => p(String(j)));
      rerender(<MemoryRouter><SavedPromptSuggestions onPick={vi.fn()} /></MemoryRouter>);
      expect(chips()).toEqual(first);
    }
  });

  it('with no eligible prompts shows a link to the Prompts page and no chips', () => {
    q.data = [p('v', '{{a}}', ['a'])];
    view();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByRole('link', { name: /Save prompts on the Prompts page/ }).getAttribute('href')).toBe('/prompts');
  });

  it('renders nothing while the prompts are loading', () => {
    q.data = undefined;
    const { container } = view();
    expect(container.textContent).toBe('');
  });

  it('chips are 44px tall on touch and truncate a long title on one line', () => {
    q.data = [p('only')];
    view();
    const c = (screen.getByRole('button').getAttribute('class') ?? '').split(/\s+/);
    // A rounded-full chip needs the square before: layer, or WebKit's rounded
    // hit-test gives its corners to the parent and the phone gate fails.
    for (const k of ['coarse:min-h-11', 'coarse:min-w-11', 'before:-inset-px', 'truncate']) expect(c).toContain(k);
  });
});
