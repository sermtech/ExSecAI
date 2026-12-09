import { useState, useCallback, useRef, useEffect, useMemo, createElement, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, ArrowRight, ArrowUp, ChevronRight, RefreshCw, Eye, EyeOff,
  Folder, FolderOpen, Download, Home, Search, X,
} from 'lucide-react';
import { useFileTree, useFileSearch } from '../../hooks/useFileTree';
import { useFileContent } from '../../hooks/useFileContent';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useFileSort } from '../../hooks/useFileSort';
import { useFileUpload } from '../../hooks/useFileUpload';
import { triggerDownload } from '../../lib/api/base';
import { projectFileDownloadUrl, projectFileRawUrl, projectDirZipUrl } from '../../lib/api/content';
import { iconForName, textOf } from '../../lib/file-types';
import type { FileTreeNode, OpenFile } from '../../lib/types';
import {
  extOf, fileKind, formatSize, formatModified,
  sortNodes, nextTypeaheadIndex, type FileSort,
} from './file-utils';
import {
  columnsFromSelection, previewFileFromSelection, breadcrumbFromSelection,
  selectAtDepth, goUp, deepestDirPath, type ColumnSelection,
} from './column-nav';
import { resolveDropDir } from './drop-target';
import { useOsFileDrop } from './useOsFileDrop';
import { encodeFileDrag } from './dragPayload';
import { toggleSelection, extendSelection, type MultiSelection } from './multi-select';
import { useFileActions } from './useFileActions';
import { FileActionDialog } from './FileActionDialog';
import FileSortMenu from './FileSortMenu';
import UploadButton from './UploadButton';
import DropZone from './DropZone';
import FileViewer from './FileViewer';
import { fileRowActions, type FileRowAction } from './file-row-actions';
import { FileContextMenu, FileRowOverflow } from './FileRowActions';

/**
 * Gap between the individual downloads a "Download selected" of several files
 * fires. There is no multi-file endpoint (only the per-file download and the
 * per-DIRECTORY zip), so several files are several downloads; the stagger keeps
 * browsers from treating a burst as a popup flood.
 */
const MULTI_DOWNLOAD_STEP_MS = 200;

// 32px with a mouse, 44px on a finger; the square before: layer is the WebKit
// rounded hit-test fix (ui/AGENTS.md).
const ICON_BTN =
  "relative before:absolute before:content-[''] before:-inset-px " +
  'min-w-[32px] h-8 coarse:min-w-11 coarse:min-h-11 px-1.5 flex items-center justify-center rounded-md text-fg-muted ' +
  'hover:text-fg hover:bg-surface-2 transition-colors ' +
  'disabled:opacity-30 disabled:cursor-default disabled:hover:bg-transparent active:scale-[0.97]';

/** Build a column selection chain from a result path (intermediate segs are dirs). */
function selectionFromPath(p: string, leafType: 'file' | 'directory'): ColumnSelection {
  const segs = p.split('/').filter(Boolean);
  return segs.map((seg, i) => ({
    name: seg,
    path: segs.slice(0, i + 1).join('/'),
    type: i === segs.length - 1 ? leafType : 'directory',
  }));
}

interface ContextMenuState { x: number; y: number; node: FileTreeNode }

interface FilesColumnViewProps {
  onOpenInEditor: (file: OpenFile) => void;
  toolbarExtra?: ReactNode;
}

