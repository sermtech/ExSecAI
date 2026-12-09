import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, Save, Users, Check, AlertTriangle } from 'lucide-react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, fetchAgent, createAgent, updateAgent, findingsOf } from '../lib/api';
import type { AgentFinding } from '../lib/types';
import { newAgentTemplate } from '../lib/agent-template';
import { useConfirm } from '../contexts/confirm-context-value';
import RemoteChangedNotice from './RemoteChangedNotice';
import { useExternalDraft } from '../hooks/useExternalDraft';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Icon } from './ui/Icon';
import { Field, Input, Textarea } from './ui/Field';
import AgentSettingsForm from './AgentSettingsForm';

interface AgentEditorModalProps {
  isOpen: boolean;
  /** The agent to edit. Ignored in create mode. */
  agentName?: string;
  /** Create a new agent from the template instead of editing one. */
  create?: boolean;
  /** Create mode: called with the saved name once the agent exists. */
  onCreated?: (name: string) => void;
  onClose: () => void;
}

/** Letters, digits, `.`, `_`, `-` -- the characters a pack folder name may hold. */
const NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

function errorText(err: unknown): string {
  if (err instanceof ApiError && typeof err.body?.error === 'string') return err.body.error;
  return err instanceof Error ? err.message : 'Something went wrong';
}

/** The server's findings: errors block the save, warnings are shown beside a save that worked. */
export function FindingsList({ findings }: { findings: AgentFinding[] }) {
  if (findings.length === 0) return null;
  return (
    <ul aria-label="Findings" className="mx-4 mt-3 space-y-1 shrink-0">
      {findings.map((f, i) => (
        <li
          key={i}
          className={`flex items-start gap-2 px-3 py-1.5 rounded-lg text-cap border ${f.level === 'error' ? 'text-err border-err/30' : 'text-warn border-warn/30'}`}
        >
          <Icon icon={AlertTriangle} size="xs" className="mt-0.5 shrink-0" />
          <span><span className="font-mono font-semibold">{f.level}: {f.where}</span> - {f.message}</span>
        </li>
      ))}
    </ul>
  );
}

