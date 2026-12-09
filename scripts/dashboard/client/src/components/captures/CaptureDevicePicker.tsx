import { useEffect, useRef, useState } from 'react';
import { X, Monitor, Smartphone, Plus } from 'lucide-react';
import { useCaptureDevices } from '../../hooks/useCaptures';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Field';

/**
 * "Which device is this?"
 *
 * Device identity is DECLARED, never inferred, and this is where the declaring
 * happens. There is no honest automatic signal for "the same physical machine on
 * a different origin": source IP diverges by route on one box, browser device ids
 * are per-origin randomised, and cookies are per-origin exactly like
 * localStorage. This app is reachable on four origins, so without this one tap
 * per origin a single laptop presents as four devices and can run four
 * concurrent captures of the same room.
 *
 * Which is why picking an EXISTING name is the primary action rather than a
 * secondary one: choosing "Desk PC" from a second origin binds that origin to
 * the SAME deviceId (the server matches on the name), and that is the entire
 * mechanism for the four-origin problem.
 *
 * It resolves to a NAME, not a device, because the server owns id allocation --
 * `registerCaptureDevice` returns the existing device for a name it already has.
 */
export default function CaptureDevicePicker({
  suggested, onChoose, onCancel,
}: {
  suggested: string;
  onChoose: (name: string) => void;
  onCancel: () => void;
}) {
  const { data: devices } = useCaptureDevices();
  const [name, setName] = useState(suggested);
  const known = devices ?? [];
  const dialogRef = useRef<HTMLDivElement>(null);
  // The dialog role and the trap belong on the PANEL. They were on the scrim,
  // which meant the accessible dialog also contained the whole blocked page.
  useFocusTrap(dialogRef);

  // Escape cancels, matching the scrim click and the X button that already do.
  // The only field here is pre-filled with a suggestion the user did not type,
  // so there is no authored input to lose.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-overlay flex items-center justify-center bg-scrim p-4"
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="capture-device-picker-title"
        // Opaque in every theme: --bg-secondary alone is translucent, so it is
        // layered over the solid --bg-primary (the DropdownMenu rule, ui/AGENTS.md).
        className="w-full max-w-md rounded-lg border border-line p-4 [background:linear-gradient(var(--bg-secondary),var(--bg-secondary)),var(--bg-primary)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h2 id="capture-device-picker-title" className="text-body font-semibold">Which device is this?</h2>
            <p className="text-mini text-fg-2 mt-1">
              Recordings are kept apart per device. Pick the same name you used on
              this machine before, so its origins count as one device.
            </p>
          </div>
          <IconButton icon={X} label="Cancel" onClick={onCancel} className="shrink-0" />
        </div>

        {known.length > 0 && (
          <div className="space-y-1 mb-3">
            {known.map(d => (
              <button
                key={d.deviceId}
                onClick={() => onChoose(d.name)}
                type="button"
                className="active:scale-[0.97] transition-transform duration-100 w-full flex items-center gap-2 px-3 py-2 min-h-[44px] rounded border border-line hover:border-accent text-left text-body"
              >
                {/iphone|android|phone|ipad/i.test(d.name)
                  ? <Smartphone className="w-4 h-4 text-fg-2 shrink-0" />
                  : <Monitor className="w-4 h-4 text-fg-2 shrink-0" />}
                <span className="truncate">{d.name}</span>
              </button>
            ))}
          </div>
        )}

        <form
          onSubmit={(e) => { e.preventDefault(); if (name.trim()) onChoose(name.trim()); }}
          className="flex gap-2"
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="New device name"
            placeholder="New device name"
            className="flex-1 min-w-0"
          />
          <Button type="submit" variant="primary" icon={Plus} disabled={!name.trim()} className="shrink-0">
            Use this
          </Button>
        </form>
      </div>
    </div>
  );
}
