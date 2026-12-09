import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Field, Input, Select, Textarea } from '../ui/Field';
import { SCHEDULE_PRESETS } from '../../lib/schedule-presets';
import { scheduleProblem } from '../../lib/schedule-utils';
import { useConfirm } from '../../contexts/confirm-context-value';
import type { CalendarLayer } from '../../lib/types/calendar';
import type { GoogleEventPopoverData } from './CalendarView';

interface CreateEventModalProps {
  defaultDate?: Date;
  prefillFromEvent?: GoogleEventPopoverData;
  googleLayers?: CalendarLayer[];
  onClose: () => void;
  onSubmit: (taskName: string, schedule: string, description: string) => Promise<void>;
  onCreateGoogleEvent?: (data: {
    account: string;
    calendarId: string;
    summary: string;
    start: string;
    end: string;
    description?: string;
    location?: string;
  }) => Promise<void>;
}

type TargetType = 'exsecai' | string; // string = layer.id for google

export default function CreateEventModal({
  defaultDate,
  prefillFromEvent,
  googleLayers,
  onClose,
  onSubmit,
  onCreateGoogleEvent,
}: CreateEventModalProps) {
  const defaultSchedule = defaultDate
    ? buildDefaultSchedule(defaultDate)
    : prefillFromEvent
      ? buildDefaultSchedule(new Date(prefillFromEvent.start))
      : 'daily 9:00 AM';

  const [target, setTarget] = useState<TargetType>('exsecai');
  const [taskName, setTaskName] = useState(prefillFromEvent?.summary || '');
  const [schedule, setSchedule] = useState(defaultSchedule);
  const [customSchedule, setCustomSchedule] = useState('');
  const [description, setDescription] = useState(
    prefillFromEvent ? buildPrefillDescription(prefillFromEvent) : ''
  );
  const [error, setError] = useState('');
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Google event fields
  const [summary, setSummary] = useState('');
  const [startTime, setStartTime] = useState(defaultDate ? toDateTimeLocal(defaultDate) : '');
  const [endTime, setEndTime] = useState(defaultDate ? toDateTimeLocal(new Date(defaultDate.getTime() + 60 * 60 * 1000)) : '');
  const [location, setLocation] = useState('');
  const [gDescription, setGDescription] = useState('');

  const isExsecai = target === 'exsecai';

  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  useFocusTrap(dialogRef);

  /*
   * Escape closes (TASKS-34). The form holds free text the user typed, so with
   * anything typed it asks before throwing that away; untouched, it just closes.
   */
  const confirm = useConfirm();
  const dirty = isExsecai
    ? taskName !== (prefillFromEvent?.summary || '') || customSchedule !== '' || description !== (prefillFromEvent ? buildPrefillDescription(prefillFromEvent) : '')
    : summary !== '' || location !== '' || gDescription !== '';
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (!dirty) { onClose(); return; }
      void confirm({
        title: 'Discard this new event?',
        message: 'What you typed here is not saved anywhere.',
        confirmLabel: 'Discard',
      }).then(ok => { if (ok) onClose(); });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, onClose, confirm]);

  /*
   * This replaces the `autoFocus` that used to sit on both title fields, and it
   * has to do two jobs, which is why it is keyed on `isExsecai` rather than
   * mounting once:
   *
   *  - At mount it must run AFTER the trap above, because `autoFocus` is
   *    applied during the commit and the trap's own "focus the first focusable"
   *    (the header's close button) would otherwise land last and win.
   *  - When the target selector flips between an ExSecAI task and a Google
   *    event, the two branches swap one input for the other; `autoFocus`
   *    re-fired on that remount, and so does this.
   *
   */
  useEffect(() => { titleRef.current?.focus(); }, [isExsecai]);

  const isCustom = schedule === '__custom__';
  const effectiveSchedule = isCustom ? customSchedule.trim() : schedule;

  const selectedGoogleLayer = !isExsecai ? googleLayers?.find(l => l.id === target) : undefined;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      if (isExsecai) {
        if (!taskName.trim() || !effectiveSchedule) {
          setError('Task name and schedule are required');
          setLoading(false);
          return;
        }
        // The scheduler's own check, before anything is written (TASKS-04).
        const why = scheduleProblem(effectiveSchedule);
        if (why) {
          setScheduleError(why);
          setLoading(false);
          return;
        }
        await onSubmit(taskName.trim(), effectiveSchedule, description.trim());
      } else if (selectedGoogleLayer && onCreateGoogleEvent) {
        if (!summary.trim() || !startTime || !endTime) {
          setError('Summary, start, and end time are required');
          setLoading(false);
          return;
        }
        await onCreateGoogleEvent({
          account: selectedGoogleLayer.account!,
          calendarId: selectedGoogleLayer.calendarId!,
          summary: summary.trim(),
          start: new Date(startTime).toISOString(),
          end: new Date(endTime).toISOString(),
          description: gDescription.trim() || undefined,
          location: location.trim() || undefined,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create event');
    } finally {
      setLoading(false);
    }
  };

  const visibleGoogleLayers = googleLayers?.filter(l => l.type === 'google' && l.visible) || [];

  return (
    <div className="fixed inset-0 bg-scrim flex items-center justify-center z-modal" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-event-title"
        className="bg-surface rounded-xl shadow-lg p-4 sm:p-6 max-w-lg w-full mx-4 border border-line max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 id="create-event-title" className="text-title font-semibold">{prefillFromEvent ? 'Create Task from Event' : 'Create Event'}</h2>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>

        {defaultDate && (
          <div className="mb-3 text-cap text-fg-2">
            Selected: {defaultDate.toLocaleDateString()} {defaultDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 rounded-md bg-err/10 text-err text-body">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Target selector -- only show if Google layers exist and not prefilling from event */}
          {visibleGoogleLayers.length > 0 && !prefillFromEvent && (
            <Field label="Target Calendar">
              <Select value={target} onChange={e => setTarget(e.target.value)}>
                <option value="exsecai">ExSecAI Task (recurring schedule)</option>
                {visibleGoogleLayers.map(l => (
                  <option key={l.id} value={l.id}>
                    {l.label || l.calendarName} (Google)
                  </option>
                ))}
              </Select>
            </Field>
          )}

          {isExsecai ? (
            <>
              <Field label="Task Name">
                <Input
                  type="text"
                  ref={titleRef}
                  value={taskName}
                  onChange={e => setTaskName(e.target.value)}
                  placeholder="Email Triage"
                />
              </Field>

              <Field label="Schedule">
                <Select value={schedule} onChange={e => { setSchedule(e.target.value); setScheduleError(null); }}>
                  {SCHEDULE_PRESETS.map(p => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                  <option value="__custom__">Custom...</option>
                </Select>
              </Field>
              {isCustom && (
                <Field label="Custom schedule" error={scheduleError}>
                  <Input
                    type="text"
                    value={customSchedule}
                    onChange={e => { setCustomSchedule(e.target.value); setScheduleError(null); }}
                    placeholder="e.g. RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0"
                  />
                </Field>
              )}

              <Field label="Description (optional)">
                <Textarea
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  placeholder="Describe what this task should do..."
                  className="h-20 resize-none"
                />
              </Field>
            </>
          ) : (
            <>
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
                  value={gDescription}
                  onChange={e => setGDescription(e.target.value)}
                  placeholder="Event description..."
                  className="h-20 resize-none"
                />
              </Field>
            </>
          )}

          <div className="flex items-center gap-2 pt-4 border-t border-line">
            <Button onClick={onClose} className="flex-1">Cancel</Button>
            <Button
              type="submit"
              variant="primary"
              loading={loading}
              disabled={isExsecai ? (!taskName.trim() || !effectiveSchedule) : (!summary.trim() || !startTime || !endTime)}
              className="flex-1 font-semibold"
            >
              {loading ? 'Creating...' : isExsecai ? 'Create Task' : 'Create Event'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

function buildDefaultSchedule(date: Date): string {
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const day = date.getDay();
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  if (hours > 0 || minutes > 0) {
    const h = String(hours).padStart(2, '0');
    const m = String(minutes).padStart(2, '0');
    return `weekly ${dayNames[day]} ${h}:${m}`;
  }

  return 'daily 9:00 AM';
}

function toDateTimeLocal(date: Date): string {
  const y = date.getFullYear();
  const mo = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${d}T${h}:${mi}`;
}

function buildPrefillDescription(event: GoogleEventPopoverData): string {
  const startDate = new Date(event.start);
  const endDate = new Date(event.end);
  const isAllDay = !event.start.includes('T');
  const timeStr = isAllDay
    ? 'All day'
    : `${startDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} - ${endDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  const dateStr = startDate.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

  const lines: string[] = ['Task created from Google Calendar event.', ''];
  lines.push(`Time: ${dateStr} -- ${timeStr}`);
  if (event.location) lines.push(`Location: ${event.location}`);
  if (event.attendees && event.attendees.length > 0) {
    lines.push(`Attendees: ${event.attendees.map(a => a.email).join(', ')}`);
  }
  if (event.description) {
    lines.push('', 'Event Description:', event.description);
  }
  if (event.htmlLink) {
    lines.push('', `Google Calendar: ${event.htmlLink}`);
  }
  return lines.join('\n');
}
