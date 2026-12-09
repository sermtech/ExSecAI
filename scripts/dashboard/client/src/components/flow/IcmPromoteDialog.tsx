import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { INPUT } from './shared';
import { Button } from '../ui/Button';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { icmEditProblem, kitName, postIcmPromote } from '../../lib/api/icm';
import type { IcmLoaded } from '../../lib/icm-graph';

/**
 * "Make a shared piece" on a kit's step (`icm.py promote-section`, `POST /api/icm/promote`):
 * the step's piece and its flow section become one new DRAFT library piece `story/<name>`,
 * the step uses it and its section is removed, so other flows reuse it instead of copying.
 * The `story/` prefix is fixed; the owner gives the rest and a one-line why. Errors stay
 * in the dialog; a conflict also re-inspects, so the next try carries the fresh sha.
 * Portal and focus trap as `NameInputDialog`.
 */
export default function IcmPromoteDialog({ inspect, step, onChanged, onClose }: {
  inspect: IcmLoaded;
  /** The step to promote. */
  step: string;
  /** Re-inspect after a write (or a conflict). */
  onChanged: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState(`${kitName(inspect.flow)}-${step}`);
  const [why, setWhy] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(dialogRef);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ready = name.trim().length > 0 && why.trim().length > 0;

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    let done = false;
    try {
      await postIcmPromote({
        path: inspect.flow.path, step, as: `story/${name.trim()}`, why: why.trim(), expectSha: inspect.flow.sha256, shared: true,
      });
      done = true;
    } catch (err) {
      setProblem(icmEditProblem(err));
    }
    await onChanged();
    setBusy(false);
    if (done) onClose();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-scrim"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-2xl"
      >
        <h3 id={titleId} className="mb-2 text-sm font-semibold text-fg">Make a shared piece from {step}</h3>
        <p className="mb-4 text-cap text-fg-2">
          The step's piece and its flow section become one new draft piece in the library; this step uses it and its section is removed, so other flows can reuse it.
        </p>
        <div className="mb-3 flex items-center gap-1 text-cap text-fg-2">
          <span className="font-mono">story/</span>
          <input
            aria-label="Piece name"
            className={`${INPUT} flex-1`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </div>
        <label className="mb-4 flex flex-col gap-1 text-cap text-fg-2">
          Why (the failure or need this piece answers)
          <textarea className={INPUT} rows={3} value={why} onChange={(e) => setWhy(e.target.value)} />
        </label>
        {problem && <p role="alert" className="mb-3 text-cap text-err">{problem}</p>}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" variant="primary" disabled={!ready || busy} onClick={() => void submit()}>Make shared piece</Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
