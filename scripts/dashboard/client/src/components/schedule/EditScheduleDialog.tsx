import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ArrowUpRight, X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { getTaskLink } from '../../lib/format';
import SchedulePresetPicker from '../SchedulePresetPicker';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';

/**
 * "Edit" on a calendar task event (B-056; the popover button did nothing until
 * 2026-10-27). It opens the EXISTING recurrence editor -- SchedulePresetPicker,
 * the same presets / custom / RRULE editor the prompt library uses -- for that
 * task's Schedule: line, plus a link to the task page, which is the editor for
 * everything else in the task. The page owns the save and the confirmation.
 */
export default function EditScheduleDialog({ taskName, schedule, onSave, onRemove, onClose }: {
  taskName: string;
  schedule?: string;
  onSave: (schedule: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const name = taskName.replace(/\.md$/, '');
  return createPortal(
    <div className="fixed inset-0 bg-scrim z-modal flex items-end sm:items-center justify-center" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Edit schedule: ${name}`}
        className="w-full sm:max-w-md bg-surface border border-line-strong rounded-t-2xl sm:rounded-xl shadow-lg max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 pl-4 pr-2 pt-3">
          <div className="flex-1 min-w-0">
            <h2 className="text-title">Edit schedule</h2>
            <p className="text-cap text-fg-muted truncate" title={name}>{name}</p>
          </div>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>
        <SchedulePresetPicker
          currentSchedule={schedule}
          onSchedule={onSave}
          onUnschedule={onRemove}
          onCancel={onClose}
        />
        <div className="px-4 pb-4 pt-1 border-t border-line">
          <Link
            to={getTaskLink(taskName)}
            onClick={onClose}
            className="inline-flex items-center gap-1 min-h-8 coarse:min-h-11 text-body text-fg-2 hover:text-fg"
          >
            Open task to edit everything else <Icon icon={ArrowUpRight} size="sm" />
          </Link>
        </div>
      </div>
    </div>,
    document.body,
  );
}