export default function FilesColumnView({ onOpenInEditor, toolbarExtra }: FilesColumnViewProps) {
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const viewportRef = useRef<HTMLDivElement>(null);

  const [selection, setSelection] = useState<ColumnSelection>([]);
  const [forwardStack, setForwardStack] = useState<ColumnSelection[]>([]);
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem('fileTree.showHidden') === 'true');
  const [sort, setSort] = useFileSort();
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  // Ctrl/shift multi-selection of files inside ONE column, for bulk download.
  const [multi, setMulti] = useState<MultiSelection | null>(null);

  const uploadMutation = useFileUpload();
  const actions = useFileActions();

  const columns = useMemo(() => columnsFromSelection(selection), [selection]);
  const previewFile = useMemo(() => previewFileFromSelection(selection), [selection]);
  const crumbs = useMemo(() => breadcrumbFromSelection(selection), [selection]);
  const targetDir = deepestDirPath(selection);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query), 220);
    return () => clearTimeout(id);
  }, [query]);
  const fileSearch = useFileSearch(debouncedQuery, showHidden);
  const searching = debouncedQuery.trim().length > 0;

  const handleSelect = useCallback((depth: number, node: FileTreeNode) => {
    setSelection(prev => selectAtDepth(prev, depth, node));
    setForwardStack([]);
  }, []);

  /**
   * A row click is either navigation (plain) or multi-selection (ctrl/shift on a
   * FILE). A modified click on a directory stays navigation -- a folder's bulk
   * action is its zip, not a selection.
   */
  const handleRowClick = useCallback((
    e: React.MouseEvent, depth: number, dirPath: string, rows: FileTreeNode[], index: number,
  ) => {
    const node = rows[index];
    if (!node) return;
    // Read the modifiers now: the state updater below runs after this handler.
    const shift = e.shiftKey;
    const modified = shift || e.ctrlKey || e.metaKey;
    if (modified && node.type === 'file') {
      setMulti(prev => (shift
        ? extendSelection(prev, dirPath, rows, index)
        : toggleSelection(prev, dirPath, rows, index)));
      return;
    }
    setMulti(null);
    handleSelect(depth, node);
  }, [handleSelect]);

  const downloadSelected = useCallback(() => {
    if (!multi) return;
    if (multi.paths.length === 1) {
      const p = multi.paths[0];
      triggerDownload(projectFileDownloadUrl(p), p.split('/').pop() ?? p);
      return;
    }
    // One request per file: no endpoint packs an arbitrary SET of files, and the
    // directory zip would include files the user did not select.
    multi.paths.forEach((p, i) => {
      setTimeout(() => triggerDownload(projectFileDownloadUrl(p), p.split('/').pop() ?? p), i * MULTI_DOWNLOAD_STEP_MS);
    });
  }, [multi]);

  // Move keyboard focus to a column's selected row (or its first row).
  const focusColumn = useCallback((depth: number) => {
    requestAnimationFrame(() => {
      const col = document.querySelector(`[data-col="${depth}"]`);
      if (!col) return;
      (col.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
        || col.querySelector<HTMLElement>('[role="option"]'))?.focus();
    });
  }, []);

  const handlePickResult = useCallback((node: FileTreeNode) => {
    setSelection(selectionFromPath(node.path, node.type));
    setForwardStack([]);
    setMulti(null);
    setQuery('');
    setDebouncedQuery('');
  }, []);

  const handleOpenFile = useCallback((node: FileTreeNode) => {
    onOpenInEditor({ path: node.path, name: node.name });
  }, [onOpenInEditor]);

  const handleBack = useCallback(() => {
    if (selection.length === 0) return;
    setForwardStack(f => [selection, ...f]);
    setSelection(goUp(selection));
    setMulti(null);
  }, [selection]);

  const handleForward = useCallback(() => {
    if (forwardStack.length === 0) return;
    const [next, ...rest] = forwardStack;
    setForwardStack(rest);
    setSelection(next);
    setMulti(null);
  }, [forwardStack]);

  const handleUp = useCallback(() => {
    if (selection.length === 0) return;
    setSelection(goUp(selection));
    setForwardStack([]);
    setMulti(null);
  }, [selection]);

  const handleCrumb = useCallback((index: number) => {
    setSelection(prev => prev.slice(0, index));
    setForwardStack([]);
    setMulti(null);
  }, []);

  const toggleHidden = useCallback(() => {
    setShowHidden(prev => {
      const next = !prev;
      localStorage.setItem('fileTree.showHidden', String(next));
      return next;
    });
  }, []);

  const refresh = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['fileTree'] });
  }, [queryClient]);

  const handleUploadFiles = useCallback((files: File[]) => {
    uploadMutation.mutate({ dir: targetDir, files });
  }, [uploadMutation, targetDir]);

  /** A drop on a row targets that folder (or the file's folder), not the column. */
  const handleRowDrop = useCallback((node: FileTreeNode, files: File[]) => {
    uploadMutation.mutate({ dir: resolveDropDir(node, targetDir), files });
  }, [uploadMutation, targetDir]);

  const handleContextMenu = useCallback((e: React.MouseEvent, node: FileTreeNode) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, node });
  }, []);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  // The ONE action list per row, behind both the right-click menu and the
  // row's touch "..." (file-row-actions.ts). The column view is project scope.
  const actionsFor = useCallback((node: FileTreeNode) => fileRowActions(node, {
    newFile: actions.requestNewFile,
    newFolder: actions.requestNewFolder,
    download: (n) => triggerDownload(projectFileDownloadUrl(n.path)),
    downloadZip: (n) => triggerDownload(projectDirZipUrl(n.path), `${n.name}.zip`),
    rename: actions.requestRename,
    remove: actions.requestDelete,
  }), [actions.requestNewFile, actions.requestNewFolder, actions.requestRename, actions.requestDelete]);

  // Keep the newest (rightmost) column / preview in view on desktop.
  useEffect(() => {
    if (isMobile) return;
    const el = viewportRef.current;
    if (!el) return;
    const id = requestAnimationFrame(() => { el.scrollLeft = el.scrollWidth; });
    return () => cancelAnimationFrame(id);
  }, [selection, isMobile]);

  const canBack = selection.length > 0;
  const canForward = forwardStack.length > 0;
  const mobileCol = columns[columns.length - 1];

  const body = isMobile ? (
    <div className="h-full">
      {previewFile ? (
        <QuickLookPanel node={previewFile} fullWidth onOpen={handleOpenFile} />
      ) : (
        <FileColumn
          key={mobileCol.dirPath || 'root'}
          dirPath={mobileCol.dirPath}
          selectedPath={mobileCol.selectedPath}
          depth={columns.length - 1}
          isActive
          fullWidth
          showHidden={showHidden}
          sort={sort}
          onSelect={handleSelect}
          onRowClick={handleRowClick}
          onOpenFile={handleOpenFile}
          onFocusColumn={focusColumn}
          onContextMenu={handleContextMenu}
          actionsFor={actionsFor}
          onRequestDelete={actions.requestDelete}
          onDropFiles={handleRowDrop}
          uploadBusy={uploadMutation.isPending}
          multi={multi}
        />
      )}
    </div>
  ) : (
    <div ref={viewportRef} className="h-full flex overflow-x-auto overflow-y-hidden">
      {columns.map((col, i) => (
        <FileColumn
          key={col.dirPath || 'root'}
          dirPath={col.dirPath}
          selectedPath={col.selectedPath}
          depth={i}
          isActive={i === columns.length - 1}
          showHidden={showHidden}
          sort={sort}
          onSelect={handleSelect}
          onRowClick={handleRowClick}
          onOpenFile={handleOpenFile}
          onFocusColumn={focusColumn}
          onContextMenu={handleContextMenu}
          actionsFor={actionsFor}
          onRequestDelete={actions.requestDelete}
          onDropFiles={handleRowDrop}
          uploadBusy={uploadMutation.isPending}
          multi={multi}
        />
      ))}
      {previewFile && <QuickLookPanel node={previewFile} onOpen={handleOpenFile} />}
    </div>
  );

  return (
    <div className="h-full flex flex-col bg-bg">
      {/* Toolbar */}
      {/* On a finger the row cannot hold 44px controls, a breadcrumb and a search
          box at 375px, so it wraps: controls first, then the search box, then
          the breadcrumb, each on its own line (order classes, coarse only).
          A mouse keeps the single 44px row. */}
      <div className="h-11 coarse:h-auto coarse:min-h-12 coarse:flex-wrap coarse:py-1 coarse:px-1 shrink-0 flex items-center gap-1 px-2 border-b border-line bg-surface">
        <button className={ICON_BTN} onClick={handleBack} disabled={!canBack} title="Back" aria-label="Back">
          <ArrowLeft className="w-4 h-4" />
        </button>
        {!isMobile && (
          <>
            <button className={ICON_BTN} onClick={handleForward} disabled={!canForward} title="Forward" aria-label="Forward">
              <ArrowRight className="w-4 h-4" />
            </button>
            <button className={ICON_BTN} onClick={handleUp} disabled={!canBack} title="Up one level" aria-label="Up one level">
              <ArrowUp className="w-4 h-4" />
            </button>
          </>
        )}
        <div className="w-px h-5 bg-line mx-1 shrink-0 coarse:hidden" />

        {/* Breadcrumb */}
        <nav aria-label="Breadcrumb" className="flex-1 min-w-0 flex items-center gap-0.5 overflow-x-auto whitespace-nowrap [scrollbar-width:none] coarse:order-last coarse:basis-full coarse:flex-wrap coarse:overflow-x-visible">
          {crumbs.map((crumb, i) => {
            const isCurrent = i === crumbs.length - 1;
            return (
              <span key={crumb.path || 'root'} className="flex items-center shrink-0">
                {i > 0 && <ChevronRight className="w-3.5 h-3.5 text-fg-muted shrink-0" />}
                <button
                  onClick={() => handleCrumb(i)}
                  aria-current={isCurrent ? 'page' : undefined}
                  className={`relative before:absolute before:content-[''] before:-inset-px active:opacity-70 flex items-center gap-1.5 px-2 py-1 coarse:min-h-11 rounded-md text-cap coarse:text-body transition-colors hover:bg-surface-2 ${
                    isCurrent ? 'text-fg font-semibold' : 'text-fg-2 hover:text-fg'
                  }`}
                >
                  {i === 0 && <Home className="w-3.5 h-3.5 shrink-0" />}
                  <span className="truncate max-w-[180px]">{crumb.name}</span>
                </button>
              </span>
            );
          })}
        </nav>

        <div className="flex items-center gap-1.5 h-8 coarse:h-auto px-2 coarse:pr-0 rounded-md bg-surface border border-line focus-within:border-line-strong transition-colors w-[130px] sm:w-[190px] shrink-0 coarse:order-1 coarse:basis-full">
          <Search className="w-3.5 h-3.5 text-fg-muted shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); (e.target as HTMLInputElement).blur(); } }}
            placeholder="Search files"
            aria-label="Search files and folders"
            className="flex-1 min-w-0 self-stretch coarse:min-h-11 bg-transparent outline-none text-cap coarse:text-lead text-fg placeholder:text-fg-muted"
          />
          {query && (
            <button onClick={() => setQuery('')} aria-label="Clear search" className="active:opacity-70 text-fg-muted hover:text-fg shrink-0 inline-flex items-center justify-center min-w-6 min-h-6 coarse:min-w-11 coarse:min-h-11">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {toolbarExtra}
        {multi && (
          <button
            className={ICON_BTN}
            onClick={downloadSelected}
            title={multi.paths.length === 1
              ? 'Download the selected file'
              : `Download ${multi.paths.length} selected files (one download each)`}
            aria-label="Download selected"
          >
            <Download className="w-4 h-4" />
            <span className="ml-1 text-micro tabular-nums">{multi.paths.length}</span>
          </button>
        )}
        <FileSortMenu sort={sort} onChange={setSort} triggerClassName={ICON_BTN} />
        <UploadButton onFiles={handleUploadFiles} className={ICON_BTN} busy={uploadMutation.isPending} />
        <button
          className={`${ICON_BTN} ${showHidden ? 'text-fg bg-surface-2' : ''}`}
          onClick={toggleHidden}
          aria-pressed={showHidden}
          title={showHidden ? 'Hide dotfiles' : 'Show dotfiles'}
          aria-label="Toggle hidden files"
        >
          {showHidden ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
        </button>
        {!isMobile && (
          <button className={ICON_BTN} onClick={refresh} title="Refresh" aria-label="Refresh">
            <RefreshCw className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Body (drag-and-drop upload target) */}
      <DropZone
        className="flex-1 min-h-0"
        onFiles={handleUploadFiles}
        disabled={uploadMutation.isPending}
        label={`Drop to upload to /${targetDir || 'root'}`}
      >
        {searching ? (
          <SearchResults
            query={debouncedQuery}
            data={fileSearch.data}
            isLoading={fileSearch.isLoading}
            isError={fileSearch.isError}
            onPick={handlePickResult}
          />
        ) : body}
      </DropZone>

      {/* Status bar */}
      <div className="h-6 shrink-0 flex items-center gap-2 px-3 border-t border-line bg-surface text-mini text-fg-muted">
        <span className="truncate font-mono">{previewFile ? previewFile.path : (targetDir || '/')}</span>
        <span className="flex-1" />
        {previewFile && <span className="shrink-0 font-mono tabular-nums">{formatSize(previewFile.size)}</span>}
      </div>

      {/* Context menu */}
      {contextMenu && (
        <FileContextMenu x={contextMenu.x} y={contextMenu.y} actions={actionsFor(contextMenu.node)} onClose={closeContextMenu} />
      )}

      {actions.dialog && <FileActionDialog key={actions.dialog.nonce} state={actions.dialog} onClose={actions.closeDialog} />}
    </div>
  );
}

// --- One column: lazily lists a directory's children ---

interface FileColumnProps {
  dirPath: string;
  selectedPath: string | null;
  depth: number;
  isActive: boolean;
  showHidden: boolean;
  sort: FileSort;
  fullWidth?: boolean;
  onSelect: (depth: number, node: FileTreeNode) => void;
  onRowClick: (e: React.MouseEvent, depth: number, dirPath: string, rows: FileTreeNode[], index: number) => void;
  onOpenFile: (node: FileTreeNode) => void;
  onFocusColumn: (depth: number) => void;
  onContextMenu: (e: React.MouseEvent, node: FileTreeNode) => void;
  actionsFor: (node: FileTreeNode) => FileRowAction[];
  onRequestDelete: (node: { path: string; name: string; type?: 'file' | 'directory' }) => void;
  onDropFiles: (node: FileTreeNode, files: File[]) => void;
  uploadBusy: boolean;
  multi: MultiSelection | null;
}

function FileColumn({
  dirPath, selectedPath, depth, isActive, showHidden, sort, fullWidth,
  onSelect, onRowClick, onOpenFile, onFocusColumn, onContextMenu, actionsFor, onRequestDelete,
  onDropFiles, uploadBusy, multi,
}: FileColumnProps) {
  const { data, isLoading, isError } = useFileTree(dirPath, showHidden);
  const nodes = useMemo(() => (data?.children ? sortNodes(data.children, sort) : []), [data, sort]);
  const headerName = dirPath ? dirPath.split('/').pop() : 'Files';
  const typeahead = useRef<{ buf: string; timer: ReturnType<typeof setTimeout> | null }>({ buf: '', timer: null });

  const onRowKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>, node: FileTreeNode, index: number) => {
    const li = e.currentTarget;
    const colEl = li.closest('[data-col]');
    const options = colEl ? Array.from(colEl.querySelectorAll<HTMLElement>('[role="option"]')) : [];
    const idx = options.indexOf(li);
    const focusAt = (i: number) => options[Math.max(0, Math.min(options.length - 1, i))]?.focus();
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusAt(idx + 1); return;
      case 'ArrowUp': e.preventDefault(); focusAt(idx - 1); return;
      case 'Home': e.preventDefault(); focusAt(0); return;
      case 'End': e.preventDefault(); focusAt(options.length - 1); return;
      case 'ArrowLeft': e.preventDefault(); if (depth > 0) onFocusColumn(depth - 1); return;
      case 'ArrowRight':
        if (node.type === 'directory') {
          e.preventDefault();
          if (selectedPath !== node.path) onSelect(depth, node);
          onFocusColumn(depth + 1);
        }
        return;
      case 'Enter': e.preventDefault(); if (node.type === 'directory') onSelect(depth, node); else onOpenFile(node); return;
      case ' ': e.preventDefault(); onSelect(depth, node); return;
      case 'Delete': e.preventDefault(); onRequestDelete(node); return;
    }
    // Type-ahead: printable single chars jump to the next matching entry.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const ta = typeahead.current;
      if (ta.timer) clearTimeout(ta.timer);
      ta.buf += e.key;
      ta.timer = setTimeout(() => { ta.buf = ''; }, 600);
      const from = ta.buf.length === 1 ? index : index - 1;
      const next = nextTypeaheadIndex(nodes.map(n => n.name), ta.buf, from);
      if (next >= 0) focusAt(next);
    }
  }, [depth, nodes, onSelect, onOpenFile, onFocusColumn, onRequestDelete, selectedPath]);

  return (
    <div
      data-col={depth}
      className={`${fullWidth ? 'w-full' : 'w-[248px]'} shrink-0 h-full flex flex-col border-r border-line`}
    >
      <div className="h-8 shrink-0 flex items-center justify-between gap-2 px-3 border-b border-line text-cap font-medium text-fg-2">
        <span className="truncate">{headerName}</span>
        {!isLoading && <span className="font-mono tabular-nums text-mini text-fg-muted">{nodes.length}</span>}
      </div>

      <div role="listbox" aria-label={headerName ?? 'Files'} className="flex-1 min-h-0 overflow-y-auto p-1.5">
        {isLoading && <div className="px-2 py-2 text-cap text-fg-muted">Loading...</div>}
        {isError && <div className="px-2 py-2 text-cap text-err">Failed to load</div>}
        {!isLoading && !isError && nodes.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full gap-2 text-fg-muted text-center px-4">
            <FolderOpen className="w-7 h-7 opacity-50" />
            <p className="text-cap">Empty folder</p>
          </div>
        )}
        {nodes.map((node, index) => (
          <ColumnRow
            key={node.path}
            node={node}
            index={index}
            rows={nodes}
            dirPath={dirPath}
            depth={depth}
            isActive={isActive}
            selected={selectedPath === node.path}
            multiSelected={multi?.dirPath === dirPath && multi.paths.includes(node.path)}
            fullWidth={fullWidth}
            onRowClick={onRowClick}
            onOpenFile={onOpenFile}
            onContextMenu={onContextMenu}
            actions={actionsFor(node)}
            onRowKeyDown={onRowKeyDown}
            onDropFiles={onDropFiles}
            uploadBusy={uploadBusy}
          />
        ))}
      </div>
    </div>
  );
}

