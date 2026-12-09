// @vitest-environment jsdom
/**
 * CODE-16: the Delete file / Delete folder confirmation opened with focus on
 * the red button, so a reflexive Enter deleted. A destructive confirmation
 * now focuses Cancel; a prompt still focuses its field.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { FileActionDialog, type FileActionDialogState } from './FileActionDialog';

afterEach(cleanup);

const base = (over: Partial<FileActionDialogState>): FileActionDialogState => ({
  nonce: 1, kind: 'confirm', title: 'Delete folder', confirmLabel: 'Delete folder', onConfirm: vi.fn(), ...over,
});

describe('FileActionDialog focus', () => {
  it('a destructive confirm focuses Cancel, not the red button', () => {
    render(<FileActionDialog state={base({ danger: true, message: 'Delete "src"? This cannot be undone.' })} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  });

  it('a prompt focuses its text field', () => {
    render(<FileActionDialog state={base({ kind: 'prompt', title: 'Rename', confirmLabel: 'Rename', initialValue: 'a.txt' })} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Rename' }));
  });
});
