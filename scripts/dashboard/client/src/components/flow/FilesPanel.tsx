import { useState } from 'react';
import { FilePlus, RefreshCw, Save } from 'lucide-react';

import { ErrorNote, Loading, Note, Warning } from './PanelParts';
import { BUTTON, INPUT, PRIMARY_BUTTON } from './shared';
import { useAutomationFiles, useAutomationFileText, useCreateAutomationFile, useSaveAutomationFile } from '../../hooks/useAutomations';
import { newFilePath, newFileProblem } from '../../lib/automation-file-name';
import { StaleFileError } from '../../lib/api/automations.around';
import type { AutomationFileEntry } from '../../lib/types';

/**
 * FILES -- the prose and tables an automation's nodes read: `rules/`,
 * `templates/`, `data/`.
 *
 * THE SAVE IS ONLY EVER OVER THE VERSION THE EDIT STARTED FROM. The draft keeps
 * the mtime the file was read at (the code editor's rule, `NodeView`), and the
 * save sends that, never the freshest mtime the folder listing has: the listing
 * refetches on focus, so it moves when the file is edited elsewhere while the
 * draft keeps the old text, and sending the fresh one would pass the check and
 * silently overwrite the other edit. `saveAutomationFile` re-reads the listing
 * and refuses on a difference; the banner says so earlier, before the click.
 */

const FILE_DIRS = ['rules', 'templates', 'data'] as const;
type Dir = (typeof FILE_DIRS)[number];

/** Larger than this is not opened in a textarea. */
const MAX_EDIT_BYTES = 512 * 1024;

interface Draft {
  text: string;
  /** The mtime the file was read at -- what a save is judged against. */
  baseMtimeMs: number;
}

