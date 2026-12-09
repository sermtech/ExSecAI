import { useDeviceSpeech } from '../../hooks/useDeviceSpeech';
import { CheckboxField, ScopeBadge } from './settingsControls';

/**
 * "Speak replies on this device" in Voice settings: THIS browser's
 * `speech.autoplay` (docs/plans/2026-10-27-tts-per-device-spec.md D2), the same
 * value as the chat header's switch. Absent = off.
 *
 * An unnamed browser cannot save it, and is handled as `HeadsetButtonSettings`
 * handles one: the switch waits and says where to name the device. It does not
 * open the naming picker from here, because this panel is the top layer and the
 * picker would open UNDER it (found in the 2026-10-27 browser check). The chat
 * header's switch does open the picker (`useDeviceSpeech` -> Layout).
 */
export default function DeviceSpeechSetting() {
  const { autoplay, isDeclared, update, saving } = useDeviceSpeech();
  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap">
        <CheckboxField
          label="Speak replies on this device"
          checked={autoplay}
          disabled={!isDeclared || saving}
          onChange={(v) => update({ autoplay: v })}
        />
        <ScopeBadge scope="device" />
      </div>
      <p className="text-cap text-fg-muted mt-1 leading-snug">
        {isDeclared
          ? 'Reads a reply aloud here only when you asked from this device. Other devices keep their own switch.'
          : 'This browser has not been named yet. Turn on Speak replies on this device in the chat menu, or tap Hey Phoenix in the header, to name it.'}
      </p>
    </div>
  );
}
