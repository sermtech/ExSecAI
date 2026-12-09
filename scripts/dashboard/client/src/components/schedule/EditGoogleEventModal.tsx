import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Field, Input, Textarea } from '../ui/Field';
import type { GoogleEventPopoverData } from './CalendarView';

interface EditGoogleEventModalProps {
  event: GoogleEventPopoverData;
  onClose: () => void;
  onSubmit: (eventId: string, data: {
    account: string;
    calendarId: string;
    summary?: string;
    start?: string;
    end?: string;
    description?: string;
    location?: string;
  }) => Promise<void>;
}

export default function EditGoogleEventModal({
  event,
  onClose,
  onSubmit,
}: EditGoogleEventModalProps) {
  const isAllDay = !event.start.includes('T');
  const [summary, setSummary] = useState(event.summary || '');
  const [startTime, setStartTime] = useState(toDateTimeLocal(event.start));
  const [endTime, setEndTime] = useState(toDateTimeLocal(event.end));
  const [location, setLocation] = useState(event.location || '');
  const [description, setDescription] = useState(event.description || '');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  useFocusTrap(dialogRef);

  /*
   * This replaces the title field's `autoFocus`. `autoFocus` is applied during
   * the commit, before any effect, so the trap above -- which focuses the first
   * focusable element, the header's close button -- would land after it and
   * win. Declaring this AFTER the trap puts the caret back in the title, which
   * is where a user editing an event expects to start.
   *
   * NOT wired to Escape, deliberately: this form holds text the user typed and
   * there is no discard confirmation, so a stray Escape would silently throw
   * away an edited title, time and description. Closing stays explicit.
   */
  useEffect(() => { titleRef.current?.focus(); }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!summary.trim()) {
      setError('Event title is required');
      return;
    }
    setLoading(true);
    setError('');

    try {
      // Preserve date-only format for all-day events
      let startStr: string;
      let endStr: string;
      if (isAllDay) {
        // datetime-local value is "YYYY-MM-DDTHH:MM" -- extract date part
        startStr = startTime.split('T')[0];
        endStr = endTime.split('T')[0];
      } else {
        startStr = new Date(startTime).toISOString();
        endStr = new Date(endTime).toISOString();
      }

      await onSubmit(event.googleEventId, {
        account: event.account!,
        calendarId: event.calendarId!,
        summary: summary.trim(),
        start: startStr,
        end: endStr,
        description: description.trim(),
        location: location.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update event');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-scrim flex items-center justify-center z-modal" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-google-event-title"
        className="bg-surface rounded-xl shadow-lg p-4 sm:p-6 max-w-lg w-full mx-4 border border-line max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 id="edit-google-event-title" className="text-title font-semibold">Edit Event</h2>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-md bg-err/10 text-err text-body">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <Field label="Event Title">
            <Input
              type="text"
              ref={titleRef}
              value={summary}
              onChange={e => setSummary(e.target.value)}
              placeholder="Team meeting"
            />
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Start">
              <Input type="datetime-local" value={startTime} onChange={e => setStartTime(e.target.value)} />
            </Field>
            <Field label="End">
              <Input type="datetime-local" value={endTime} onChange={e => setEndTime(e.target.value)} />
            </Field>
          </div>

          <Field label="Location (optional)">
            <Input
              type="text"
              value={location}
              onChange={e => setLocation(e.target.value)}
              placeholder="Conference Room / URL"
            />
          </Field>

          <Field label="Description (optional)">
            <Textarea
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="Event description..."
              className="h-20 resize-none"
            />
          </Field>

          <div className="flex items-center gap-2 pt-4 border-t border-line">
            <Button onClick={onClose} className="flex-1">Cancel</Button>
            <Button
              type="submit"
              variant="primary"
              loading={loading}
              disabled={!summary.trim()}
              className="flex-1 font-semibold"
            >
              {loading ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

function toDateTimeLocal(isoStr: string): string {
  if (!isoStr) return '';
  // Handle date-only format (YYYY-MM-DD)
  if (!isoStr.includes('T')) {
    return isoStr + 'T00:00';
  }
  const d = new Date(isoStr);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${day}T${h}:${mi}`;
}
