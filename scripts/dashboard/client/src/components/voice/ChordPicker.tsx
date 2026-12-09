import { useState } from 'react';
import type { DeskKey } from '../../lib/api/voice';
import { CheckboxField, Hint } from './settingsControls';
import { Select } from '../ui/Field';

/**
 * A key select plus modifier checkboxes that edit one chord string such as
 * `ctrl+alt+f9`. Shared by desk dictation and desk shortcuts. The key list comes
 * from the server (never a client copy). A key that types a character on its
 * own (not bareSafe) cannot be chosen without a modifier: that half-built chord
 * is held here as a draft and onChange is NOT called until it is valid, so the
 * server's 400 is never the first thing to say so.
 */

const MODIFIERS = ['ctrl', 'alt', 'shift', 'win'] as const;
type Modifier = (typeof MODIFIERS)[number];
const MODIFIER_LABELS: Record<Modifier, string> = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', win: 'Win' };

interface Chord { key: string; mods: Modifier[] }

/** `ctrl+alt+f9` -> key `f9`, mods [ctrl, alt]. The last segment is always the key. */
function parseChord(hotkey: string): Chord {
  const parts = hotkey.split('+');
  const key = parts[parts.length - 1] ?? '';
  const mods = MODIFIERS.filter((m) => parts.slice(0, -1).includes(m));
  return { key, mods };
}

/** Canonical modifier order, the one the server's parser writes and expects. */
function composeChord({ key, mods }: Chord): string {
  return [...MODIFIERS.filter((m) => mods.includes(m)), key].join('+');
}

export interface ChordPickerProps {
  /** The saved chord. */
  value: string;
  keys: DeskKey[];
  /** Called with a complete, valid-shaped chord (may equal `value`). */
  onChange: (chord: string) => void;
  /** aria-label of the key select. */
  keyLabel?: string;
}

export default function ChordPicker({ value, keys, onChange, keyLabel = 'Hotkey key' }: ChordPickerProps) {
  // A chord the owner built that cannot be saved yet. Tied to the value it was
  // started from, so a change from elsewhere discards it instead of showing a
  // stale selection.
  const [draft, setDraft] = useState<{ chord: Chord; base: string } | null>(null);

  const chord = draft && draft.base === value ? draft.chord : parseChord(value);
  const keyInfo = keys.find((k) => k.name === chord.key);
  const needsModifier = !!keyInfo && !keyInfo.bareSafe && chord.mods.length === 0;
  const bareSafeLabels = keys.filter((k) => k.bareSafe).map((k) => k.label).join(', ');

  const changeChord = (next: Chord) => {
    const nextInfo = keys.find((k) => k.name === next.key);
    if (nextInfo && !nextInfo.bareSafe && next.mods.length === 0) {
      setDraft({ chord: next, base: value });
      return;
    }
    setDraft(null);
    onChange(composeChord(next));
  };

  const toggleMod = (m: Modifier, on: boolean) =>
    changeChord({
      key: chord.key,
      mods: on ? [...chord.mods, m] : chord.mods.filter((x) => x !== m),
    });

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[10rem]">
          <Select
            aria-label={keyLabel}
            value={chord.key}
            onChange={(e) => changeChord({ key: e.target.value, mods: chord.mods })}
          >
          {!keyInfo && <option value={chord.key}>{chord.key}</option>}
          {keys.map((k) => (
            <option key={k.name} value={k.name}>{k.label}</option>
          ))}
          </Select>
        </div>
        {MODIFIERS.map((m) => (
          <CheckboxField
            key={m}
            label={MODIFIER_LABELS[m]}
            checked={chord.mods.includes(m)}
            onChange={(v) => toggleMod(m, v)}
          />
        ))}
      </div>
      {needsModifier && (
        <Hint bad>
          {keyInfo?.label} types a character on its own, so it needs at least one modifier
          (Ctrl, Alt, Shift or Win). Not saved yet.
          {bareSafeLabels && ` Keys that work alone: ${bareSafeLabels}.`}
        </Hint>
      )}
    </>
  );
}