// --- One row: navigable, draggable, and its own folder-targeted drop target ---

interface ColumnRowProps {
  node: FileTreeNode;
  index: number;
  rows: FileTreeNode[];
  dirPath: string;
  depth: number;
  isActive: boolean;
  selected: boolean;
  multiSelected: boolean;
  fullWidth?: boolean;
  onRowClick: (e: React.MouseEvent, depth: number, dirPath: string, rows: FileTreeNode[], index: number) => void;
  onOpenFile: (node: FileTreeNode) => void;
  onContextMenu: (e: React.MouseEvent, node: FileTreeNode) => void;
  actions: FileRowAction[];
  onRowKeyDown: (e: React.KeyboardEvent<HTMLDivElement>, node: FileTreeNode, index: number) => void;
  onDropFiles: (node: FileTreeNode, files: File[]) => void;
  uploadBusy: boolean;
}

function ColumnRow({
  node, index, rows, dirPath, depth, isActive, selected, multiSelected, fullWidth,
  onRowClick, onOpenFile, onContextMenu, actions, onRowKeyDown, onDropFiles, uploadBusy,
}: ColumnRowProps) {
  const dropFiles = useCallback((files: File[]) => onDropFiles(node, files), [onDropFiles, node]);
  const { isOver, dropProps } = useOsFileDrop(dropFiles, uploadBusy);

  const onDragStart = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    // The column view browses the project scope only.
    encodeFileDrag(e.dataTransfer, { scope: 'project', path: node.path, name: node.name, type: node.type });
    e.dataTransfer.effectAllowed = 'copy';
  }, [node]);

  const stateCls = isOver
    ? 'bg-accent/10 text-fg shadow-[inset_0_0_0_1px_var(--accent-primary)]'
    : multiSelected
      ? 'bg-accent/10 text-fg'
      : selected
        ? (isActive
            ? 'bg-surface-2 text-fg shadow-[inset_0_0_0_1px_var(--border-hover)]'
            : 'bg-surface-2 text-fg')
        : 'text-fg-2 hover:bg-surface-2 hover:text-fg';

  return (
    <div
      role="option"
      aria-selected={selected || multiSelected}
      tabIndex={0}
      data-path={node.path}
      data-type={node.type}
      draggable
      onDragStart={onDragStart}
      {...dropProps}
      onClick={(e) => onRowClick(e, depth, dirPath, rows, index)}
      onDoubleClick={() => node.type === 'file' && onOpenFile(node)}
      onContextMenu={(e) => onContextMenu(e, node)}
      onKeyDown={e => onRowKeyDown(e, node, index)}
      className={`flex items-center gap-2 ${fullWidth ? 'h-11' : 'h-8 coarse:h-11'} px-2 rounded-md cursor-pointer select-none outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent ${stateCls}`}
    >
      {createElement(node.type === 'directory' ? Folder : iconForName(node.name), {
        className: 'w-4 h-4 shrink-0 text-fg-muted',
      })}
      <span className="flex-1 min-w-0 truncate text-body">{node.name}</span>
      {node.type === 'directory' ? (
        <ChevronRight className="w-3.5 h-3.5 shrink-0 text-fg-muted" />
      ) : (
        !fullWidth && <span className="shrink-0 text-micro text-fg-muted font-mono tabular-nums">{formatSize(node.size)}</span>
      )}
      <FileRowOverflow name={node.name} actions={actions} />
    </div>
  );
}

