import { useState, useEffect, useMemo, useId } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../ui/Button';
import { Field, Input, Select } from '../ui/Field';
import { buildRRuleFromEditor, parseRRuleForEditor, rruleToHumanLabel, getNextOccurrences, isRRuleSchedule } from '../../lib/schedule-utils';

const FREQ_OPTIONS = [
  { label: 'Daily', value: 'DAILY' as const },
  { label: 'Weekly', value: 'WEEKLY' as const },
  { label: 'Monthly', value: 'MONTHLY' as const },
  { label: 'Yearly', value: 'YEARLY' as const },
];

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// rrule weekday indices: MO=0, TU=1, WE=2, TH=3, FR=4, SA=5, SU=6

const ORDINAL_OPTIONS = [
  { label: 'first', value: 1 },
  { label: 'second', value: 2 },
  { label: 'third', value: 3 },
  { label: 'fourth', value: 4 },
  { label: 'last', value: -1 },
];

const END_MODE = {
  NEVER: 'never',
  ON_DATE: 'onDate',
  AFTER_COUNT: 'afterCount',
} as const;

type EndMode = typeof END_MODE[keyof typeof END_MODE];

interface RRuleEditorProps {
  value?: string;
  onChange: (rrule: string) => void;
  defaultDate?: Date;
}

