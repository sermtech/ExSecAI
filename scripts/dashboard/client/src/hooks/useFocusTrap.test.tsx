// @vitest-environment jsdom
/*
 * FOCUS GOES BACK TO THE OPENER WHEN THE DIALOG UNMOUNTS (SHELL-05, CROSS-05,
 * LIBA-04; 2026-10-27).
 *
 * The trap's cleanup is a passive-effect cleanup, so on unmount it runs AFTER
 * React has removed the dialog's DOM. By then the focused element is gone and
 * document.activeElement is <body>, so the old "only restore if focus is still
 * inside the container" check was false on every real close, and Escape on
 * the Skill preview, the status island and the Quick menu left focus on BODY.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { useRef, useState } from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';
import { useFocusTrap } from './useFocusTrap';

afterEach(cleanup);

function Dialog() {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  return (
    <div ref={ref} role="dialog" aria-label="Preview">
      <button type="button">Close</button>
    </div>
  );
}

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      <button type="button">Elsewhere</button>
      {open && (
        <>
          <Dialog />
          <button type="button" onClick={() => setOpen(false)}>Dismiss</button>
        </>
      )}
    </>
  );
}

describe('useFocusTrap restores focus', () => {
  it('returns focus to the opener when the trapped dialog unmounts', () => {
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    act(() => { opener.click(); });
    // The trap moved focus in (jsdom has no layout, so it lands on the
    // container itself rather than the first button).
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    // Close the dialog without moving focus first (the Escape path).
    act(() => { screen.getByRole('button', { name: 'Dismiss' }).click(); });
    expect(document.activeElement).toBe(opener);
  });

  it('does not yank focus back when the user already moved it elsewhere', () => {
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    act(() => { opener.click(); });
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    act(() => { screen.getByRole('button', { name: 'Dismiss' }).click(); });
    expect(document.activeElement).toBe(elsewhere);
  });

  it('does not focus an opener that is no longer in the document', () => {
    function Gone() {
      const [step, setStep] = useState<'opener' | 'dialog' | 'none'>('opener');
      return (
        <>
          {step === 'opener' && <button type="button" onClick={() => setStep('dialog')}>Open</button>}
          {step === 'dialog' && <Dialog />}
          <button type="button" onClick={() => setStep('none')}>Finish</button>
        </>
      );
    }
    render(<Gone />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    act(() => { opener.click(); });
    expect(opener.isConnected).toBe(false);
    act(() => { screen.getByRole('button', { name: 'Finish' }).click(); });
    expect(document.activeElement).not.toBe(opener);
  });
});
