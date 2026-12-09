import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useFocusTrap } from '../hooks/useFocusTrap';

interface KeyboardCheatSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

const KBD = ({ children }: { children: string }) => (
  <kbd className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded bg-[var(--surface-strong)] border border-[var(--border-default)] text-mini font-mono text-[var(--text-primary)]">
    {children}
  </kbd>
);

const Row = ({ keys, desc }: { keys: string[]; desc: string }) => (
  <div className="flex items-start gap-3 py-1.5">
    <div className="flex items-center gap-1 min-w-[90px] shrink-0">
      {keys.map((k, i) => (
        <span key={i}>
          {i > 0 && <span className="text-[var(--text-muted)] mx-0.5">/</span>}
          <KBD>{k}</KBD>
        </span>
      ))}
    </div>
    <span className="text-cap text-[var(--text-secondary)]">{desc}</span>
  </div>
);

export default function KeyboardCheatSheet({ isOpen, onClose }: KeyboardCheatSheetProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, isOpen);

  // Escape closes. This sheet is pure reference material -- there is nothing in
  // it to discard -- and it is the one surface that ADVERTISES "Esc close" in
  // its own body, so not honouring it was a promise the app broke about itself.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center">
      {/* Backdrop */}
      <div className="fixed inset-0 bg-scrim" onClick={onClose} />

      {/* Panel */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="keyboard-cheat-sheet-title"
        className="relative z-[101] w-full max-w-3xl mx-4 bg-[var(--bg-secondary)] border border-[var(--border-default)] rounded-xl shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-default)]">
          <h2 id="keyboard-cheat-sheet-title" className="text-note font-semibold text-[var(--text-primary)]">Keyboard Shortcuts</h2>
          <button onClick={onClose} aria-label="Close keyboard shortcuts" className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors active:opacity-70">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Two columns at most: at four, labels wrapped to three lines (SHELL-20). */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-5 px-6 py-5 max-h-[70dvh] overflow-y-auto">
          {/* Global */}
          <div>
            <h3 className="text-cap text-fg-muted font-semibold mb-2">Global</h3>
            <Row keys={["Ctrl+K"]} desc="Command palette" />
            <Row keys={["1-9", "0"]} desc="Run Quick shortcut 1-10" />
            <Row keys={["?"]} desc="This cheat sheet" />
            <Row keys={["/"]} desc="Focus search" />
            <Row keys={["Esc"]} desc="Close panel / deselect" />
          </div>

          {/* Panels */}
          <div>
            <h3 className="text-cap text-fg-muted font-semibold mb-2">Panels</h3>
            <Row keys={["Ctrl+J"]} desc="Open or close the chat panel (in the IDE, Ctrl+J stays the IDE's)" />
            <Row keys={["Alt+N"]} desc="New chat in the project and harness on screen (chat panel open)" />
            <Row keys={["Ctrl+B"]} desc="Show or hide All chats in the chat panel, from the composer too" />
            <Row keys={["Enter"]} desc="On the status pill: open the status panel (scheduler, fast mode, location, theme)" />
            <Row keys={["Esc"]} desc="Close the status panel, Quick menu or palette and return to where you were" />
          </div>

          {/* Navigation */}
          <div>
            <h3 className="text-cap text-fg-muted font-semibold mb-2">List Navigation</h3>
            <Row keys={["j"]} desc="Move down" />
            <Row keys={["k"]} desc="Move up" />
            <Row keys={["Enter"]} desc="Open / select item" />
            <Row keys={["Down", "Up"]} desc="Arrow navigation" />
          </div>

          {/* Task Actions */}
          <div>
            <h3 className="text-cap text-fg-muted font-semibold mb-2">Task Actions</h3>
            <Row keys={["x"]} desc="Toggle checkbox" />
            <Row keys={["r"]} desc="Run task" />
            <Row keys={["Ctrl+F"]} desc="Focus search (tasks)" />
            <Row keys={["Ctrl+I"]} desc="Quick insert palette" />
          </div>

          {/* Page-Specific */}
          <div>
            <h3 className="text-cap text-fg-muted font-semibold mb-2">Page-Specific</h3>
            <Row keys={["Alt+Left"]} desc="Prev task (detail)" />
            <Row keys={["Alt+Right"]} desc="Next task (detail)" />
            <Row keys={["b", "l", "g"]} desc="Board, list or grid (Ralph loops)" />
            <Row keys={["Ctrl+S"]} desc="Save (editors)" />
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-[var(--border-default)] text-mini text-[var(--text-muted)]">
          Shortcuts are disabled when typing in input fields, editors, or terminals.
        </div>
      </div>
    </div>,
    document.body,
  );
}
