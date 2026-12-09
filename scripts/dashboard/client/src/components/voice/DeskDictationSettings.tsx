import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getDeskDictationStatus, updateVoiceConfig,
  type DeskCues, type DeskOutput, type DeskState, type DeskStatus, type DeskStopMode,
  type VoiceConfig, type VoiceDeskSettings,
} from '../../lib/api/voice';
import {
  CheckboxField, Disclosure, Field, Hint, SectionHeading, SliderField,
} from './settingsControls';
import ChordPicker from './ChordPicker';
import { OUTPUT_LABELS, STOP_LABELS } from './deskLabels';
import { Select } from '../ui/Field';

/**
 * Desk dictation: hold a hotkey in any Windows app, speak, release, and the
 * transcript is pasted at the cursor (docs/plans/2026-10-16-desk-dictation.md).
 * Each binding -- the hotkey, and the headset Play/Pause button
 * (docs/plans/2026-10-21-headset-button.md) -- has its own stop mode and output;
 * the lists of both come from the server, the labels from here.
 *
 * Saves go straight to PUT /api/voice section `desk` (not through
 * useVoiceConfig#update) because the hotkey is the one setting the SERVER can
 * refuse with a reason, and that reason belongs beside the control rather than
 * in a toast that vanishes. Shares its controls with VoiceSettingsPanel via
 * ./settingsControls.
 */

const CUE_OPTIONS: { value: DeskCues; label: string }[] = [
  { value: 'marimba', label: 'Marimba (Handy)' },
  { value: 'pop', label: 'Pop (Handy)' },
  { value: 'beeps', label: 'Short beeps' },
  { value: 'off', label: 'Off' },
];

/** States that are not a problem (including deliberately idle ones). */
const FINE_STATES: ReadonlySet<DeskState> = new Set([
  'off', 'stopped', 'starting', 'armed', 'recording', 'processing',
]);

function statusSentence(status: DeskStatus, hotkey: string, stop: DeskStopMode): string {
  switch (status.state) {
    case 'armed': {
      const ready = `Ready: ${stop === 'hold' ? 'hold' : 'press'} ${status.hotkey ?? hotkey} to dictate`;
      return status.chatHotkey ? `${ready}, ${status.chatHotkey} to talk to an agent` : ready;
    }
    case 'recording': return 'Recording...';
    case 'processing': return 'Transcribing...';
    case 'starting': return 'Starting the desk helper...';
    case 'off': return 'Off';
    case 'stopped': return 'Stopped';
    default: return status.detail || status.state;
  }
}

export interface DeskDictationSettingsProps {
  desk: VoiceDeskSettings;
  /** The status query polls only while the panel is open. */
  isOpen: boolean;
}

