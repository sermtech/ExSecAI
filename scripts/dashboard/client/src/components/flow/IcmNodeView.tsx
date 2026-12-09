import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, X } from 'lucide-react';

import MarkdownView from '../markdown/MarkdownView';
import { Button } from '../ui/Button';
import IcmSectionEditor from './IcmSectionEditor';
import { fetchIcmFile } from '../../lib/api/icm';
import { breakDirectives, fenceFrontmatter, pieceBody } from '../../lib/icm-text';
import type { IcmInspect, IcmLoaded, IcmStep } from '../../lib/icm-graph';

type Editing = 'flow' | 'project' | 'piece' | null;

/**
 * One ICM step, opened by double-click: the library piece, this flow's section
 * and the project's section, each as markdown, then Outputs and Checks.
 *
 * Edits open `IcmSectionEditor` (`MarkdownEditor`, saved through
 * `icm.py write-section` with the sha the editor opened with), in the pane of
 * the section they write, so the piece stays shown read-only beside it.
 * Customize opens on the existing section or empty, never a copy of the piece:
 * a section ADDS to the piece (VISION C7).
 * On a RUN only the project section is written ("Customize for this project",
 * PROJECT.md); the kit's FLOW.md and the piece are templates, edited from the kit.
 * On a KIT, "Customize for this flow" and the flow section's Edit write FLOW.md,
 * and editing the shared piece drafts it for every flow in `used_by`, so it needs
 * an unlock naming them. Both are writes into the skill repo and are sent with
 * `shared: true`, without which the server refuses them.
 */
