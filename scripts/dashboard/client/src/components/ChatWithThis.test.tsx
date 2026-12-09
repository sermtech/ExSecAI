// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { ChatWithThis } from './ChatWithThis';

const triggerChat = vi.fn();
vi.mock('../hooks/useChatTrigger', () => ({ useChatTrigger: () => ({ triggerChat }) }));

afterEach(cleanup);

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('ChatWithThis owns its hit layer (callers no longer pass it)', () => {
  it('the labelled button is 44px tall on a finger with a square hit layer', () => {
    render(<ChatWithThis context="ctx" />);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining([
      'relative', 'before:absolute', 'before:-inset-px', 'coarse:min-h-11',
    ]));
  });

  it('the compact icon button is 24px with a mouse and 44x44 on a finger', () => {
    render(<ChatWithThis context="ctx" compact />);
    expect(cls(screen.getByRole('button'))).toEqual(expect.arrayContaining([
      'relative', 'before:absolute', 'before:-inset-px',
      'fine:min-w-6', 'fine:min-h-6', 'coarse:min-w-11', 'coarse:min-h-11',
    ]));
  });

  it('seeds the chat with its context without sending', () => {
    render(<ChatWithThis context="ctx" />);
    fireEvent.click(screen.getByRole('button'));
    expect(triggerChat).toHaveBeenCalledWith('ctx', { autoSend: false });
  });
});
