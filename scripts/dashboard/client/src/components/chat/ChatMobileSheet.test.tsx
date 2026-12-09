// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ChatMobileSheet from './ChatMobileSheet';

afterEach(() => cleanup());

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button data-testid="trigger" onClick={() => setOpen(true)}>Open sheet</button>
      {open && (
        <ChatMobileSheet title="Chats" onClose={() => setOpen(false)} closeLabel="Close chats">
          <div>navigator content</div>
        </ChatMobileSheet>
      )}
    </>
  );
}

describe('ChatMobileSheet: accessibility', () => {
  it('is a labelled, modal dialog', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('trigger'));
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy as string)?.textContent).toBe('Chats');
  });

  it('focuses the Close button on mount and restores focus to whatever opened it on close', () => {
    render(<Harness />);
    const trigger = screen.getByTestId('trigger');
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const closeButton = screen.getByLabelText('Close chats');
    expect(document.activeElement).toBe(closeButton);

    fireEvent.click(closeButton);
    expect(document.activeElement).toBe(trigger);
  });
});
