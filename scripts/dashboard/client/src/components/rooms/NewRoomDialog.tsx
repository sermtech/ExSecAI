import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { Button } from '../ui/Button';
import { Input, Select } from '../ui/Field';
import { TouchCheckbox } from '../ui/TouchCheckbox';
import type { NewRoomInput, RoomMode } from '../../lib/types';

export interface RoomAgentOption {
  slug: string;
  label: string;
  /** The agent's one-line role. */
  role?: string;
}

export interface NewRoomDialogProps {
  /** Agent packs that can be seated. */
  agents: RoomAgentOption[];
  onCreate: (input: NewRoomInput) => void;
  onClose: () => void;
  /** Why the last attempt was refused (the server's own message). */
  error?: string;
  busy?: boolean;
}

/** The human as a room owner (`owner` on the server). */
const ME = 'owner';

/** "New room": a title, the agents to seat, who owns it (writes the conclusion) and the mode. */
export default function NewRoomDialog({ agents, onCreate, onClose, error, busy }: NewRoomDialogProps) {
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState(ME);
  const [mode, setMode] = useState<RoomMode>('normal');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const dialogRef = useRef<HTMLDivElement>(null);
  const ids = useId();
  useFocusTrap(dialogRef);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  // An agent owner must be seated (it writes the conclusion, so it must be askable): shown checked and locked.
  const seated = (slug: string) => picked.has(slug) || slug === owner;
  const participants = agents.filter((a) => seated(a.slug)).map((a) => a.slug);
  const valid = title.trim() !== '' && participants.length > 0;
  const toggle = (slug: string, on: boolean) => setPicked((prev) => {
    const next = new Set(prev);
    if (on) next.add(slug); else next.delete(slug);
    return next;
  });
  const submit = () => { if (valid && !busy) onCreate({ title: title.trim(), owner, participants, mode }); };

  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-scrim"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        className="bg-surface rounded-2xl p-6 w-full max-w-md max-h-[90dvh] overflow-y-auto border border-line shadow-2xl"
      >
        <h3 id={`${ids}-title`} className="text-sm font-semibold text-fg mb-4">New room</h3>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-cap text-fg-2" htmlFor={`${ids}-t`}>Title</label>
            <Input id={`${ids}-t`} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="The question or topic" autoFocus />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-cap text-fg-2" htmlFor={`${ids}-o`}>Owner</label>
            <Select id={`${ids}-o`} value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value={ME}>Me (I write the conclusion)</option>
              {agents.map((a) => <option key={a.slug} value={a.slug}>{a.label}</option>)}
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-cap text-fg-2" htmlFor={`${ids}-m`}>Mode</label>
            <Select id={`${ids}-m`} value={mode} onChange={(e) => setMode(e.target.value as RoomMode)}>
              <option value="normal">normal: only @mentioned agents reply</option>
              <option value="deliberate">deliberate: every seat answers once, the owner writes the verdict</option>
            </Select>
          </div>
          <fieldset className="flex flex-col">
            <legend className="text-cap text-fg-2 mb-1">Agents to seat</legend>
            {agents.length === 0 && <p className="text-cap text-fg-muted">No agents yet</p>}
            {agents.map((a) => (
              <div key={a.slug} className="flex items-center gap-2">
                <TouchCheckbox
                  aria-label={a.label}
                  checked={seated(a.slug)}
                  disabled={a.slug === owner}
                  onChange={(on) => toggle(a.slug, on)}
                />
                <span className="min-w-0 text-body text-fg truncate" aria-hidden="true">{a.label}</span>
                {a.role && <span className="min-w-0 truncate text-cap text-fg-muted" aria-hidden="true">{a.role}</span>}
              </div>
            ))}
          </fieldset>
        </div>
        {error && <p role="alert" className="mt-3 text-xs text-err">{error}</p>}
        <div className="mt-4 flex gap-2 justify-end">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!valid} loading={busy}>Open room</Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