export default function IcmNodeView({ step, inspect, reinspect, onClose }: {
  step: IcmStep;
  inspect: IcmLoaded;
  /** Re-run inspect; resolves to the fresh answer. */
  reinspect: () => Promise<IcmInspect | undefined>;
  onClose: () => void;
}) {
  const piecePath = step.piece?.path ?? null;
  const isRun = !!inspect.run;
  const kitName = inspect.flow.path.split(/[\\/]/).slice(-2)[0];
  const [editing, setEditing] = useState<Editing>(null);
  const [unlockAsked, setUnlockAsked] = useState(false);
  const piece = useQuery({
    queryKey: ['icm-file', piecePath],
    queryFn: () => fetchIcmFile(piecePath as string),
    enabled: !!piecePath,
  });

  useEffect(() => {
    // Escape closes the view only when no editor is open: it must never drop unsaved text.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !editing) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, editing]);

  const done = async () => { await reinspect(); setEditing(null); };
  /** Re-inspect, then this step's section and its file's sha as they now are on disk. */
  const sectionOf = (which: 'flow_section' | 'project_section') => async () => {
    const fresh = await reinspect();
    const sha = which === 'flow_section' ? fresh?.flow?.sha256 : fresh?.project?.sha256;
    if (!fresh || !sha) throw new Error('Could not re-read the file; it may be invalid now.');
    return { text: fresh.steps.find((s) => s.id === step.id)?.[which] ?? '', sha };
  };
  const reloadPiece = async () => {
    const sha = (await reinspect())?.steps.find((s) => s.id === step.id)?.piece?.sha256;
    if (!sha) throw new Error('Could not re-read the piece.');
    return { text: pieceBody((await piece.refetch()).data?.text ?? ''), sha };
  };
  const flowEditor = (label: string, initial: string) => (
    <IcmSectionEditor
      label={label}
      initial={initial}
      path={inspect.flow.path}
      target={step.id}
      sha={inspect.flow.sha256}
      shared
      onSaved={done}
      onCancel={() => setEditing(null)}
      reloadTheirs={sectionOf('flow_section')}
    />
  );
  const edit = (which: Editing, what: string) => (
    <Button size="sm" variant="ghost" onClick={() => setEditing(which)} disabled={editing !== null}>{what}</Button>
  );

  return (
    <div role="dialog" aria-modal="true" aria-label={`Step ${step.id}`} className="fixed inset-0 z-modal flex flex-col bg-surface">
      <header className="flex items-center gap-3 border-b border-line px-4 py-2">
        <h2 className="text-lead font-semibold text-fg">{step.id}</h2>
        <span className="text-cap text-fg-muted">{step.use}</span>
        {step.piece && <span className="text-cap text-fg-muted">v{step.piece.version} {step.piece.status}</span>}
        {step.gate && <span className="text-cap text-warn">gate: {step.gate}</span>}
        {step.module && <span className="text-cap text-fg-muted">optional: {step.module}{step.skipped ? ' (skipped)' : ''}</span>}
        {step.ticks && <span className="text-cap text-fg-2">{step.ticks.done}/{step.ticks.total} ticks</span>}
        <button type="button" onClick={onClose} aria-label="Close" className="ml-auto grid h-8 w-8 place-items-center rounded text-fg-muted hover:bg-surface-2 hover:text-fg">
          <X className="h-4 w-4" />
        </button>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-auto p-4 lg:grid-cols-3">
        <Section title="Piece" action={isRun ? (inspect.project ? edit('project', 'Customize for this project') : null)
          : piece.data && step.piece?.sha256 ? (
            <>
              {edit('flow', 'Customize for this flow')}
              <Button size="sm" variant="ghost" onClick={() => setUnlockAsked(true)} disabled={editing !== null}>Edit shared piece</Button>
            </>
          ) : null}>
          {isRun && <p className="mb-2 text-cap text-fg-muted">Open the {kitName} kit to change the template.</p>}
          {unlockAsked && editing !== 'piece' && step.piece && (
            <div role="alert" className="mb-2 flex flex-col gap-2 rounded border border-warn p-2 text-cap text-warn">
              <p className="inline-flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5" />
                Editing {step.use} drafts it for every flow that uses it: {(step.piece.used_by ?? []).join(', ') || 'none listed'}.
                It reads draft until the owner approves it again.
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant="danger" onClick={() => { setUnlockAsked(false); setEditing('piece'); }}>Unlock and edit the shared piece</Button>
                <Button size="sm" onClick={() => setUnlockAsked(false)}>Keep it locked</Button>
              </div>
            </div>
          )}
          {editing === 'piece' && step.piece?.sha256 && piecePath ? (
              <IcmSectionEditor
                label="the shared piece"
                initial={pieceBody(piece.data?.text ?? '')}
                path={piecePath}
                target="body"
                sha={step.piece.sha256}
                shared
                onSaved={async () => { await piece.refetch(); await done(); }}
                onCancel={() => setEditing(null)}
                reloadTheirs={reloadPiece}
              />
            )
            : !piecePath ? <Empty>No library piece.</Empty>
              : piece.error ? <p className="text-cap text-err">{(piece.error as Error).message}</p>
                : piece.data ? <MarkdownView>{fenceFrontmatter(breakDirectives(piece.data.text))}</MarkdownView> : <Empty>Loading...</Empty>}
        </Section>
        <Section title="Flow section" action={isRun ? null : edit('flow', 'Edit')}>
          {editing === 'flow' ? flowEditor('the flow section', step.flow_section ?? '')
            : step.flow_section ? <MarkdownView>{breakDirectives(step.flow_section)}</MarkdownView> : <Empty>Empty.</Empty>}
        </Section>
        <div className="flex min-w-0 flex-col gap-4">
          <Section title="Project section" action={inspect.run && inspect.project ? edit('project', 'Edit') : null}>
            {editing === 'project' && inspect.project ? (
              <IcmSectionEditor
                label="the project section"
                initial={step.project_section ?? ''}
                path={inspect.project.path}
                target={step.id}
                sha={inspect.project.sha256}
                onSaved={done}
                onCancel={() => setEditing(null)}
                reloadTheirs={sectionOf('project_section')}
              />
            ) : step.project_section === null ? <Empty>Not a run.</Empty>
              : step.project_section ? <MarkdownView>{breakDirectives(step.project_section)}</MarkdownView> : <Empty>Empty.</Empty>}
          </Section>
          <Section title="Outputs">
            {step.outputs.length ? (
              <ul className="list-disc pl-5 text-body text-fg">{step.outputs.map((o) => <li key={o}><code>{o}</code></li>)}</ul>
            ) : <Empty>None.</Empty>}
          </Section>
          <Section title="Checks">
            {step.checks.length ? (
              <ul className="flex flex-col gap-1 text-body text-fg">
                {step.checks.map((c, i) => (
                  <li key={i}>
                    <code>{c.id}</code>{' '}
                    <span className="text-cap text-fg-muted">{Object.entries(c.args).map(([k, v]) => `${k}=${v}`).join(' ')}</span>
                  </li>
                ))}
              </ul>
            ) : <Empty>None.</Empty>}
          </Section>
        </div>
      </div>
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 rounded-md border border-line p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-cap font-semibold uppercase tracking-wide text-fg-muted">{title}</h3>
        {action && <div className="ml-auto flex gap-1">{action}</div>}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-cap text-fg-muted">{children}</p>;
}