// --- Search results (flat list across the whole tree) ---

interface SearchResultsProps {
  query: string;
  data: { results: FileTreeNode[]; truncated: boolean } | undefined;
  isLoading: boolean;
  isError: boolean;
  onPick: (node: FileTreeNode) => void;
}

function SearchResults({ query, data, isLoading, isError, onPick }: SearchResultsProps) {
  const results = data?.results ?? [];
  return (
    <div className="h-full overflow-y-auto p-2 bg-bg">
      <div className="px-2 py-2 text-cap text-fg-muted">
        {isLoading
          ? 'Searching...'
          : isError
            ? 'Search failed'
            : `${results.length}${data?.truncated ? '+' : ''} result${results.length === 1 ? '' : 's'} for "${query}"`}
      </div>
      {!isLoading && !isError && results.length === 0 && (
        <div className="flex flex-col items-center justify-center h-[60%] gap-2 text-fg-muted">
          <Search className="w-7 h-7 opacity-50" />
          <p className="text-cap">No files or folders match</p>
        </div>
      )}
      {results.map((node) => {
        const dir = node.path.includes('/') ? '/' + node.path.slice(0, node.path.lastIndexOf('/')) : '/';
        return (
          <button
            key={node.path}
            onClick={() => onPick(node)}
            className="active:scale-[0.97] w-full flex items-center gap-3 h-11 px-3 rounded-md text-left text-fg-2 hover:bg-surface-2 hover:text-fg transition-colors"
          >
            {createElement(node.type === 'directory' ? Folder : iconForName(node.name), {
              className: 'w-4 h-4 shrink-0 text-fg-muted',
            })}
            <span className="flex flex-col min-w-0 flex-1">
              <span className="truncate text-body">{node.name}</span>
              <span className="truncate text-mini text-fg-muted font-mono">{dir}</span>
            </span>
            {node.type === 'directory'
              ? <ChevronRight className="w-3.5 h-3.5 shrink-0 text-fg-muted" />
              : <span className="shrink-0 text-micro text-fg-muted font-mono tabular-nums">{formatSize(node.size)}</span>}
          </button>
        );
      })}
    </div>
  );
}

