import { lazy, Suspense, useCallback, useEffect, useRef } from 'react';
import { X, Save, Undo2, Redo2, FolderOpen, Download } from 'lucide-react';
import ConflictBanner from '../ConflictBanner';
import FavoriteStar from '../FavoriteStar';
import { useSaveFile, useFileContent, readSaveConflict } from '../../hooks/useFileContent';
import { projectFileDownloadUrl, projectFileRawUrl } from '../../lib/api/content';
import { workspaceFileDownloadUrl, workspaceFileRawUrl } from '../../lib/api/workspaces';
import { isEditableKind } from '../../lib/file-types';
import MarkdownFileEditor from './MarkdownFileEditor';
import FileViewer from './FileViewer';
import type { OpenFile, EditorActions } from '../../lib/types';

const MonacoEditor = lazy(() => import('./MonacoEditor'));

interface FileViewerPanelProps {
  openFiles: OpenFile[];
  activeFile: OpenFile | null;
  activeFilePath: string | null;
  closeFile: (path: string) => void;
  updateFile: (path: string, updates: Partial<OpenFile>) => void;
  setActiveFile: (path: string) => void;
  /** When set, reads/saves/downloads go to this workspace instead of the project root. */
  workspaceId?: string;
  /** Extra controls for the right of the tab bar (the IDE puts split there). */
  actions?: React.ReactNode;
}

