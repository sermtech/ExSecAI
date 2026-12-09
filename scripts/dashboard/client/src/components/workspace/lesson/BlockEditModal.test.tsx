// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, fireEvent } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import BlockEditModal from './BlockEditModal';
import type { Block } from '../../../lib/types/lesson';

// The modal calls useQuery (for the 'drawing' kind) so it needs a QueryClient,
// exactly as the app provides one at the root.
function render(props: Partial<Parameters<typeof BlockEditModal>[0]>) {
  const merged = { onSave: vi.fn(), onClose: vi.fn(), ...props } as Parameters<typeof BlockEditModal>[0];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(<QueryClientProvider client={qc}><BlockEditModal {...merged} /></QueryClientProvider>);
}

describe('BlockEditModal', () => {
  it('renders create mode for a paragraph with a textarea and the panel testid', () => {
    const markup = render({ kind: 'paragraph' });
    expect(markup).toContain('Add Paragraph');
    expect(markup).toContain('<textarea');
    expect(markup).toContain('data-testid="block-edit-modal"');
    expect(markup).toContain('data-testid="block-save"');
  });

  it('renders edit mode for a keyterms block with its term value', () => {
    const block: Block = { id: 'k1', kind: 'keyterms', terms: [{ term: 'A', def: 'a' }] };
    const markup = render({ block });
    expect(markup).toContain('Edit Key terms');
    expect(markup).toContain('value="A"');
    expect(markup).toContain('value="a"');
  });

  it('renders edit mode for a quiz block with the question and its options', () => {
    const block: Block = {
      id: 'q1',
      kind: 'quiz',
      question: 'What is 2+2?',
      options: [{ text: 'Three' }, { text: 'Four', correct: true }],
    };
    const markup = render({ block });
    expect(markup).toContain('Edit Quiz');
    expect(markup).toContain('value="What is 2+2?"');
    expect(markup).toContain('value="Three"');
    expect(markup).toContain('value="Four"');
  });

  it('renders create mode for a drawing with a drawing picker and link/embed hint', () => {
    const markup = render({ kind: 'drawing', workspaceId: 'fw-x' });
    expect(markup).toContain('Add Drawing');
    expect(markup).toContain('Select a drawing...');
    expect(markup).toContain('Embed a frozen snapshot');
  });

  it('renders edit mode for a link drawing block with its src selected', () => {
    const block: Block = { id: 'd1', kind: 'drawing', mode: 'link', src: 'architecture', title: 'Flow' };
    const markup = render({ block, workspaceId: 'fw-x' });
    expect(markup).toContain('Edit Drawing');
    expect(markup).toContain('value="Flow"');
  });
});

// The four toggles are ui/TouchCheckbox (a button with role=checkbox, 44px on a
// finger), not native 13px boxes; each must still drive what is saved.
describe('BlockEditModal toggles', () => {
  afterEach(cleanup);
  const mount = (props: Partial<Parameters<typeof BlockEditModal>[0]>) => {
    const onSave = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rtlRender(<QueryClientProvider client={qc}><BlockEditModal onSave={onSave} onClose={vi.fn()} {...props} /></QueryClientProvider>);
    return onSave;
  };
  const box = (name: string | RegExp, i = 0) => screen.getAllByRole('checkbox', { name })[i];

  it('quiz: correct marks and Multiple answers reach the save', () => {
    const onSave = mount({ block: { id: 'q1', kind: 'quiz', question: 'Q?', options: [{ text: 'A' }, { text: 'B', correct: true }] } });
    expect(box('correct', 0).tagName).toBe('BUTTON');
    expect(box('correct', 0).getAttribute('aria-checked')).toBe('false');
    expect(box('correct', 1).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(box('correct', 0));
    fireEvent.click(box('correct', 1));
    fireEvent.click(box('Multiple answers'));
    expect(box('Multiple answers').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByTestId('block-save'));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      options: [{ text: 'A', correct: true }, { text: 'B' }], multi: true,
    }));
  });

  it('list: Ordered reaches the save', () => {
    const onSave = mount({ block: { id: 'l1', kind: 'list', items: ['x'] } });
    expect(box('Ordered').getAttribute('aria-checked')).toBe('false');
    fireEvent.click(box('Ordered'));
    fireEvent.click(screen.getByTestId('block-save'));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ items: ['x'], ordered: true }));
  });

  it('drawing: the embed toggle flips the link/embed explanation', () => {
    mount({ kind: 'drawing', workspaceId: 'fw-x' });
    const embed = box(/Embed a frozen snapshot/);
    expect(embed.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/Linking keeps the lesson in sync/)).toBeTruthy();
    fireEvent.click(embed);
    expect(embed.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/Embed freezes the current scene/)).toBeTruthy();
  });
});