export default function DeskDictationSettings({ desk, isOpen }: DeskDictationSettingsProps) {
  const qc = useQueryClient();
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const { data: info } = useQuery({
    queryKey: ['desk-dictation'],
    queryFn: getDeskDictationStatus,
    enabled: isOpen,
    refetchInterval: isOpen ? 3000 : false,
  });

  const save = useMutation({
    mutationFn: (patch: Partial<VoiceDeskSettings>) => updateVoiceConfig({ desk: patch }),
    onSuccess: (data: VoiceConfig) => {
      qc.setQueryData(['voice'], data);
      void qc.invalidateQueries({ queryKey: ['desk-dictation'] });
    },
  });

  const submit = (patch: Partial<VoiceDeskSettings>) => {
    setSaveError(null);
    save.mutate(patch, {
      onError: (err) => setSaveError((err as Error).message || 'Save failed'),
    });
  };

  const keys = info?.keys ?? [];
  const stopModes = info?.stopModes ?? [];
  // The headset's key-up can be lost over RDP (measured), so the server refuses
  // 'hold' for it; offering it would only produce a 400.
  const headsetStopModes = stopModes.filter((m): m is Exclude<DeskStopMode, 'hold'> => m !== 'hold');
  const outputs = info?.outputs ?? [];
  const usesSilence = desk.stop === 'silence' || desk.headsetStop === 'silence';

  const changeHotkey = (hotkey: string) => {
    setSaveError(null);
    if (hotkey !== desk.hotkey) submit({ hotkey });
  };

  const status = info?.status;
  const bad = !!status && !FINE_STATES.has(status.state);

  // A wrapper, not a fragment: the labels sat on the control above (SET-17).
  return (
    <div className="space-y-3">
      <SectionHeading>Desk dictation</SectionHeading>
      <Hint>
        Runs on the PC this dashboard server runs on (the desk). Works in any Windows app and
        pastes the text at the cursor.
      </Hint>

      <CheckboxField label="Enable desk dictation" checked={desk.enabled} onChange={(v) => submit({ enabled: v })} />

      <Field label="Hotkey">
        <ChordPicker value={desk.hotkey} keys={keys} onChange={changeHotkey} />
        {saveError && <Hint bad>{saveError}</Hint>}
      </Field>

      <Field label="Hotkey stops">
        <Select
          aria-label="Hotkey stop"
          value={desk.stop}
          onChange={(e) => submit({ stop: e.target.value as DeskStopMode })}
        >
          {stopModes.map((m) => <option key={m} value={m}>{STOP_LABELS[m]}</option>)}
        </Select>
      </Field>

      <Field label="Hotkey text goes to">
        <Select
          aria-label="Hotkey output"
          value={desk.output}
          onChange={(e) => submit({ output: e.target.value as DeskOutput })}
        >
          {outputs.map((o) => <option key={o} value={o}>{OUTPUT_LABELS[o]}</option>)}
        </Select>
      </Field>

      <Field label="Headset button (EarPods middle button)">
        <CheckboxField
          label="Use the headset button for dictation"
          checked={desk.headsetEnabled}
          onChange={(v) => submit({ headsetEnabled: v })}
        />
        <Hint>
          While on, Play/Pause from that button no longer reaches media apps. Volume keys are
          not affected.
        </Hint>
      </Field>

      <Field label="Headset button stops">
        <Select
          aria-label="Headset stop"
          value={desk.headsetStop}
          onChange={(e) => submit({ headsetStop: e.target.value as Exclude<DeskStopMode, 'hold'> })}
        >
          {headsetStopModes.map((m) => <option key={m} value={m}>{STOP_LABELS[m]}</option>)}
        </Select>
      </Field>

      <Field label="Headset text goes to">
        <Select
          aria-label="Headset output"
          value={desk.headsetOutput}
          onChange={(e) => submit({ headsetOutput: e.target.value as DeskOutput })}
        >
          {outputs.map((o) => <option key={o} value={o}>{OUTPUT_LABELS[o]}</option>)}
        </Select>
      </Field>

      {usesSilence && (
        <div>
          <SliderField
            label="Silence that ends it"
            value={desk.silenceMs}
            min={500} max={5000} step={100} unit="ms"
            onChange={(v) => submit({ silenceMs: v })}
          />
          <Hint>For a binding set to stop on silence: how long a pause after speech ends the dictation.</Hint>
        </div>
      )}

      <Field label="Sounds">
        <Select
          aria-label="Dictation sounds"
          value={desk.cues}
          onChange={(e) => submit({ cues: e.target.value as DeskCues })}
        >
          {CUE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
      </Field>

      <div>
        <Disclosure
          label="Timing and limits"
          open={showAdvanced}
          onToggle={() => setShowAdvanced((p) => !p)}
        />
        {showAdvanced && (
          <div className="mt-3 space-y-3">
            <div>
              <SliderField
                label="Lookback"
                value={desk.prerollMs}
                min={0} max={2000} step={100} unit="ms"
                onChange={(v) => submit({ prerollMs: v })}
              />
              <Hint>0 opens the microphone only while you dictate (recommended, and required for a Remote Desktop microphone, which can freeze when held open). Above 0 keeps the microphone open all the time so audio from just before the key press is kept and the first word is not clipped.</Hint>
            </div>
            <SliderField
              label="Longest dictation"
              value={desk.maxSeconds}
              min={10} max={600} step={10} unit="s"
              onChange={(v) => submit({ maxSeconds: v })}
            />
          </div>
        )}
      </div>

      {status && (
        <div className="text-micro text-[var(--text-tertiary)] space-y-1">
          <div>
            Status:{' '}
            <span className={bad ? 'text-err' : 'text-fg-2'}>
              {statusSentence(status, desk.hotkey, desk.stop)}
            </span>
          </div>
          {status.mic && (
            <div>
              Microphone: <span className="text-fg-2">{status.mic}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
