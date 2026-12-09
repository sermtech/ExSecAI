/**
 * The ambient surface's microphone control -- butler's centre orb, on our lease.
 *
 * WHY IT CALLS THE LEASE HOOK DIRECTLY rather than taking the wake agent as a
 * prop: `useWakeLease` is documented as the ONE place that turns "on/off" into a
 * `wake.listener` patch, precisely so the rule about what may be written -- this
 * device's id, or null, never another device's -- has a single home. The header
 * pill in `Layout`, `VoiceSettingsPanel` and the agent's own
 * self-disable-on-failure path are already callers. This is the fourth, and
 * adding it costs no second source of truth. `useWakeAgent` stays where it is,
 * in `Layout`, owning the session; nothing here opens a microphone.
 *
 * WHY IT IS BIG. This is a full-screen takeover, typically looked at from across
 * a room or on a phone propped up somewhere. butler's own stylesheet carries a
 * note that the mic must stay reachable on a landscape phone, and its shipped
 * orb is 84px. A 36px header chip is the wrong target for the primary action on
 * a surface whose entire purpose is hands-free operation.
 *
 * THE REFUSAL IS THE POINT OF THE ERROR LINE. The lease names a DECLARED capture
 * device, so a browser that has never been named cannot hold it and
 * `setListening` answers false instead of throwing. Rendering nothing there
 * would be a switch that silently stays off, which is exactly what sent the
 * owner through three devices looking for the one that was listening
 * (2026-08-08). Naming the device is a tap on the Phoenix key in `Layout`'s
 * header, and it deliberately does not live here; the message says where to go.
 */
import { useState } from 'react';
import { Mic, MicOff } from 'lucide-react';
import { useWakeTuning } from '../../hooks/useWakeTuning';
import { useWakeLease, UNNAMED_DEVICE_REFUSAL } from '../../hooks/useWakeLease';

export default function AmbientMicOrb() {
  const { enabled } = useWakeTuning();
  const lease = useWakeLease();
  const [refused, setRefused] = useState<string | null>(null);

  const toggle = () => {
    // FAIL LOUD on a refusal -- see the header. `setListening` returns false
    // only when this browser has no declared device.
    setRefused(lease.setListening(!enabled) ? null : UNNAMED_DEVICE_REFUSAL);
  };

  return (
    <div className="flex shrink-0 flex-col items-center gap-2">
      <button
        onClick={toggle}
        aria-pressed={enabled}
        aria-label={`Hey Phoenix: ${lease.description}`}
        title={lease.description}
        className={`transition-press grid h-[84px] w-[84px] place-items-center rounded-full border
          duration-100 active:scale-[0.97] ${
            enabled
              ? 'border-[var(--ambient-sa)] text-[var(--ambient-sa)]'
              : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]'
          }`}
        style={enabled ? { boxShadow: '0 0 28px -6px var(--ambient-sa)' } : undefined}
      >
        {enabled ? <Mic className="h-7 w-7" /> : <MicOff className="h-7 w-7" />}
      </button>

      {/* The lease's OWN sentence, not a re-derivation of it. It already says
          "Listening on this device" / "Listening on iPhone" / "Nobody is
          listening" / "This device has not been named yet", so the orb and the
          settings panel cannot describe the same lease differently. */}
      <span
        data-testid="ambient-mic-description"
        className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-muted)]"
      >
        {lease.description}
      </span>

      {refused && (
        <p role="alert" className="m-0 max-w-[32ch] text-center text-[11px] text-[var(--text-secondary)]">
          {refused}
        </p>
      )}
    </div>
  );
}
