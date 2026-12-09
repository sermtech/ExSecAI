import { useState, useEffect, useCallback, useRef, lazy, Suspense, createElement } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { X, Save, Trash2, Download, AlertTriangle, Pencil, Eye } from 'lucide-react';
import { ActivityCardStream } from '../logs/ActivityCardStream';
import FileViewer from './FileViewer';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { TOUCH_HIT } from '../ui/touch';
import { iconForKind, iconForName, isEditableKind, kindLabel, readFileContent, textOf } from '../../lib/file-types';
import type { FileContent } from '../../lib/types';

const SimpleMonacoEditor = lazy(() => import('./SimpleMonacoEditor'));

interface FilePreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  filePath: string;
  onDelete?: () => void;
  // URL builders - provide these to control how the modal fetches/saves/deletes
  /** The content route: JSON text, or metadata with no bytes for every other kind. */
  getContentUrl: (filePath: string) => string;
  /** The file's bytes inline (a content route's `?raw=1`): what media plays from. */
  getRawUrl: (filePath: string) => string;
  getDownloadUrl: (filePath: string) => string;
  getSaveUrl: (filePath: string) => string;
  getDeleteUrl: (filePath: string) => string;
  // Save strategy: method and payload builder
  saveMethod?: 'POST' | 'PUT';
  /**
   * `expectedModified` is the mtime the buffer was read at; send it so the
   * server refuses (409) a write over a file that moved since.
   */
  buildSavePayload?: (filePath: string, content: string, expectedModified: string) => object;
  /** Show only: no Edit, so nothing here can write (a chat show_ui FileCard). */
  readOnly?: boolean;
}

const LARGE_FILE_THRESHOLD = 1024 * 1024; // 1MB

