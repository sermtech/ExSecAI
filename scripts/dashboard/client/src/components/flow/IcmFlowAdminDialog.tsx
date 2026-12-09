import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';

import { INPUT } from './shared';
import { Button } from '../ui/Button';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { ApiError } from '../../lib/api/base';
import { fetchIcmRefs, icmProblem, postIcmDeleteFlow, postIcmRenameFlow } from '../../lib/api/icm';

type Blockers = { projects: string[]; runs: string[] };

/**
 * Rename or delete a KIT (`icm.py rename-flow` / `delete-flow`, `POST /api/icm/rename-flow|delete-flow`; US-12).
 * Both first show what uses the flow (`GET /api/icm/refs`: projects and runs). Delete moves the kit to the
 * skill's `.trash/` and needs the flow's name typed. Both are refused by the skill while a project or a run
 * uses the flow (a 422 carrying `projects` and `runs`: a run reads its instructions live from the kit); the
 * dialog then names them and offers "Rename anyway" / "Delete anyway", which resends with `force` (neither
 * ever edits a project or a run). Only the dashboard's RALPH folder is searched, and the dialog says so. The sha is the one from the page's last inspect; a 409 says the
 * file moved and asks the page to re-inspect (`onStale`). `onDone` runs after the write landed and closes
 * the dialog; if it throws, its message is shown. Portal and focus trap as `NameInputDialog`.
 */
export default function IcmFlowAdminDialog({ mode, slug, sha256, onDone, onStale, onClose }: {
  mode: 'rename' | 'delete';
  /** The kit's folder name. */
  slug: string;
  sha256: string;
  /** After a landed write; `to` is the new name on a rename. */
  onDone: (to: string) => Promise<void>;
  onStale: () => void;
  onClose: () => void;
}) {
  const refs = useQuery({ queryKey: ['icm-refs', slug], queryFn: () => fetchIcmRefs(slug), gcTime: 0, retry: false });
  const [text, setText] = useState(mode === 'rename' ? slug : '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<Blockers | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(dialogRef);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  const value = text.trim();
  const ready = mode === 'delete' ? text === slug : value.length > 0 && value !== slug;

  const submit = async (force: boolean) => {
    if (!ready || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      if (mode === 'delete') await postIcmDeleteFlow({ slug, expectSha: sha256, shared: true, ...(force ? { force: true } : {}) });
      else await postIcmRenameFlow({ from: slug, to: value, expectSha: sha256, shared: true, ...(force ? { force: true } : {}) });
      await onDone(value);
    } catch (err) {
      const p = icmProblem(err);
      if (p.kind === 'conflict' && p.exists) {
        setProblem(`A flow named ${value} already exists.`);
      } else if (p.kind === 'conflict') {
        setProblem('The flow changed on disk; reloaded it, try again.');
        onStale();
      } else if (p.kind === 'invalid' && (p.projects?.length || p.runs?.length)) {
        setBlockers({ projects: p.projects ?? [], runs: p.runs ?? [] });
      } else if (p.kind === 'invalid') {
        setProblem(p.errors.join('; '));
      } else {
        setProblem(err instanceof ApiError && typeof err.body?.error === 'string' ? err.body.error : p.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const list = (label: string, items: string[]) => items.length > 0 && (
    <div className="mt-1">
      <div className="text-cap font-semibold text-fg-2">{label}</div>
      <ul className="list-disc pl-5">{items.map((p) => <li key={p} className="break-all font-mono text-micro text-fg-2">{p}</li>)}</ul>
    </div>
  );

  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-scrim"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-2xl"
      >
        <h3 id={titleId} className="mb-3 text-sm font-semibold text-fg">{mode === 'delete' ? 'Delete' : 'Rename'} flow {slug}</h3>
        <div className="mb-3 rounded border border-line p-2">
          {refs.isLoading && <p className="text-cap text-fg-muted">Checking what uses this flow...</p>}
          {refs.error && <p className="text-cap text-err">{(refs.error as Error).message}</p>}
          {refs.data && (refs.data.projects.length === 0 && refs.data.runs.length === 0
            ? <p className="text-cap text-fg-2">No project or run in the dashboard's RALPH folder uses this flow (projects elsewhere are not searched).</p>
            : (
              <>
                <p className="text-cap text-fg-2">Used by:</p>
                {list('Projects', refs.data.projects)}
                {list('Runs', refs.data.runs)}
              </>
            ))}
        </div>
        {mode === 'delete' ? (
          <>
            <p className="mb-2 text-cap text-fg-2">The kit moves to the skill's .trash folder, where it can be recovered by hand. Type the flow name to confirm.</p>
            <input
              aria-label="Type the flow name to confirm"
              className={`${INPUT} mb-3 w-full`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void submit(false); }}
              autoFocus
            />
          </>
        ) : (
          <label className="mb-3 flex flex-col gap-1 text-cap text-fg-2">
            New flow name (lowercase letters, digits and dashes)
            <input
              aria-label="New flow name"
              className={INPUT}
              value={text}
              onChange={(e) => { setText(e.target.value); setBlockers(null); setProblem(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') void submit(false); }}
              autoFocus
            />
          </label>
        )}
        {problem && <p role="alert" className="mb-3 text-cap text-err">{problem}</p>}
        {blockers && (
          <div role="alert" className="mb-3 text-cap text-err">
            <p>Nothing was {mode === 'delete' ? 'deleted' : 'renamed'}: these use {slug}. Runs read their instructions from this kit, so they fail until it is back; projects are not edited.</p>
            {list('Projects', blockers.projects)}
            {list('Runs', blockers.runs)}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          {blockers && <Button size="sm" variant="danger" disabled={!ready || busy} onClick={() => void submit(true)}>{mode === 'delete' ? 'Delete anyway' : 'Rename anyway'}</Button>}
          {mode === 'delete'
            ? <Button size="sm" variant="danger" disabled={!ready || busy} onClick={() => void submit(false)}>Delete</Button>
            : <Button size="sm" variant="primary" disabled={!ready || busy} onClick={() => void submit(false)}>Rename</Button>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
