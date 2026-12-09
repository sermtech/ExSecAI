import { useId, useRef, useState } from 'react';
import { Play, X } from 'lucide-react';
import type { ResumeContextMode } from '../../lib/types';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { CheckRow } from '../settings/controls';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

const RESUME_MODE_OPTIONS = [
  {
    value: 'fresh' as const,
    label: 'Fresh (recommended)',
    desc: 'Summarize prior context, start clean. Lower cost.',
  },
  {
    value: 'full' as const,
    label: 'Full context',
    desc: 'Include every message from prior run. Higher cost, better accuracy.',
  },
  {
    value: 'append' as const,
    label: 'Append only',
    desc: 'Continue without re-sending context. Cheapest.',
  },
];

interface ResumeDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (mode: ResumeContextMode) => void;
  title?: string;
  sessionLabel?: string;
}

export default function ResumeDialog({
  isOpen,
  onClose,
  onConfirm,
  title = 'Resume session',
  sessionLabel,
}: ResumeDialogProps) {
  const [mode, setMode] = useState<ResumeContextMode>('fresh');
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(panelRef, isOpen);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-scrim flex items-center justify-center z-modal"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="rounded-xl border border-line bg-surface p-5 max-w-md w-full mx-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 id={titleId} className="text-sm font-semibold text-fg">{title}</h3>
          <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
        </div>

        {sessionLabel && (
          <div className="text-xs text-fg-2 mb-2 truncate">
            Session: <span className="font-medium text-fg">{sessionLabel}</span>
          </div>
        )}

        <div className="text-xs text-fg-2 mb-3">
          Choose how to handle prior context:
        </div>

        {/* Each option is one whole-row radio (CheckRow), not a 12px circle
            beside a label. */}
        <div role="radiogroup" aria-label="Prior context" className="space-y-2 mb-4">
          {RESUME_MODE_OPTIONS.map((opt) => (
            <div
              key={opt.value}
              className={`px-2.5 rounded border transition-colors ${
                mode === opt.value ? 'border-line-strong bg-surface-2' : 'border-line'
              }`}
            >
              <CheckRow type="radio" name="resumeMode" value={opt.value} checked={mode === opt.value} onChange={() => setMode(opt.value)}>
                <span className="block text-xs font-medium text-fg">{opt.label}</span>
                <span className="block text-mini text-fg-muted mt-0.5">{opt.desc}</span>
              </CheckRow>
            </div>
          ))}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon={Play} onClick={() => onConfirm(mode)}>
            {title === 'Restart session' ? 'Restart' : 'Resume'}
          </Button>
        </div>
      </div>
    </div>
  );
}
