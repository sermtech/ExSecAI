import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import {
  getDeskShortcuts, putDeskShortcuts,
  type DeskShortcutRowInput, type DeskShortcutsDoc, type DeskShortcutsInfo,
} from '../../lib/api/voice';
import { fetchWorkspaces } from '../../lib/api/workspaces';
import {
  CheckboxField, Field, Hint, SectionHeading,
} from './settingsControls';
import ChordPicker from './ChordPicker';
import { Input, Select } from '../ui/Field';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

/**
 * Desk shortcuts: press a chord anywhere in Windows and a terminal opens in a
 * folder running an agent (docs/plans/2026-10-16-desk-terminal-shortcuts.md).
 *
 * The card edits a LOCAL copy of the document and PUTs all of it on Save (the
 * server replaces the whole file and assigns ids to new rows). A refusal comes
 * back as a 400 whose reason is shown beside Save. The agent list and the key
 * table come from the server's GET, never a client copy.
 *
 * It is the one block of the Voice panel with an explicit Save (a half-typed
 * row would be refused by the server), so it reports when it holds an unsaved
 * edit (`onDirtyChange`): the panel asks before Done or another group drops it,
 * and the Settings page before navigating away (SET-03).
 */

interface EditRow extends DeskShortcutRowInput {
  /** React key; stable across edits, unrelated to the server id. */
  uid: number;
}

interface EditDoc { enabled: boolean; rows: EditRow[] }

const WORKSPACE_LIST_ID = 'desk-shortcuts-workspace-dirs';

export interface DeskShortcutsSettingsProps {
  /** Fetching happens only while the panel is open. */
  isOpen: boolean;
  /** True while an edit is unsaved; false again on save or unmount. */
  onDirtyChange?: (dirty: boolean) => void;
}

