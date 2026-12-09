import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy } from 'lucide-react';
import type { RalphLoop } from '../../lib/types';
import { useDuplicateRalphLoop } from '../../hooks/useRalphLoops';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { Button } from '../ui/Button';
import { Field, Input } from '../ui/Field';

type CopyMode = 'content' | 'full';

const COPY_MODES: { value: CopyMode; title: string; text: string }[] = [
  { value: 'content', title: 'Settings + content', text: 'Config, PRD/evolve, steering, guardrails -- clean start' },
  { value: 'full', title: 'Full clone', text: 'Everything including progress, state, outputs -- exact copy' },
];

export function DuplicateLoopModal({ loop, onClose, onSuccess }: {
  loop: RalphLoop;
  onClose: () => void;
  onSuccess?: (newId: string) => void;
}) {
  const [name, setName] = useState(`${loop.name} (copy)`);
  // Extract the leaf directory name for a cleaner default (e.g. "RALPH/lecture-copy" instead of full absolute path)
  const dirBasename = loop.directory.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'loop';
  const [directory, setDirectory] = useState(`RALPH/${dirBasename}-copy`);
  const [copyMode, setCopyMode] = useState<CopyMode>('content');
  const duplicateMut = useDuplicateRalphLoop();
  const dialogRef = useRef<HTMLDivElement>(null);
  // The Name field is the first focusable thing in the panel, so the trap lands
  // on exactly the element `autoFocus` below already targets.
  useFocusTrap(dialogRef);

  // Escape closes, matching the scrim click that already discards this form.
  // Both fields arrive pre-filled with derived defaults, so nothing the user
  // authored is at risk.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const canSubmit = name.trim() && directory.trim() && !duplicateMut.isPending;

  const handleDuplicate = () => {
    if (!canSubmit) return;
    duplicateMut.mutate(
      { id: loop.id, data: { name: name.trim(), directory: directory.trim(), copyMode } },
      {
        onSuccess: (result) => {
          onSuccess?.(result.id);
          onClose();
        },
      },
    );
  };

  return createPortal(
    <div className="fixed inset-0 bg-scrim z-modal flex items-center justify-center p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="duplicate-loop-title"
        className="w-full max-w-md rounded-xl border border-line bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-5 py-4 border-b border-line">
          <Copy className="w-4 h-4 text-fg-2" aria-hidden="true" />
          <h2 id="duplicate-loop-title" className="text-note font-semibold text-fg">Duplicate loop</h2>
        </div>

        <div className="px-5 py-4 space-y-4">
          <Field label="Name">
            <Input type="text" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>

          <Field label="Directory">
            <Input type="text" value={directory} onChange={(e) => setDirectory(e.target.value)} className="font-mono" />
          </Field>

          {/* Copy mode: two radio cards, each a whole tappable row (a native radio
              is a 13px target). */}
          <div>
            <div id="duplicate-loop-mode" className="block text-body font-medium text-fg-2 mb-1.5">Copy mode</div>
            <div role="radiogroup" aria-labelledby="duplicate-loop-mode" className="space-y-1.5">
              {COPY_MODES.map(m => {
                const on = copyMode === m.value;
                return (
                  <button
                    key={m.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setCopyMode(m.value)}
                    className={`flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 coarse:min-h-11 text-left transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:outline-accent ${
                      on ? 'border-line-strong bg-surface-2' : 'border-line hover:bg-surface-2'
                    }`}
                  >
                    <span aria-hidden="true" className={`mt-1 grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full border ${on ? 'border-fg' : 'border-line-strong'}`}>
                      {on && <span className="h-1.5 w-1.5 rounded-full bg-fg" />}
                    </span>
                    <span>
                      <span className="block text-body font-medium text-fg">{m.title}</span>
                      <span className="block text-cap text-fg-muted">{m.text}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-line">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={Copy} onClick={handleDuplicate} disabled={!canSubmit}>Duplicate</Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
