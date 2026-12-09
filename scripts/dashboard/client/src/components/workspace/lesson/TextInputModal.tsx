import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import ModalOverlay from './ModalOverlay';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { Input } from '../../ui/Field';

export interface TextInputModalProps {
  title: string;              // e.g. "New course" / "Rename lesson"
  label?: string;             // field label, default "Title"
  initialValue?: string;
  confirmText?: string;       // default "Save"
  onSubmit: (value: string) => void;  // trimmed, non-empty
  onClose: () => void;
}

// A single-text-field modal replacing window.prompt for create/rename flows.
// Reuses the AgentDock fixed-overlay pattern (backdrop button + centered panel).
export default function TextInputModal({
  title,
  label = 'Title',
  initialValue = '',
  confirmText = 'Save',
  onSubmit,
  onClose,
}: TextInputModalProps) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const trimmed = value.trim();
  const canSubmit = trimmed.length > 0;

  /*
   * This replaces the `autoFocus` attribute, and it has to, now that
   * ModalOverlay traps focus. `autoFocus` is applied during the commit, before
   * any effect runs, so the overlay's trap -- which moves focus to the first
   * focusable element in the panel, the Close button -- would land after it and
   * win. An effect HERE runs after the overlay's, because ModalOverlay is this
   * component's child and React flushes child effects first, so the field stays
   * the place the caret arrives.
   */
  useEffect(() => { inputRef.current?.focus(); }, []);

  const submit = () => {
    if (!canSubmit) return;
    onSubmit(trimmed);
  };

  return (
    <ModalOverlay testId="text-input-modal" ariaLabel={title} onClose={onClose}>
      <div className="relative flex flex-col w-[min(440px,94vw)] rounded-xl border border-line bg-surface shadow-lg">
        <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-line">
          <h2 className="text-note font-semibold text-fg">{title}</h2>
          <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
        </div>
        <div className="px-4 py-4">
          <label htmlFor={fieldId} className="block text-cap text-fg-2 mb-1">{label}</label>
          <Input
            id={fieldId}
            type="text"
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-line">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!canSubmit} onClick={submit}>{confirmText}</Button>
        </div>
      </div>
    </ModalOverlay>
  );
}