export default function FilesPanel({ name }: { name: string }) {
  const [dir, setDir] = useState<Dir>('rules');
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The "New file" name box: null when closed. */
  const [newName, setNewName] = useState<string | null>(null);

  const list = useAutomationFiles(name, dir);
  const entry: AutomationFileEntry | undefined = list.data?.find((f) => f.path === openPath);
  const tooLarge = entry !== undefined && (entry.size ?? 0) > MAX_EDIT_BYTES;
  const file = useAutomationFileText(name, tooLarge ? null : openPath);
  const save = useSaveAutomationFile();
  const create = useCreateAutomationFile();
  const loaded = file.data;

  const dirty = draft !== null && loaded !== undefined && draft.text !== loaded.content;
  const listedMtime = entry?.mtimeMs;
  const stale = dirty && draft !== null && listedMtime !== undefined && listedMtime !== draft.baseMtimeMs;
  const refused = save.error instanceof StaleFileError;

  const newPath = newName === null ? null : newFilePath(dir, newName);
  const newProblem = newName === null
    ? null
    : newFileProblem(newName, dir)
      ?? (list.data?.some((f) => f.path.toLowerCase() === (newPath as string).toLowerCase()) ? `${newPath} already exists.` : null);

  /** Unsaved text is never thrown away without asking. */
  function confirmDiscard(): boolean {
    return !dirty || window.confirm('Discard your unsaved changes to this file?');
  }

  function openFile(path: string) {
    if (path === openPath || !confirmDiscard()) return;
    save.reset();
    setDraft(null);
    setOpenPath(path);
  }

  function chooseDir(next: Dir) {
    if (next === dir || !confirmDiscard()) return;
    save.reset();
    create.reset();
    setDraft(null);
    setOpenPath(null);
    setNewName(null);
    setDir(next);
  }

  function reload() {
    save.reset();
    setDraft(null);
    void list.refetch();
    void file.refetch();
  }

  function submitNew() {
    if (newPath === null || newProblem !== null || !confirmDiscard()) return;
    create.mutate(
      { name, path: newPath },
      {
        onSuccess: ({ path }) => {
          save.reset();
          setDraft(null);
          setOpenPath(path);
          setNewName(null);
        },
      },
    );
  }

  function submit() {
    if (!draft || !openPath) return;
    save.mutate(
      { name, path: openPath, content: draft.text, baseMtimeMs: draft.baseMtimeMs },
      { onSuccess: () => setDraft(null) },
    );
  }

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-[260px] shrink-0 flex-col border-r border-line p-2">
        <div role="tablist" aria-label="folder" className="mb-2 flex gap-1">
          {FILE_DIRS.map((d) => (
            <button
              key={d}
              type="button"
              role="tab"
              aria-selected={dir === d}
              onClick={() => chooseDir(d)}
              className={`relative rounded-[5px] border px-2 py-0.5 text-mini before:absolute before:-inset-px before:content-[''] fine:min-h-6 coarse:min-h-11 coarse:px-3 ${
                dir === d ? 'border-line-strong bg-surface-2 text-fg' : 'border-line text-fg-muted hover:text-fg-2'
              }`}
            >
              {d}/
            </button>
          ))}
        </div>
        <div className="mb-2">
          {newName === null ? (
            <button type="button" onClick={() => { create.reset(); setNewName(''); }} className={BUTTON}>
              <FilePlus className="h-3 w-3" />New file
            </button>
          ) : (
            <div className="space-y-1">
              <label className="block text-mini text-fg-muted" htmlFor="new-file-name">New file in {dir}/</label>
              <input
                id="new-file-name"
                aria-label="new file name"
                placeholder="voice.md"
                className={`${INPUT} w-full`}
                value={newName}
                onChange={(e) => { create.reset(); setNewName(e.target.value); }}
                onKeyDown={(e) => { if (e.key === 'Enter') submitNew(); if (e.key === 'Escape') setNewName(null); }}
                autoFocus
              />
              <div className="flex items-center gap-1">
                <button type="button" onClick={submitNew} disabled={newProblem !== null || create.isPending} className={PRIMARY_BUTTON}>
                  {create.isPending ? 'Creating...' : 'Create'}
                </button>
                <button type="button" onClick={() => setNewName(null)} className={BUTTON}>Cancel</button>
              </div>
              {newName.trim() !== '' && newProblem && <p className="text-micro text-err">{newProblem}</p>}
              {create.error && <ErrorNote error={create.error} what="Could not create" />}
            </div>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {list.isLoading ? <Loading what="files" /> : list.error ? <ErrorNote error={list.error} what="Could not list the files" /> : list.data && list.data.length === 0 ? (
            <p className="p-2 text-mini text-fg-muted">No files in {dir}/ yet.</p>
          ) : (
            <ul className="space-y-0.5">
              {list.data?.map((f) => (
                <li key={f.path}>
                  <button
                    type="button"
                    onClick={() => openFile(f.path)}
                    className={`w-full truncate rounded-md px-2 py-1 text-left font-mono text-mini ${
                      f.path === openPath ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:bg-[var(--surface-wash)]'
                    }`}
                    title={f.path}
                  >
                    {f.path}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
        {!openPath ? (
          <Note>Pick a file to read or edit it. Nodes reach these files with <span className="font-mono">{'{{ file "rules/name.md" }}'}</span>.</Note>
        ) : tooLarge ? (
          <Note>{openPath} is larger than {MAX_EDIT_BYTES / 1024} KB, so it is not opened here. Edit it in your own editor.</Note>
        ) : file.isLoading ? (
          <Loading what={openPath} />
        ) : file.error ? (
          <ErrorNote error={file.error} what={`Could not read ${openPath}`} />
        ) : loaded ? (
          <>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-mini text-fg">{openPath}{dirty ? ' (unsaved)' : ''}</span>
              <button type="button" onClick={reload} className={BUTTON} aria-label="reload the file from disk">
                <RefreshCw className="h-3 w-3" />Reload
              </button>
              <button type="button" onClick={submit} disabled={!dirty || stale || save.isPending} className={PRIMARY_BUTTON}>
                <Save className="h-3 w-3" />{save.isPending ? 'Saving...' : 'Save'}
              </button>
            </div>

            {(stale || refused) && (
              <Warning>
                {openPath} changed on disk since you opened it. Saving is refused so that change is not overwritten. Reload to see it;
                that discards your edit.
              </Warning>
            )}
            {save.error && !refused && <ErrorNote error={save.error} what="Could not save" />}

            <textarea
              aria-label="file text"
              spellCheck={false}
              className="min-h-0 flex-1 resize-none rounded-md border border-line bg-surface-2 p-2 font-mono text-mini text-fg outline-none focus:border-[var(--border-focus)]"
              value={draft?.text ?? loaded.content}
              onChange={(e) => setDraft({ text: e.target.value, baseMtimeMs: draft?.baseMtimeMs ?? loaded.mtimeMs })}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
