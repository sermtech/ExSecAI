import { ORDINALS, WEEKDAY_NAMES, buildSchedule, describeSchedule, validateSchedule, type ScheduleSpec, type Weekday } from '../../lib/schedule-builder';
import type { ScheduleDraft } from '../../lib/arming';
import { INPUT, PROSE_INPUT } from './shared';

/**
 * The schedule builder: pick a shape, fill its blanks, see the exact string the
 * scheduler will read. It writes only what `lib/schedule-builder.ts` builds;
 * a schedule the builder has no shape for (`quarterly`) opens as CUSTOM and is
 * kept as written, never converted.
 */

type Mode = 'minutes' | 'hours' | 'daily' | 'weekly' | 'monthly-1' | 'monthly-2' | 'custom';

const MODE_LABEL: Record<Mode, string> = {
  minutes: 'Every N minutes',
  hours: 'Every N hours',
  daily: 'Every day at',
  weekly: 'Every week on',
  'monthly-1': 'Monthly, on the Nth weekday',
  'monthly-2': 'Monthly, on the Nth and Mth weekday',
  custom: 'Custom (kept as written)',
};

const modeOf = (s: ScheduleDraft): Mode =>
  s.kind === 'monthly-nth' ? (s.nths.length === 2 ? 'monthly-2' : 'monthly-1') : s.kind;

/** What a change of shape keeps: the time of day and the weekday, when the old shape had them. */
function switchMode(from: ScheduleDraft, mode: Mode): ScheduleDraft {
  const hour = 'hour' in from ? from.hour : 7;
  const minute = 'minute' in from ? from.minute : 0;
  const day: Weekday = 'day' in from ? from.day : 6;
  switch (mode) {
    case 'minutes': return { kind: 'minutes', every: 5 };
    case 'hours': return { kind: 'hours', every: 1 };
    case 'daily': return { kind: 'daily', hour, minute };
    case 'weekly': return { kind: 'weekly', day: 'day' in from ? from.day : 1, hour, minute };
    case 'monthly-1': return { kind: 'monthly-nth', nths: [from.kind === 'monthly-nth' ? from.nths[0] : 1], day, hour, minute };
    case 'monthly-2': return { kind: 'monthly-nth', nths: from.kind === 'monthly-nth' && from.nths.length === 2 ? from.nths : [2, 4], day, hour, minute };
    // Never selectable (see the option filter), so a switch to it keeps what is there.
    case 'custom': return from;
  }
}

const pad = (n: number) => String(n).padStart(2, '0');
const timeValue = (hour: number, minute: number) => (Number.isNaN(hour) || Number.isNaN(minute) ? '' : `${pad(hour)}:${pad(minute)}`);
const numValue = (n: number) => (Number.isNaN(n) ? '' : n);

export default function ScheduleEditor({ value, onChange }: { value: ScheduleDraft; onChange: (next: ScheduleDraft) => void }) {
  const mode = modeOf(value);
  const problem = value.kind === 'custom' ? null : validateSchedule(value);
  const built = value.kind === 'custom' ? value.text : problem ? null : buildSchedule(value);

  const timeField = (s: Extract<ScheduleSpec, { hour: number }>, set: (next: ScheduleSpec) => void) => (
    <label className="block text-mini text-fg-muted">
      Time
      <input
        type="time"
        aria-label="time"
        className={`${INPUT} mt-0.5`}
        value={timeValue(s.hour, s.minute)}
        onChange={(e) => {
          const [h, m] = e.target.value === '' ? [Number.NaN, Number.NaN] : e.target.value.split(':').map(Number);
          set({ ...s, hour: h, minute: m });
        }}
      />
    </label>
  );

  const daySelect = (s: Extract<ScheduleSpec, { day: Weekday }>, set: (next: ScheduleSpec) => void) => (
    <label className="block text-mini text-fg-muted">
      Day
      <select aria-label="day of the week" className={`${PROSE_INPUT} mt-0.5`} value={s.day} onChange={(e) => set({ ...s, day: Number(e.target.value) as Weekday })}>
        {WEEKDAY_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}
      </select>
    </label>
  );

  const nthSelect = (label: string, s: Extract<ScheduleSpec, { kind: 'monthly-nth' }>, index: number) => (
    <label className="block text-mini text-fg-muted">
      {label}
      <select
        aria-label={label.toLowerCase()}
        className={`${PROSE_INPUT} mt-0.5`}
        value={s.nths[index]}
        onChange={(e) => onChange({ ...s, nths: s.nths.map((n, i) => (i === index ? Number(e.target.value) : n)) })}
      >
        {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{ORDINALS[n]}</option>)}
      </select>
    </label>
  );

  return (
    <div className="space-y-2">
      <label className="block text-mini text-fg-muted">
        Repeats
        <select
          aria-label="repeats"
          className={`${PROSE_INPUT} mt-0.5`}
          value={mode}
          onChange={(e) => onChange(switchMode(value, e.target.value as Mode))}
        >
          {(Object.keys(MODE_LABEL) as Mode[])
            // Custom is only for what was ALREADY custom: offering it as a choice would be a way to type a string nothing checks.
            .filter((m) => m !== 'custom' || mode === 'custom')
            .map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
      </label>

      {(value.kind === 'minutes' || value.kind === 'hours') && (
        <label className="block text-mini text-fg-muted">
          Every ({value.kind})
          <input
            type="number"
            aria-label="interval"
            className={`${INPUT} mt-0.5`}
            value={numValue(value.every)}
            onChange={(e) => onChange({ ...value, every: e.target.valueAsNumber })}
          />
        </label>
      )}
      {value.kind === 'daily' && timeField(value, onChange)}
      {value.kind === 'weekly' && (
        <div className="grid grid-cols-2 gap-2">{daySelect(value, onChange)}{timeField(value, onChange)}</div>
      )}
      {value.kind === 'monthly-nth' && (
        <>
          <div className="grid grid-cols-3 gap-2">
            {nthSelect(mode === 'monthly-2' ? 'First occurrence' : 'Occurrence', value, 0)}
            {mode === 'monthly-2' ? nthSelect('Second occurrence', value, 1) : <span />}
            {daySelect(value, onChange)}
          </div>
          {timeField(value, onChange)}
        </>
      )}
      {value.kind === 'custom' && (
        <label className="block text-mini text-fg-muted">
          Schedule as written
          <input
            aria-label="schedule as written"
            className={`${INPUT} mt-0.5`}
            value={value.text}
            onChange={(e) => onChange({ kind: 'custom', text: e.target.value })}
          />
        </label>
      )}

      {problem && <p role="alert" className="text-micro text-err">{problem}</p>}
      {built && (
        <p className="text-micro text-fg-muted">
          {value.kind !== 'custom' && <>{describeSchedule(value)}. </>}Writes <span className="font-mono text-fg-2">Schedule: {built}</span>
        </p>
      )}
    </div>
  );
}
