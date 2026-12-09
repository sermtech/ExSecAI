// @vitest-environment jsdom
/**
 * LIBA-23: the prompt editor opens with the caret in Title, not on Close. The
 * focus trap moves focus to the first focusable (Close) in a passive effect, so
 * the field's focus must come from an effect declared after the trap.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import PromptEditorModal from './PromptEditorModal';

vi.mock('../hooks/useWorkspaces', () => ({
  useWorkspaces: () => ({ data: [{ id: 'w1', name: 'Church site' }] }),
}));

afterEach(cleanup);

describe('PromptEditorModal focus', () => {
  it('a new prompt opens with the caret in Title', () => {
    render(<PromptEditorModal isOpen prompt={null} folders={[]} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Title' }));
  });

  it('an existing prompt opens with the caret in Title too', () => {
    render(
      <PromptEditorModal
        isOpen
        prompt={{ id: 'p1', title: 'Standup', text: 'x', folder: 'General', tags: [], variables: [], createdAt: '', updatedAt: '' }}
        folders={['General']}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Title' }));
  });
});

describe('PromptEditorModal project and access', () => {
  const saved = { id: 'p1', title: 'Standup', text: 'x', folder: 'General', tags: [], variables: [], createdAt: '', updatedAt: '' };

  it('saves the chosen project with its access', () => {
    const onSave = vi.fn();
    render(<PromptEditorModal isOpen prompt={saved} folders={['General']} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Run inside'), { target: { value: 'w1' } });
    fireEvent.change(screen.getByLabelText('Access'), { target: { value: 'full' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ workspace: 'w1', access: 'full' }));
  });

  it('prefills from the prompt', () => {
    render(
      <PromptEditorModal isOpen prompt={{ ...saved, workspace: 'w1', access: 'full' }} folders={['General']} onSave={vi.fn()} onClose={vi.fn()} />,
    );
    expect((screen.getByLabelText('Run inside') as HTMLSelectElement).value).toBe('w1');
    expect((screen.getByLabelText('Access') as HTMLSelectElement).value).toBe('full');
  });

  it('clearing the project saves workspace as an empty string so the server clears it', () => {
    const onSave = vi.fn();
    render(
      <PromptEditorModal isOpen prompt={{ ...saved, workspace: 'w1', access: 'full' }} folders={['General']} onSave={onSave} onClose={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText('Run inside'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    const sent = onSave.mock.calls[0][0];
    expect(sent.workspace).toBe('');
    expect(sent.access).toBeUndefined();
  });
});
