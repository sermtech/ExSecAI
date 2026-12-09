import { useDeviceHeadsetSettings } from '../../hooks/useDeviceHeadsetSettings';
import { armHeadset, useHeadsetStatus, type HeadsetEvent } from '../../hooks/useHeadsetButton';
import type { DeviceHeadsetSettings } from '../../lib/types/capture';
import { CheckboxField, Field, Hint, SectionHeading, ToggleGroup } from './settingsControls';
import { Button } from '../ui/Button';

/**
 * The headset button on THIS browser (docs/plans/2026-10-21-headset-button.md):
 * the switch, what a stop does, the Arm button, and the live event log.
 *
 * The log is the point on a phone. Whether iOS hands a background tab's media
 * session the headset button is unproven, and a phone has no console -- so every
 * raw event, every press and every refusal is listed here as it happens.
 *
 * The listening itself is `useHeadsetButton`, mounted once in Layout; this card
 * only reads its module state, so opening Settings twice installs nothing twice.
 */
const OUTPUTS: { value: DeviceHeadsetSettings['output']; label: string }[] = [
  { value: 'composer', label: 'Insert into the composer' },
  { value: 'composer_send', label: 'Insert and send' },
];

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function EventRow({ event }: { event: HeadsetEvent }) {
  return (
    <li className="flex gap-2 text-micro">
      <span className="tabular-nums text-fg-muted shrink-0">{formatTime(event.at)}</span>
      <span className={event.kind === 'arm_failed' || event.kind === 'no_target' ? 'text-err' : 'text-fg-2'}>
        {event.kind}
      </span>
      {event.detail && <span className="text-fg-muted min-w-0 break-words">{event.detail}</span>}
    </li>
  );
}

export default function HeadsetButtonSettings() {
  const { headset, isDeclared, update, saving } = useDeviceHeadsetSettings();
  const { armed, events } = useHeadsetStatus();

  return (
    <>
      <SectionHeading>Headset button (this device)</SectionHeading>
      <Hint>
        The middle button on a wired headset starts and stops the composer
        microphone. A web page only receives that button while it is playing
        sound, so after switching it on tap Arm once each time the page loads: it
        plays a silent loop and takes the play/pause button. While armed, the
        button no longer controls music on this device. On an iPhone keep this
        tab open in the browser.
      </Hint>

      <CheckboxField
        label="Use the headset button on this device"
        checked={headset.enabled}
        disabled={!isDeclared || saving}
        onChange={(v) => update({ enabled: v })}
      />
      {!isDeclared && (
        <Hint>
          This is stored per device, and this browser has not been named yet. Tap
          Hey Phoenix in the header once to name it (nothing is recorded) and it
          becomes adjustable here.
        </Hint>
      )}

      <Field label="When you stop">
        <ToggleGroup
          groupLabel="Headset button output"
          value={headset.output}
          options={OUTPUTS}
          onChange={(v) => update({ output: v })}
          disabled={!isDeclared || !headset.enabled || saving}
        />
      </Field>

      <div className="flex items-center gap-2">
        <Button size="sm" onClick={() => { void armHeadset(); }} disabled={!headset.enabled}>
          {armed ? 'Arm again' : 'Arm'}
        </Button>
        <span className={`text-micro ${armed ? 'text-ok' : 'text-fg-muted'}`}>
          {armed ? 'Armed: the button is listening' : 'Not armed'}
        </span>
      </div>

      <div>
        <div className="text-xs text-fg-2 mb-1.5 font-medium">
          Last button events
        </div>
        {events.length === 0 ? (
          <Hint>No button events yet. Press the headset button and they appear here.</Hint>
        ) : (
          <ul className="space-y-0.5" aria-label="Headset button events">
            {[...events].reverse().map((e, i) => <EventRow key={`${e.at}-${i}`} event={e} />)}
          </ul>
        )}
      </div>
    </>
  );
}