export default function DeskShortcutsSettings({ isOpen, onDirtyChange }: DeskShortcutsSettingsProps) {
  const qc = useQueryClient();
  const nextUid = useRef(1);
  const [edit, setEdit] = useState<EditDoc | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const dirty = edit !== null;
  const dirtyCallback = useRef(onDirtyChange);
  useEffect(() => { dirtyCallback.current = onDirtyChange; });
  useEffect(() => { dirtyCallback.current?.(dirty); }, [dirty]);
  useEffect(() => () => dirtyCallback.current?.(false), []);

  const { data: info } = useQuery({
    queryKey: ['desk-shortcuts'],
    queryFn: getDeskShortcuts,
    enabled: isOpen,
  });

  // Suggestions only: a typed path is always allowed.
  const { data: workspaces } = useQuery({
    queryKey: ['workspaces'],
    queryFn: fetchWorkspaces,
    enabled: isOpen,
    staleTime: 5000,
  });

  const save = useMutation({
    mutationFn: (doc: DeskShortcutsDoc) => putDeskShortcuts(doc),
    onSuccess: (data: DeskShortcutsInfo) => {
      qc.setQueryData(['desk-shortcuts'], data);
      setEdit(null);
    },
  });

  if (!info) {
    return (
      <>
        <SectionHeading>Desk shortcuts (chord opens a terminal)</SectionHeading>
        <Hint>Loading...</Hint>
      </>
    );
  }

  // Server rows get negative uids; rows added here get positive ones.
  const base: EditDoc = {
    enabled: info.enabled,
    rows: info.rows.map((r, i) => ({ ...r, uid: -(i + 1) })),
  };
  const doc = edit ?? base;

  const mutate = (fn: (d: EditDoc) => EditDoc) => {
    setSaveError(null);
    setEdit(fn(doc));
  };
  const patchRow = (uid: number, patch: Partial<DeskShortcutRowInput>) =>
    mutate((d) => ({ ...d, rows: d.rows.map((r) => (r.uid === uid ? { ...r, ...patch } : r)) }));

  const addRow = () => {
    // The first key allowed alone that nothing uses yet -- the very first one
    // is numpad *, the dictation default, which would start the row "taken".
    const used = new Set([info.dictationHotkey, ...doc.rows.map((r) => r.chord)]);
    const chord = info.keys.find((k) => k.bareSafe && !used.has(k.name))?.name ?? info.keys[0]?.name ?? '';
    mutate((d) => ({
      ...d,
      rows: [...d.rows, {
        uid: nextUid.current++, label: '', path: '', agent: info.agents[0] ?? '', chord,
      }],
    }));
  };
  const removeRow = (uid: number) =>
    mutate((d) => ({ ...d, rows: d.rows.filter((r) => r.uid !== uid) }));

  const onSave = () => {
    setSaveError(null);
    save.mutate(
      {
        enabled: doc.enabled,
        rows: doc.rows.map(({ uid: _uid, ...row }) => row),
      },
      { onError: (err) => setSaveError((err as Error).message || 'Save failed') },
    );
  };

  const takenReason = (row: EditRow): string | null => {
    if (info.dictationHotkey && row.chord === info.dictationHotkey) {
      return `${row.chord} is already used by desk dictation.`;
    }
    if (doc.rows.some((o) => o.uid !== row.uid && o.chord === row.chord)) {
      return `${row.chord} is used by another shortcut.`;
    }
    return null;
  };

  const dirs = [...new Set((workspaces ?? []).map((w) => w.directory).filter(Boolean))];
  const status = info.status;

  // A wrapper, not a fragment: the labels sat on the control above (SET-17).
  return (
    <div className="space-y-3">
      <SectionHeading>Desk shortcuts (chord opens a terminal)</SectionHeading>
      <Hint>
        Runs on the PC this dashboard server runs on (the desk). Press the chord in any Windows app
        to open a terminal in the folder, running the agent.
      </Hint>

      <CheckboxField
        label="Enable desk shortcuts"
        checked={doc.enabled}
        onChange={(v) => mutate((d) => ({ ...d, enabled: v }))}
      />

      {info.problems.length > 0 && (
        <div role="alert">
          {info.problems.map((p) => <Hint key={p} bad>{p}</Hint>)}
        </div>
      )}

      <datalist id={WORKSPACE_LIST_ID}>
        {dirs.map((d) => <option key={d} value={d} />)}
      </datalist>

      <div className="space-y-4">
        {doc.rows.map((row, i) => {
          const taken = takenReason(row);
          const n = i + 1;
          return (
            <div
              key={row.uid}
              role="group"
              aria-label={`Shortcut ${n}`}
              className="space-y-2 rounded border border-line p-3"
            >
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 space-y-2">
                  <Field label="Label">
                    <Input
                      type="text"
                      aria-label={`Label ${n}`}
                      value={row.label}
                      onChange={(e) => patchRow(row.uid, { label: e.target.value })}
                    />
                  </Field>
                  <Field label="Folder">
                    <Input
                      type="text"
                      aria-label={`Path ${n}`}
                      list={WORKSPACE_LIST_ID}
                      value={row.path}
                      onChange={(e) => patchRow(row.uid, { path: e.target.value })}
                    />
                  </Field>
                  <Field label="Agent">
                    <Select
                      aria-label={`Agent ${n}`}
                      value={row.agent}
                      onChange={(e) => patchRow(row.uid, { agent: e.target.value })}
                    >
                      {!info.agents.includes(row.agent) && <option value={row.agent}>{row.agent}</option>}
                      {info.agents.map((a) => <option key={a} value={a}>{a}</option>)}
                    </Select>
                    {row.agent === 'claude' && <Hint>starts with --dangerously-skip-permissions</Hint>}
                  </Field>
                  <Field label="Chord">
                    <ChordPicker
                      value={row.chord}
                      keys={info.keys}
                      keyLabel={`Chord key ${n}`}
                      onChange={(chord) => patchRow(row.uid, { chord })}
                    />
                    {taken && <Hint bad>{taken}</Hint>}
                  </Field>
                </div>
                <IconButton
                  icon={Trash2}
                  label={`Remove shortcut ${n}`}
                  onClick={() => removeRow(row.uid)}
                  className="shrink-0"
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" icon={Plus} onClick={addRow}>
          Add shortcut
        </Button>
        <Button size="sm" onClick={onSave} disabled={!dirty || save.isPending}>
          Save
        </Button>
        {dirty && <span className="text-micro text-fg-2">Unsaved changes</span>}
      </div>
      {saveError && <Hint bad>{saveError}</Hint>}

      <div className="text-micro text-[var(--text-tertiary)]">
        Status: <span className="text-fg-2">{status.detail || status.state}</span>
      </div>
    </div>
  );
}