export default function RRuleEditor({ value, onChange, defaultDate }: RRuleEditorProps) {
  // Parse initial value or derive from defaultDate
  const [initial] = useState(() => {
    if (value && isRRuleSchedule(value)) {
      return parseRRuleForEditor(value);
    }
    const now = defaultDate || new Date();
    return {
      freq: 'WEEKLY' as const,
      interval: 1,
      byDay: [((now.getDay() + 6) % 7)], // convert JS day (0=Sun) to rrule (0=Mon)
      hour: now.getHours() || 9,
      minute: 0,
    };
  }); // Lazy initial state: computed once on mount

  const [freq, setFreq] = useState(initial.freq);
  const [interval, setInterval_] = useState(initial.interval);
  const [byDay, setByDay] = useState<number[]>(initial.byDay);
  const [monthlyMode, setMonthlyMode] = useState<'day' | 'ordinal'>(
    initial.bySetPos ? 'ordinal' : 'day'
  );
  const [byMonthDay, setByMonthDay] = useState(initial.byMonthDay ?? 15);
  const [bySetPos, setBySetPos] = useState(initial.bySetPos ?? 1);
  const [ordinalDay, setOrdinalDay] = useState(initial.byDay[0] ?? 0);
  const [hour, setHour] = useState(initial.hour);
  const [minute, setMinute] = useState(initial.minute);
  const [endMode, setEndMode] = useState<EndMode>(
    initial.until ? END_MODE.ON_DATE : initial.count ? END_MODE.AFTER_COUNT : END_MODE.NEVER
  );
  const [untilDate, setUntilDate] = useState(initial.until ?? '');
  const [count, setCount] = useState(initial.count ?? 10);

  // Build RRULE from state and emit
  const rruleString = useMemo(() => {
    const params: Parameters<typeof buildRRuleFromEditor>[0] = {
      freq,
      interval: interval,
      hour,
      minute,
    };

    if (freq === 'WEEKLY' && byDay.length > 0) {
      params.byDay = byDay;
    }
    if (freq === 'MONTHLY') {
      if (monthlyMode === 'ordinal') {
        params.byDay = [ordinalDay];
        params.bySetPos = bySetPos;
      } else {
        params.byMonthDay = byMonthDay;
      }
    }
    if (endMode === END_MODE.ON_DATE && untilDate) {
      params.until = untilDate;
    }
    if (endMode === END_MODE.AFTER_COUNT && count > 0) {
      params.count = count;
    }

    return buildRRuleFromEditor(params);
  }, [freq, interval, byDay, monthlyMode, byMonthDay, bySetPos, ordinalDay, hour, minute, endMode, untilDate, count]);

  useEffect(() => {
    onChange(rruleString);
  }, [rruleString, onChange]);

  // Preview
  const humanLabel = useMemo(() => {
    try { return rruleToHumanLabel(rruleString); } catch { return ''; }
  }, [rruleString]);

  const nextDates = useMemo(() => {
    try { return getNextOccurrences(rruleString, 3); } catch { return []; }
  }, [rruleString]);

  const toggleDay = (day: number) => {
    setByDay(prev =>
      prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day].sort()
    );
  };

  const unit = freq === 'DAILY' ? (interval === 1 ? 'day' : 'days') :
    freq === 'WEEKLY' ? (interval === 1 ? 'week' : 'weeks') :
    freq === 'MONTHLY' ? (interval === 1 ? 'month' : 'months') :
    (interval === 1 ? 'year' : 'years');

  return (
    <div className="space-y-3" onClick={e => e.stopPropagation()}>
      <Group label="Frequency" role="radiogroup">
        {FREQ_OPTIONS.map(opt => (
          <Choice key={opt.value} on={freq === opt.value} onClick={() => setFreq(opt.value)}>{opt.label}</Choice>
        ))}
      </Group>

      <Field label="Every">
        <div className="flex items-center gap-2">
          <div className="w-20">
            <Input
              type="number"
              min={1}
              max={99}
              value={interval}
              onChange={e => setInterval_(Math.max(1, parseInt(e.target.value) || 1))}
              className="text-center"
            />
          </div>
          <span className="text-body text-fg-muted">{unit}</span>
        </div>
      </Field>

      {freq === 'WEEKLY' && (
        <Group label="Repeat on" role="group">
          {DAY_LABELS.map((label, idx) => (
            <Button
              key={idx}
              size="sm"
              variant={byDay.includes(idx) ? 'primary' : 'secondary'}
              aria-label={label}
              aria-pressed={byDay.includes(idx)}
              title={label}
              onClick={() => toggleDay(idx)}
              className="w-7 coarse:w-11"
            >
              {label[0]}
            </Button>
          ))}
        </Group>
      )}

      {freq === 'MONTHLY' && (
        <div className="space-y-2">
          <Group label="On the" role="radiogroup">
            <Choice on={monthlyMode === 'day'} onClick={() => setMonthlyMode('day')}>Day of month</Choice>
            <Choice on={monthlyMode === 'ordinal'} onClick={() => setMonthlyMode('ordinal')}>The nth weekday</Choice>
          </Group>
          {monthlyMode === 'day' ? (
            <Field label="Day of month" className="w-28">
              <Input
                type="number"
                min={1}
                max={31}
                value={byMonthDay}
                onChange={e => setByMonthDay(Math.min(31, Math.max(1, parseInt(e.target.value) || 1)))}
                className="text-center"
              />
            </Field>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Field label="Week of month" className="w-32">
                <Select value={bySetPos} onChange={e => setBySetPos(parseInt(e.target.value))}>
                  {ORDINAL_OPTIONS.map(o => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Weekday" className="w-32">
                <Select value={ordinalDay} onChange={e => setOrdinalDay(parseInt(e.target.value))}>
                  {DAY_LABELS.map((label, idx) => (
                    <option key={idx} value={idx}>{label}</option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
        </div>
      )}

      <Field label="At" className="w-40">
        <Input
          type="time"
          value={`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`}
          onChange={e => {
            const [h, m] = e.target.value.split(':').map(Number);
            setHour(h);
            setMinute(m);
          }}
        />
      </Field>

      <div className="space-y-2">
        <Group label="Ends" role="radiogroup">
          <Choice on={endMode === END_MODE.NEVER} onClick={() => setEndMode(END_MODE.NEVER)}>Never</Choice>
          <Choice on={endMode === END_MODE.ON_DATE} onClick={() => setEndMode(END_MODE.ON_DATE)}>On date</Choice>
          <Choice on={endMode === END_MODE.AFTER_COUNT} onClick={() => setEndMode(END_MODE.AFTER_COUNT)}>After</Choice>
        </Group>
        {endMode === END_MODE.ON_DATE && (
          <Field label="End date" className="w-44">
            <Input type="date" value={untilDate} onChange={e => setUntilDate(e.target.value)} />
          </Field>
        )}
        {endMode === END_MODE.AFTER_COUNT && (
          <Field label="Occurrences" className="w-28">
            <Input
              type="number"
              min={1}
              max={999}
              value={count}
              onChange={e => setCount(Math.max(1, parseInt(e.target.value) || 1))}
              className="text-center"
            />
          </Field>
        )}
      </div>

      {/* Preview */}
      <div className="pt-2 border-t border-line space-y-1">
        {humanLabel && (
          <div className="text-body text-accent font-medium">{humanLabel}</div>
        )}
        {nextDates.length > 0 && (
          <div className="text-cap text-fg-muted">
            Next: {nextDates.map(d => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })).join(' | ')}
          </div>
        )}
      </div>
    </div>
  );
}

/** A labelled row of choice buttons: the label names the group for assistive tech. */
function Group({ label, role, children }: { label: string; role: 'radiogroup' | 'group'; children: ReactNode }) {
  const id = useId();
  return (
    <div>
      <span id={id} className="block text-body font-medium text-fg-2 mb-1">{label}</span>
      <div role={role} aria-labelledby={id} className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

/** One option of a single-choice group (role=radio inside a radiogroup). */
function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button size="sm" variant={on ? 'primary' : 'secondary'} role="radio" aria-checked={on} onClick={onClick}>
      {children}
    </Button>
  );
}
