// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { ConfirmDialog } from './ConfirmDialog';

afterEach(cleanup);

describe('ConfirmDialog', () => {
  it('renders through a portal on document.body, so its scrim covers the whole viewport (LIBA-07)', () => {
    const { container } = render(
      <div style={{ transform: 'translateZ(0)' }}>
        <ConfirmDialog title="Delete folder?" message="It goes for good." confirmLabel="Delete folder" onConfirm={() => {}} onClose={() => {}} />
      </div>,
    );
    const dialog = screen.getByRole('alertdialog', { name: 'Delete folder?' });
    expect(container.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
  });

  // The trap focuses the first focusable control, so the reversible choice
  // must come first: a blind Enter cancels (CODE-16 shape).
  it('puts Cancel before the destructive action', () => {
    render(<ConfirmDialog title="Delete folder?" message="m" confirmLabel="Delete folder" onConfirm={() => {}} onClose={() => {}} />);
    const buttons = screen.getAllByRole('button').map(b => b.textContent?.trim());
    expect(buttons).toEqual(['Cancel', 'Delete folder']);
  });
});