export default function FileViewerPanel({
  openFiles,
  activeFile,
  closeFile,
  updateFile,
  setActiveFile,
  workspaceId,
  actions,
}: FileViewerPanelProps) {
  const saveMutation = useSaveFile(workspaceId);
  const autoSaveTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const editorActionsRef = useRef<EditorActions | null>(null);
  // The debounced save fires long after the render that scheduled it, so it
  // reads the tabs through a ref rather than closing over a stale array. It
  // cannot capture baseModified when the timer is SET either: an earlier
  // auto-save may land first and move it, and the next save must use the new
  // one or the server refuses a write that is perfectly in step.
  const openFilesRef = useRef(openFiles);
  useEffect(() => { openFilesRef.current = openFiles; });

  /**
   * Establish the save baseline when a file first loads. The editors already
   * run this query, so React Query serves it from the same cache entry and it
   * costs no extra request.
   *
   * ONLY when the buffer has no baseline yet. A refetch after an EXTERNAL
   * change also carries a new mtime, and adopting that would quietly re-arm
   * the save that the condition exists to refuse.
   */
  const { data: activeContent, error: activeError } = useFileContent(activeFile?.path ?? null, workspaceId);
  useEffect(() => {
    if (!activeFile || activeFile.baseModified || !activeContent?.modified) return;
    updateFile(activeFile.path, { baseModified: activeContent.modified });
  }, [activeFile, activeContent?.modified, updateFile]);

  /**
   * One save path for both the debounced auto-save and the toolbar button.
   *
   * The write is CONDITIONAL on the file not having moved since this buffer
   * was last in step with disk. It auto-saves two seconds after you stop
   * typing, so without the condition a file an agent wrote to while you had it
   * open was destroyed with no action from you and nothing shown.
   *
   * `isDirty` is cleared only once the write has actually landed. Clearing it
   * optimistically is what let a refused save look like a successful one.
   */
  const save = useCallback((filePath: string, content: string) => {
    const file = openFilesRef.current.find(f => f.path === filePath);
    saveMutation.mutate(
      { path: filePath, content, expectedModified: file?.baseModified },
      {
        onSuccess: (result) => {
          updateFile(filePath, {
            isDirty: false,
            savedContent: content,
            baseModified: result?.modified,
            conflict: undefined,
          });
        },
        onError: (err) => {
          const conflict = readSaveConflict(err);
          // A refusal keeps the draft dirty on purpose: it is unsaved, and
          // saying otherwise is how the work goes missing quietly.
          if (conflict) updateFile(filePath, { conflict });
        },
      },
    );
  }, [saveMutation, updateFile]);

  const handleContentChange = useCallback((filePath: string, content: string) => {
    updateFile(filePath, { content, isDirty: true });

    // Debounced auto-save
    const existing = autoSaveTimers.current.get(filePath);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      autoSaveTimers.current.delete(filePath);
      save(filePath, content);
    }, 2000);
    autoSaveTimers.current.set(filePath, timer);
  }, [updateFile, save]);

  const handleManualSave = useCallback((filePath: string, content: string) => {
    // Cancel any pending auto-save
    const existing = autoSaveTimers.current.get(filePath);
    if (existing) clearTimeout(existing);
    autoSaveTimers.current.delete(filePath);
    save(filePath, content);
  }, [save]);

  const handleCloseTab = useCallback((e: React.MouseEvent, filePath: string) => {
    e.stopPropagation();
    // Cancel any pending auto-save
    const existing = autoSaveTimers.current.get(filePath);
    if (existing) clearTimeout(existing);
    autoSaveTimers.current.delete(filePath);
    closeFile(filePath);
  }, [closeFile]);

  const handleToolbarSave = useCallback(() => {
    if (!activeFile || activeFile.content === undefined) return;
    handleManualSave(activeFile.path, activeFile.content);
  }, [activeFile, handleManualSave]);

  const handleUndo = useCallback(() => {
    editorActionsRef.current?.undo();
  }, []);

  const handleRedo = useCallback(() => {
    editorActionsRef.current?.redo();
  }, []);

  // The kind is the SERVER's answer for this file, so a JPG never reaches an
  // editor and an unknown extension is whatever the server's sniff said.
  const activeKind = activeFile ? activeContent?.fileType : undefined;
  const isEditable = activeKind !== undefined && isEditableKind(activeKind);
  const activeDownloadUrl = activeFile
    ? (workspaceId
      ? workspaceFileDownloadUrl(workspaceId, activeFile.path)
      : projectFileDownloadUrl(activeFile.path))
    : null;
  const activeRawUrl = activeFile
    ? (workspaceId ? workspaceFileRawUrl(workspaceId, activeFile.path) : projectFileRawUrl(activeFile.path))
    : null;

  return (
    <div className="h-full flex flex-col bg-bg">
      {/* Tab Bar */}
      {openFiles.length > 0 && (
        <div className="h-9 border-b border-line flex items-center overflow-x-auto shrink-0 bg-surface">
          {openFiles.map(file => (
            <div
              key={file.path}
              className={`
                h-full flex items-center gap-2 px-3 border-r border-line cursor-pointer
                hover:bg-surface-2 transition-colors shrink-0 text-cap
                ${activeFile?.path === file.path ? 'bg-bg text-fg' : 'text-fg-2'}
              `}
              onClick={() => setActiveFile(file.path)}
              title={file.path}
            >
              <span className={file.isDirty ? 'text-warn' : ''}>
                {file.name}
              </span>
              {file.isDirty && (
                <span className="w-1.5 h-1.5 rounded-full bg-warn shrink-0" />
              )}
              <button
                onClick={(e) => handleCloseTab(e, file.path)}
                className="active:opacity-70 hover:bg-surface-2 rounded p-0.5 ml-1 opacity-60 hover:opacity-100 transition-opacity"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}

          {/* Toolbar buttons - right-aligned in tab bar */}
          <div className="ml-auto flex items-center gap-0.5 px-2 shrink-0">
            {activeFile && (
              <>
              <FavoriteStar type="file" ref_={activeFile.path} label={activeFile.name} />
              <a
                href={activeDownloadUrl || undefined}
                download
                className="p-1.5 text-fg-muted hover:text-fg hover:bg-surface-2 rounded-md transition-colors"
                title="Download"
                aria-label="Download active file"
              >
                <Download className="w-3.5 h-3.5" />
              </a>
              {isEditable && (
                <>
                  <button
                    onClick={handleUndo}
                    className="active:opacity-70 p-1.5 text-fg-muted hover:text-fg hover:bg-surface-2 rounded-md transition-colors"
                    title="Undo (Ctrl+Z)"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={handleRedo}
                    className="active:opacity-70 p-1.5 text-fg-muted hover:text-fg hover:bg-surface-2 rounded-md transition-colors"
                    title="Redo (Ctrl+Y)"
                  >
                    <Redo2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={handleToolbarSave}
                    disabled={!activeFile?.isDirty}
                    className="active:opacity-70 p-1.5 text-fg-muted hover:text-fg hover:bg-surface-2 rounded-md transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                    title="Save (Ctrl+S)"
                  >
                    <Save className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              </>
            )}
            {actions}
          </div>
        </div>
      )}

      {/* A save was refused because the file moved underneath it. The draft is
          untouched and still dirty; the user picks. */}
      {activeFile?.conflict && (
        <ConflictBanner
          className="shrink-0 border-b"
          message="Not saved -- something else changed this file while you were editing. Your edits are still here."
          takeTheirs={{
            label: 'Discard mine, load theirs',
            onClick: () => {
              const { content, modified } = activeFile.conflict!;
              updateFile(activeFile.path, {
                content, savedContent: content, baseModified: modified,
                isDirty: false, conflict: undefined,
              });
            },
          }}
          keepMine={{
            label: 'Keep mine, overwrite',
            // Take their version as the new base, so the next save overwrites
            // it deliberately instead of being refused again.
            onClick: () => updateFile(activeFile.path, {
              baseModified: activeFile.conflict!.modified, conflict: undefined,
            }),
          }}
        />
      )}

      {/* Content Area */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {!activeFile && (
          <div className="flex flex-col items-center justify-center h-full gap-3 text-center">
            <FolderOpen className="w-10 h-10 text-fg-muted" />
            <p className="text-fg-2 text-body">Select a file from the explorer</p>
            <p className="text-fg-muted text-mini">or drag a file here to open it</p>
          </div>
        )}

        {activeFile && activeError && (
          <div className="h-full flex items-center justify-center px-6 text-center text-body text-err">
            Could not open {activeFile.name}: {activeError.message}
          </div>
        )}

        {activeFile && !activeError && !activeKind && <LoadingFallback />}

        {activeFile && activeKind && activeRawUrl && activeDownloadUrl && (
          <FileViewer
            key={activeFile.path}
            path={activeFile.path}
            kind={activeKind}
            rawUrl={activeRawUrl}
            downloadUrl={activeDownloadUrl}
            size={activeContent?.size}
            renderEditable={(kind) => (kind === 'text' ? (
              <Suspense fallback={<LoadingFallback />}>
                <MonacoEditor
                  file={activeFile}
                  onContentChange={(content) => handleContentChange(activeFile.path, content)}
                  onSave={(content) => handleManualSave(activeFile.path, content)}
                  actionsRef={editorActionsRef}
                  workspaceId={workspaceId}
                />
              </Suspense>
            ) : (
              <MarkdownFileEditor
                file={activeFile}
                onContentChange={(content) => handleContentChange(activeFile.path, content)}
                onSave={(content) => handleManualSave(activeFile.path, content)}
                actionsRef={editorActionsRef}
                workspaceId={workspaceId}
              />
            ))}
          />
        )}
      </div>

      {/* Status Bar */}
      {activeFile && (
        <div className="h-6 border-t border-line flex items-center justify-between px-3 text-mini text-fg-muted bg-surface shrink-0">
          <span className="truncate font-mono">{activeFile.path}</span>
          <div className="flex items-center gap-3">
            {isEditable && saveMutation.isPending && <span>Saving...</span>}
            {isEditable && activeFile.isDirty && !saveMutation.isPending && <span>Modified</span>}
            {isEditable && !activeFile.isDirty && !saveMutation.isPending && <span>Saved</span>}
          </div>
        </div>
      )}
    </div>
  );
}

function LoadingFallback() {
  return (
    <div className="h-full flex items-center justify-center text-fg-muted text-body">
      Loading...
    </div>
  );
}
