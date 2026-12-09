import { useState, useCallback, useId } from 'react';
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { Field, Input } from './ui/Field';
import { SCHEDULE_PRESETS } from '../lib/schedule-presets';
import { isRRuleSchedule, scheduleProblem } from '../lib/schedule-utils';
import RRuleEditor from './schedule/RRuleEditor';

interface SchedulePresetPickerProps {
  currentSchedule?: string;
  onSchedule: (schedule: string) => void;
  onUnschedule: () => void;
  onCancel: () => void;
}

export default function SchedulePresetPicker({ currentSchedule, onSchedule, onUnschedule, onCancel }: SchedulePresetPickerProps) {
  const isPreset = currentSchedule && SCHEDULE_PRESETS.some(p => p.value === currentSchedule);
  const isAdvanced = currentSchedule && isRRuleSchedule(currentSchedule) && !isPreset;

  const [selected, setSelected] = useState<string>(
    isAdvanced ? '__advanced__' : isPreset ? currentSchedule! : currentSchedule ? '__other__' : ''
  );
  const [customValue, setCustomValue] = useState(isPreset || isAdvanced ? '' : currentSchedule || '');
  const [advancedValue, setAdvancedValue] = useState(isAdvanced ? currentSchedule! : '');

  const effectiveValue = selected === '__other__' ? customValue.trim()
    : selected === '__advanced__' ? advancedValue
    : selected;

  const labelId = useId();
  // Set by a save attempt the scheduler could not read; cleared by any edit.
  const [problem, setProblem] = useState<string | null>(null);

  // Every caller (the calendar's Edit, the prompt library) gets the check:
  // an unreadable schedule used to save with a success toast and then drop
  // off the calendar as "Broken schedule" (TASKS-04).
  const save = () => {
    if (!effectiveValue) return;
    const why = scheduleProblem(effectiveValue);
    if (why) { setProblem(why); return; }
    onSchedule(effectiveValue);
  };

  const handleAdvancedChange = useCallback((rrule: string) => {
    setAdvancedValue(rrule);
    setProblem(null);
  }, []);

  return (
    <div className="p-3 space-y-2" onClick={e => e.stopPropagation()}>
      <span id={labelId} className="block text-body font-semibold text-fg">Schedule</span>
      {/* On a finger every row is 44px, so the inner scroller would show four of
          thirteen rows inside a card that already scrolls; the list grows instead. */}
      <div role="radiogroup" aria-labelledby={labelId} className="space-y-0.5 max-h-52 overflow-y-auto coarse:max-h-none">
        {SCHEDULE_PRESETS.map(preset => (
          <PresetRow
            key={preset.value}
            on={selected === preset.value}
            onClick={() => { setSelected(preset.value); setCustomValue(''); setProblem(null); }}
          >
            {preset.label}
          </PresetRow>
        ))}
        <PresetRow on={selected === '__other__'} onClick={() => { setSelected('__other__'); setProblem(null); }}>Other...</PresetRow>
        <PresetRow on={selected === '__advanced__'} onClick={() => { setSelected('__advanced__'); setProblem(null); }}>Advanced...</PresetRow>
      </div>
      {selected === '__other__' && (
        <Field label="Custom schedule" help="Formats: daily HH:MM AM/PM, every N hours/minutes/days, weekly DAY HH:MM AM/PM" error={problem}>
          <Input
            type="text"
            value={customValue}
            onChange={e => { setCustomValue(e.target.value); setProblem(null); }}
            placeholder="e.g. daily 3:00 PM, every 2 hours"
            onClick={e => e.stopPropagation()}
          />
        </Field>
      )}
      {selected === '__advanced__' && (
        <div className="pt-1 border-t border-line">
          <RRuleEditor
            value={isAdvanced ? currentSchedule : undefined}
            onChange={handleAdvancedChange}
          />
          {problem && <p role="alert" className="mt-1 text-cap text-err">{problem}</p>}
        </div>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button
          variant="primary"
          size="sm"
          onClick={save}
          disabled={!effectiveValue}
        >
          {currentSchedule ? 'Update' : 'Set'}
        </Button>
        {currentSchedule && (
          <Button variant="secondary" size="sm" onClick={onUnschedule}>Remove</Button>
        )}
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

/** One preset: a full-width single-choice row, 44px on a finger. */
function PresetRow({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={`flex w-full items-center gap-2 text-left px-2.5 py-1.5 text-body rounded-md coarse:min-h-11 transition-press active:scale-[0.97] ${on ? 'bg-surface-2 text-fg font-medium' : 'text-fg-2 hover:bg-surface-2'}`}
    >
      <span className="w-3 shrink-0">{on && <Icon icon={Check} size="xs" />}</span>
      {children}
    </button>
  );
}