// --- Quick Look preview pane (read-only; "Open" hands off to the editor) ---

interface QuickLookPanelProps {
  node: FileTreeNode;
  fullWidth?: boolean;
  onOpen: (node: FileTreeNode) => void;
}

function QuickLookPanel({ node, fullWidth, onOpen }: QuickLookPanelProps) {
  // The kind is the server's answer (the content route returns metadata, never
  // bytes, for a non-text file), so the peek and the editor always agree.
  const { data: content, error } = useFileContent(node.path);
  const downloadUrl = projectFileDownloadUrl(node.path);
  const ext = extOf(node.name);
  const loadedText = textOf(content);

  return (
    <div className={`${fullWidth ? 'w-full' : 'w-[320px]'} shrink-0 h-full overflow-y-auto bg-surface`}>
      {/* Hero */}
      <div className="flex flex-col items-center text-center gap-3 px-5 pt-6 pb-4 border-b border-line">
        <div className="relative w-[120px] h-[138px] rounded-xl border border-line bg-surface-2 flex items-center justify-center">
          {createElement(iconForName(node.name), { className: 'w-14 h-14 text-fg-muted' })}
          {ext && (
            <span className="absolute bottom-2 left-1/2 -translate-x-1/2 text-micro font-mono font-medium px-2 py-0.5 rounded bg-surface text-fg-2 border border-line">
              {ext}
            </span>
          )}
        </div>
        <div className="text-note font-semibold text-fg break-words leading-tight">{node.name}</div>
        <div className="text-mini text-fg-muted">{fileKind(node)}</div>
      </div>

      {/* Metadata */}
      <div className="px-5 py-3 border-b border-line flex flex-col">
        <MetaRow k="Kind" v={fileKind(node)} />
        <MetaRow k="Size" v={formatSize(node.size)} />
        <MetaRow k="Modified" v={formatModified(node.modified)} />
        <MetaRow k="Where" v={node.path} mono />
      </div>

      {/* Quick Look body: the one viewer, read-only and light */}
      <div className="px-5 pt-3 pb-1.5 text-cap font-semibold text-fg">Quick Look</div>
      <div className="mx-4 mb-4">
        {error ? (
          <div className="text-cap text-err">Could not read this file: {error.message}</div>
        ) : !content ? (
          <div className="text-cap text-fg-muted">Loading...</div>
        ) : (
          <FileViewer
            variant="peek"
            path={node.path}
            kind={content.fileType}
            rawUrl={projectFileRawUrl(node.path)}
            downloadUrl={downloadUrl}
            size={node.size}
            text={loadedText === undefined ? undefined : { content: loadedText }}
          />
        )}
      </div>

      {/* Actions */}
      <div className="px-4 pb-5 flex gap-2">
        <button
          onClick={() => onOpen(node)}
          className="active:scale-[0.97] flex-1 h-9 coarse:min-h-11 rounded-lg text-cap coarse:text-body font-semibold flex items-center justify-center gap-2 bg-accent text-on-accent hover:bg-[var(--accent-primary-hover)] transition-colors"
        >
          <Eye className="w-4 h-4" /> Open
        </button>
        <a
          href={downloadUrl}
          download
          className="flex-1 h-9 coarse:min-h-11 rounded-lg text-cap coarse:text-body font-semibold flex items-center justify-center gap-2 border border-line text-fg-2 hover:text-fg hover:border-line-strong transition-colors"
        >
          <Download className="w-4 h-4" /> Download
        </a>
      </div>
    </div>
  );
}

function MetaRow({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-1.5 text-cap border-b border-dashed border-line last:border-b-0">
      <span className="text-fg-muted shrink-0">{k}</span>
      <span className={`text-fg-2 text-right break-all ${mono ? 'font-mono text-mini' : ''}`}>{v}</span>
    </div>
  );
}