export function FilePreviewModal({
  isOpen,
  onClose,
  filePath,
  onDelete,
  getContentUrl,
  getRawUrl,
  getDownloadUrl,
  getSaveUrl,
  getDeleteUrl,
  saveMethod = 'PUT',
  buildSavePayload,
  readOnly = false,
}: FilePreviewModalProps) {
  const [fileData, setFileData] = useState<FileContent | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [content, setContent] = useState<string>('');
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadLargeFile, setLoadLargeFile] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Every text file opens READ-ONLY with an explicit Edit (TASKS-26): a preview
  // opened to read used to be a live editor, one stray keystroke from a change.
  // One switch for HTML (preview vs source) and plain text / markdown alike.
  const [editing, setEditing] = useState(false);
  const surfaceRef = useRef<HTMLDivElement>(null);

  const handleContentChange = useCallback((newContent: string) => {
    setContent(newContent);
    setIsDirty(true);
  }, []);

  // Two text files this modal shows its own way. Both are plain text to the
  // server; what differs is how a run's output is PRESENTED, which the shared
  // FileViewer has no business knowing: an HTML page previews sandboxed, and a
  // JSONL trace renders as activity cards and is never edited.
  const isHtml = /\.(html?)$/i.test(filePath);
  const isJsonl = /\.jsonl$/i.test(filePath);

  const contentUrl = getContentUrl(filePath);
  const downloadUrl = getDownloadUrl(filePath);

  // Fetch the file. The SERVER says what kind it is -- no Content-Type sniff,
  // no guessing from the name.
  useEffect(() => {
    if (!isOpen) return;

    setLoading(true);
    setError(null);
    setSaveError(null);
    setFileData(null);
    setLoadLargeFile(false);
    setEditing(false);
    setIsDirty(false);

    let cancelled = false;
    fetch(contentUrl)
      .then(r => {
        if (!r.ok) throw new Error(`Failed to fetch file (${r.status})`);
        return r.json();
      })
      .then((json: unknown) => {
        if (cancelled) return;
        const data = readFileContent(json);
        setFileData(data);
        setContent(textOf(data) ?? '');
        setLoading(false);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setError(err.message);
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [isOpen, contentUrl]);

  const editable = fileData !== null && isEditableKind(fileData.fileType);
  const canSave = editable && !isJsonl && !readOnly;
  const showLargeFileWarning = editable && fileData.size > LARGE_FILE_THRESHOLD && !loadLargeFile;

  /*
   * The trap goes on the OUTER layer here rather than on the preview panel,
   * which is the one place in this pass where that is the right answer. The
   * delete confirmation is a SIBLING of the preview panel, not a descendant of
   * it, so a trap scoped to the panel would lock Tab out of the confirmation
   * the moment it opened. Both scrims are plain divs and cannot take focus, so
   * the trap's first stop is still the first real control in the panel.
   */
  useFocusTrap(surfaceRef, isOpen);

  // Close on Escape
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      // Escape peels one layer: the confirmation first, the preview underneath.
      if (e.key !== 'Escape') return;
      if (showDeleteConfirm) setShowDeleteConfirm(false);
      else onClose();
    };
    if (isOpen) {
      document.addEventListener('keydown', handleEsc);
      return () => document.removeEventListener('keydown', handleEsc);
    }
  }, [isOpen, onClose, showDeleteConfirm]);

  const handleSave = async () => {
    if (!fileData || !canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const payload = buildSavePayload
        ? buildSavePayload(filePath, content, fileData.modified)
        : { content, expectedModified: fileData.modified };
      const res = await fetch(getSaveUrl(filePath), {
        method: saveMethod,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status === 409) {
        // The buffer stays dirty and on screen: it is unsaved, and saying
        // otherwise is how an edit goes missing quietly.
        setSaveError('Not saved -- this file changed on disk since it was opened. Your edits are still here.');
        return;
      }
      if (!res.ok) throw new Error(`Failed to save (${res.status})`);
      const saved = await res.json() as { modified?: string };
      if (saved.modified) setFileData({ ...fileData, modified: saved.modified });
      setIsDirty(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save file');
    } finally {
      setSaving(false);
    }
  };
  const save = () => { void handleSave(); };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      const res = await fetch(getDeleteUrl(filePath), { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete');
      onDelete?.();
      onClose();
    } catch {
      setError('Failed to delete file');
    } finally {
      setDeleting(false);
      setShowDeleteConfirm(false);
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div ref={surfaceRef} className="fixed inset-0 z-max flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-scrim backdrop-blur-sm"
        onClick={() => !showDeleteConfirm && onClose()}
      />

      {/* Modal */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="file-preview-title"
        className="relative w-full max-w-4xl h-[80vh] [background:linear-gradient(var(--bg-tertiary),var(--bg-tertiary)),var(--bg-primary)] border border-line rounded-lg shadow-2xl flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-line shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {createElement(fileData ? iconForKind(fileData.fileType) : iconForName(filePath), { className: 'w-4 h-4' })}
            <span id="file-preview-title" className="text-note font-medium truncate">{filePath}</span>
            {fileData && (
              <span className="text-mini text-fg-muted shrink-0">
                ({(fileData.size / 1024).toFixed(1)} KB)
              </span>
            )}
            {isDirty && (
              <span className="w-2 h-2 rounded-full bg-warn shrink-0" />
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <a
              href={downloadUrl}
              download
              className={`${TOUCH_HIT} grid place-items-center p-1.5 rounded hover:bg-surface-2 text-fg-2 hover:text-fg transition-colors`}
              title="Download"
              aria-label="Download"
            >
              <Download className="w-4 h-4" />
            </a>
            {canSave && (
              <Button size="sm" variant="ghost" icon={editing ? Eye : Pencil} onClick={() => setEditing(!editing)}>
                {editing ? (isHtml ? 'Preview' : 'View') : 'Edit'}
              </Button>
            )}
            {/* The ONE Save (TASKS-15): the editors below get no onSave, so
                markdown draws no second Save of its own. Shown while editing,
                or while unsaved edits remain after switching back to View. */}
            {canSave && (editing || isDirty) && (
              <IconButton icon={Save} label="Save" size="sm" onClick={save} disabled={!isDirty || saving} />
            )}
            {!readOnly && <IconButton icon={Trash2} label="Delete" size="sm" onClick={() => setShowDeleteConfirm(true)} />}
            <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-hidden">
          {loading && (
            <div className="h-full flex items-center justify-center text-fg-muted">
              Loading...
            </div>
          )}

          {error && (
            <div className="h-full flex items-center justify-center text-err">
              {error}
            </div>
          )}

          {!error && showLargeFileWarning && (
            <div className="h-full flex flex-col items-center justify-center gap-4 text-center p-8">
              <AlertTriangle className="w-12 h-12 text-warn" />
              <div>
                <p className="text-fg-2 mb-2">
                  This file is large ({((fileData?.size || 0) / 1024 / 1024).toFixed(2)} MB)
                </p>
                <p className="text-fg-muted text-body">
                  Loading it may slow down your browser
                </p>
              </div>
              <Button variant="primary" size="lg" onClick={() => setLoadLargeFile(true)}>
                Load Anyway
              </Button>
            </div>
          )}

          {!loading && !error && !showLargeFileWarning && fileData && (
            <FileViewer
              path={filePath}
              kind={fileData.fileType}
              rawUrl={getRawUrl(filePath)}
              downloadUrl={downloadUrl}
              size={fileData.size}
              text={{ content, onChange: editing ? handleContentChange : undefined, modeKey: 'file-preview' }}
              renderEditable={(kind) => {
                if (kind !== 'text') return undefined;
                if (isJsonl) {
                  return (
                    <div className="h-full overflow-y-auto">
                      <ActivityCardStream taskName="" staticLines={content.split('\n')} isRunning={false} />
                    </div>
                  );
                }
                if (!isHtml) return undefined;
                // Both mounted, CSS visibility toggle, so the editor keeps its state.
                return (
                  <>
                    <div className={editing ? 'h-full hidden' : 'h-full'}>
                      <iframe
                        srcDoc={content}
                        sandbox="allow-same-origin"
                        className="w-full h-full border-0 bg-white"
                        title={filePath}
                      />
                    </div>
                    <div className={editing ? 'h-full' : 'h-full hidden'}>
                      <Suspense fallback={<div className="h-full flex items-center justify-center text-fg-muted">Loading editor...</div>}>
                        <SimpleMonacoEditor
                          content={content}
                          filePath={filePath}
                          onChange={handleContentChange}
                        />
                      </Suspense>
                    </div>
                  </>
                );
              }}
            />
          )}
        </div>

        {/* Status bar */}
        {fileData && (
          <div className="h-6 border-t border-line flex items-center justify-between gap-3 px-3 text-mini text-fg-muted bg-surface shrink-0">
            <span>{kindLabel(fileData.fileType)}</span>
            {saveError && <span className="text-err truncate">{saveError}</span>}
            <span>Modified: {new Date(fileData.modified).toLocaleString()}</span>
          </div>
        )}
      </div>

      {/* Delete Confirmation Dialog */}
      {showDeleteConfirm && (
        <div className="absolute inset-0 z-sticky flex items-center justify-center">
          <div className="absolute inset-0 bg-scrim" onClick={() => setShowDeleteConfirm(false)} />
          {/*
            alertdialog rather than dialog: this is a destructive confirmation,
            and the role is what makes a screen reader read the consequence out
            instead of waiting to be asked. It shares the surrounding trap --
            see the note beside useFocusTrap above for why there is only one.
          */}
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="file-delete-confirm-title"
            className="relative [background:linear-gradient(var(--bg-tertiary),var(--bg-tertiary)),var(--bg-primary)] border border-line rounded-lg shadow-2xl p-6 max-w-sm mx-4"
          >
            <h3 id="file-delete-confirm-title" className="text-note font-semibold mb-2">Delete File?</h3>
            <p className="text-body text-fg-2 mb-4">
              This will move <span className="font-mono text-fg">{filePath.split('/').pop()}</span> to trash.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShowDeleteConfirm(false)}>
                Cancel
              </Button>
              <Button variant="danger" onClick={handleDelete} disabled={deleting}>
                {deleting ? 'Deleting...' : 'Delete'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body
  );
}