export default function AgentEditorModal({ isOpen, agentName = '', create = false, onCreated, onClose }: AgentEditorModalProps) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  // A save SUCCEEDING is a word beside Save in the header, which has room for
  // it; a banner above the editor pushed the document down on every save
  // (LIBA-18). A FAILURE still gets its own row: an error is read, not glanced.
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // What the server said about the last save (or refusal); null = nothing saved yet.
  const [saveFindings, setSaveFindings] = useState<AgentFinding[] | null>(null);
  const [newName, setNewName] = useState('');
  // Create mode: set once the agent exists, so a later Save is an update, not a second POST.
  const [createdName, setCreatedName] = useState<string | null>(null);
  // The same agent.md text two ways: the raw file, or one control per frontmatter key.
  const [view, setView] = useState<'text' | 'settings'>('text');
  const [template] = useState(() => newAgentTemplate('New Agent'));
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, isOpen);

  const { data: agent, isLoading, error: fetchError } = useQuery({
    queryKey: ['agent', agentName],
    queryFn: () => fetchAgent(agentName),
    enabled: isOpen && !create && !!agentName,
  });
  // An external agent (a plugin or global one) opens read-only.
  const readOnly = !create && (agent?.editable === false || agent?.external === true);

  // The draft is never re-seeded from the query while it is dirty. It used to
  // be, in an effect keyed on the query object, so a refetch -- which happens
  // on window focus, since staleTime is 2s globally -- replaced whatever was
  // being typed. Dropping the identity to '' while closed makes a reopen start
  // from the server's current copy rather than a stale draft.
  const draft = useExternalDraft(create ? template : (agent?.content ?? ''), isOpen ? (create ? '\u0000new' : agentName) : '');
  const content = draft.value;
  const nameOk = NAME_PATTERN.test(newName);
  const savedName = create ? createdName : agentName;
  // A fresh create is saveable as soon as the name is valid; anything else needs an edit.
  const canSave = !readOnly && (create && !createdName ? nameOk : draft.dirty);

  const saveMutation = useMutation({
    mutationFn: (text: string) => (savedName
      ? updateAgent(savedName, { content: text })
      : createAgent({ name: newName, content: text })),
    onSuccess: (result, text) => {
      draft.markSaved(text);
      setSaveError(null);
      setSaveFindings(result.findings);
      qc.invalidateQueries({ queryKey: ['agents'] });
      qc.invalidateQueries({ queryKey: ['agent', result.name] });
      if (create && !createdName) {
        setCreatedName(result.name);
        // Warnings stay on screen until the owner closes; a clean create closes at once.
        if (result.findings.length === 0) { onCreated?.(result.name); return; }
      }
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    },
    onError: (err: unknown) => {
      setSaved(false);
      const findings = findingsOf(err);
      setSaveFindings(findings);
      // A refused pack is explained by its findings; any other failure by the server's reason.
      setSaveError(findings.length > 0 ? null : errorText(err));
    },
  });

  // Reset the save status when the modal opens. The draft resets itself: its
  // identity is the agent name only while open.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (isOpen) { setSaved(false); setSaveError(null); setSaveFindings(null); setView('text'); }
  }, [isOpen]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const closeNow = () => {
    // A create that succeeded with warnings reports itself now, as the page does for a clean one.
    if (create && createdName) onCreated?.(createdName);
    else onClose();
  };
  // Create mode only counts as unsaved once the template or the name was touched.
  const unsaved = create && !createdName ? (draft.dirty || newName !== '') : draft.dirty;
  const handleClose = async () => {
    if (unsaved && !readOnly) {
      if (!await confirm({ title: 'Discard unsaved changes?', message: 'Your edits to this agent will be lost.', confirmLabel: 'Discard' })) return;
    }
    closeNow();
  };

  const handleSave = () => {
    if (!canSave || saveMutation.isPending) return;
    saveMutation.mutate(content);
  };

  // Close on Escape
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') void handleClose(); };
    if (isOpen) {
      document.addEventListener('keydown', handleEsc);
      return () => document.removeEventListener('keydown', handleEsc);
    }
  });

  // Ctrl+S to save
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        handleSave();
      }
    };
    if (isOpen) {
      document.addEventListener('keydown', handleKey);
      return () => document.removeEventListener('keydown', handleKey);
    }
  });

  if (!isOpen) return null;

  const title = create ? (createdName ?? (newName || 'New agent')) : (agent?.name ?? agentName);
  const shownFindings = saveFindings ?? (create ? [] : (agent?.findings ?? []));

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-scrim" onClick={handleClose} />

      {/* Modal */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-editor-title"
        className="relative w-full max-w-4xl h-[85dvh] bg-surface border border-line rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-line shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Icon icon={Users} size="sm" className="shrink-0 text-fg-muted" />
            {create && !createdName ? (
              <span id="agent-editor-title" className="text-note font-semibold text-fg">New agent</span>
            ) : (
              <>
                <span id="agent-editor-title" className="font-mono text-note font-semibold text-fg truncate" title={title}>{title}</span>
                <span className="font-mono text-cap text-fg-muted">/agent.md</span>
              </>
            )}
            {readOnly && (
              <span className="text-cap text-fg-muted shrink-0">
                Read-only - external{agent?.source ? ` (${agent.source})` : ''}
              </span>
            )}
            {draft.dirty && !readOnly && <span className="w-2 h-2 rounded-full bg-warn shrink-0" title="Unsaved changes" />}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {saved && (
              <span role="status" className="inline-flex items-center gap-1 text-cap font-medium text-ok">
                <Icon icon={Check} size="xs" /> Saved
              </span>
            )}
            {!readOnly && (
              <Button
                variant={canSave ? 'primary' : 'secondary'}
                size="sm"
                icon={Save}
                onClick={handleSave}
                disabled={!canSave}
                loading={saveMutation.isPending}
              >
                {saveMutation.isPending ? 'Saving...' : create && !createdName ? 'Create' : 'Save'}
              </Button>
            )}
            <IconButton icon={X} label="Close" onClick={handleClose} />
          </div>
        </div>

        {saveError && (
          <div role="alert" className="mx-4 mt-3 flex items-center gap-2 px-3 py-2 rounded-lg text-body font-medium shrink-0 border text-err border-err/30">
            <Icon icon={AlertTriangle} size="sm" />
            {saveError}
          </div>
        )}
        <FindingsList findings={shownFindings} />

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-hidden p-4">
          {!create && isLoading && (
            <div className="h-full flex items-center justify-center text-body text-fg-2">
              Loading...
            </div>
          )}

          {!create && fetchError && (
            <div className="h-full flex items-center justify-center text-body text-err">
              Failed to load agent
            </div>
          )}

          {(create || (!isLoading && !fetchError && agent)) && (
            <div className="h-full flex flex-col gap-3">
              {create && !createdName && (
                <Field
                  label="Agent name"
                  help="Letters, digits, . _ - (this becomes the pack folder name)"
                  error={newName !== '' && !nameOk ? 'Use only letters, digits, . _ -' : undefined}
                >
                  <Input
                    type="text"
                    value={newName}
                    onChange={e => setNewName(e.target.value)}
                    placeholder="legal-reviewer"
                  />
                </Field>
              )}
              {!create && <RemoteChangedNotice draft={draft} what="This agent" />}
              <div role="tablist" aria-label="Agent file view" className="flex gap-1 shrink-0">
                {(['text', 'settings'] as const).map(v => (
                  <Button
                    key={v}
                    role="tab"
                    aria-selected={view === v}
                    variant={view === v ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={() => setView(v)}
                  >
                    {v === 'text' ? 'Text' : 'Settings'}
                  </Button>
                ))}
              </div>
              {view === 'settings' ? (
                <div className="flex-1 min-h-0">
                  <AgentSettingsForm text={content} onChange={draft.setValue} readOnly={readOnly} />
                </div>
              ) : (
                <Textarea
                  aria-label="Agent file"
                  spellCheck={false}
                  value={content}
                  onChange={e => draft.setValue(e.target.value)}
                  readOnly={readOnly}
                  className="flex-1 min-h-0 resize-none font-mono text-cap"
                />
              )}
            </div>
          )}
        </div>

        {/* Status bar */}
        <div className="h-6 border-t border-line flex items-center justify-between px-3 text-cap text-fg-muted bg-surface-2 shrink-0">
          <span>agent.md</span>
          {!readOnly && <span>Ctrl+S to save</span>}
        </div>
      </div>
    </div>,
    document.body
  );
}
