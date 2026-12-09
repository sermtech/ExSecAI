import { useState, useEffect, useCallback, useRef } from 'react';
import { X, Save, Loader2, ExternalLink, Download } from 'lucide-react';
import { useFocusTrap } from '../../../hooks/useFocusTrap';
import FileViewer from '../../files/FileViewer';
import {
  fetchWorkspaceFileContent, saveWorkspaceFileContent, workspaceFileDownloadUrl, workspaceFileRawUrl,
} from '../../../lib/api';
import { ApiError } from '../../../lib/api/base';
import { openInEditor } from '../../../lib/api/threads';
import { isEditableKind, textOf } from '../../../lib/file-types';
import type { FileContent } from '../../../lib/types';
import { useToast } from '../../../hooks/useToast';

/**
 * Modal file viewer/editor for the chat side pane and the workspace explorer
 * (WorkspaceExplorer, shared by the Agent and Terminal surfaces).
 * Renders through the one FileViewer by the SERVER's kind: text and markdown
 * are edited, an image/pdf/video/audio plays from the raw URL, anything else is
 * the file card. Saves are conditional on the mtime the file was read at, and
 * call onSaved so the Changes panel can refresh its diff.
 */

interface AgentFileEditorModalProps {
  workspaceId: string;
  filePath: string;
  onClose: () => void;
  onSaved?: () => void;
}

export default function AgentFileEditorModal({ workspaceId, filePath, onClose, onSaved }: AgentFileEditorModalProps) {
  const { showToast } = useToast();
  const [file, setFile] = useState<FileContent | null>(null);
  const [content, setContent] = useState('');
  const [original, setOriginal] = useState('');
  // The mtime this buffer is in step with; a save is refused if disk moved.
  const [baseModified, setBaseModified] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    fetchWorkspaceFileContent(workspaceId, filePath)
      .then((res) => {
        if (cancelled) return;
        const text = textOf(res) ?? '';
        setFile(res);
        setContent(text);
        setOriginal(text);
        setBaseModified(res.modified);
      })
      .catch((err: Error) => {
        if (!cancelled) setLoadError(err.message || 'Could not open file (binary or unreadable)');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [workspaceId, filePath]);

  const editable = file !== null && isEditableKind(file.fileType);
  const dirty = editable && content !== original;

  const handleSave = useCallback(async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      const res = await saveWorkspaceFileContent(workspaceId, filePath, content, baseModified);
      setOriginal(content);
      setBaseModified(res.modified);
      showToast('success', `Saved ${filePath}`);
      onSaved?.();
    } catch (err) {
      showToast('error', err instanceof ApiError && err.status === 409
        ? `Not saved: ${filePath} changed on disk since you opened it. Your edit is still here.`
        : `Save failed: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }, [dirty, saving, workspaceId, filePath, content, baseModified, showToast, onSaved]);

  const handleOpenExternal = useCallback(() => {
    openInEditor(workspaceId, { path: filePath, base: 'workspace' })
      .catch((err: Error) => showToast('error', `Open in editor failed: ${err.message}`));
  }, [workspaceId, filePath, showToast]);

  useFocusTrap(dialogRef);

  // Esc closes (when not mid-edit shortcuts). Ctrl+S save is wired in the editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-2 sm:p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${editable ? 'Editing' : 'Viewing'} ${filePath}`}
        className="w-full max-w-4xl h-[90dvh] sm:h-[80dvh] flex flex-col rounded-xl border border-line-strong bg-bg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 flex items-center gap-2 px-3 py-2 border-b border-line bg-surface">
          <span className="text-cap font-mono text-fg truncate flex-1" title={filePath}>{filePath}</span>
          {dirty && <span className="text-mini text-warn">unsaved</span>}
          <a
            href={workspaceFileDownloadUrl(workspaceId, filePath)}
            download
            title="Download file"
            aria-label="Download file"
            className="relative inline-flex items-center justify-center gap-1 h-7 min-w-7 px-2 rounded-md text-mini text-fg-2 border border-line hover:text-fg hover:bg-surface-2 transition-colors active:opacity-70 before:absolute before:content-[''] before:-inset-px coarse:min-h-11 coarse:min-w-11"
          >
            <Download className="w-3 h-3" />
          </a>
          <button
            type="button"
            onClick={handleOpenExternal}
            title="Open in external editor"
            aria-label="Open in external editor"
            className="relative inline-flex items-center justify-center gap-1 h-7 min-w-7 px-2 rounded-md text-mini text-fg-2 border border-line hover:text-fg hover:bg-surface-2 transition-colors active:opacity-70 before:absolute before:content-[''] before:-inset-px coarse:min-h-11 coarse:min-w-11"
          >
            <ExternalLink className="w-3 h-3" />
          </button>
          {editable && (
            <button
              type="button"
              onClick={handleSave}
              disabled={!dirty || saving}
              className="relative inline-flex items-center gap-1 h-7 px-2.5 rounded-md text-mini font-semibold bg-accent text-on-accent hover:bg-[var(--accent-primary-hover)] transition-colors active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed before:absolute before:content-[''] before:-inset-px coarse:min-h-11"
            >
              {saving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
              Save
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Close editor"
            aria-label="Close editor"
            className="relative grid place-items-center w-7 h-7 rounded-md text-fg-muted hover:text-fg hover:bg-surface-2 transition-colors active:opacity-70 before:absolute before:content-[''] before:-inset-px coarse:min-h-11 coarse:min-w-11"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0">
          {loading ? (
            <div className="h-full flex items-center justify-center text-cap text-fg-muted">
              Loading...
            </div>
          ) : loadError ? (
            <div className="h-full flex items-center justify-center px-6 text-center text-cap text-err">
              {loadError}
            </div>
          ) : file && (
            <FileViewer
              path={filePath}
              kind={file.fileType}
              rawUrl={workspaceFileRawUrl(workspaceId, filePath)}
              downloadUrl={workspaceFileDownloadUrl(workspaceId, filePath)}
              size={file.size}
              text={{ content, onChange: setContent, onSave: handleSave }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
